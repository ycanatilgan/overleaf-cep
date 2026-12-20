import Path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expressify } from '@overleaf/promise-utils'
import logger from '@overleaf/logger'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import { parseReq, z } from '../../../../app/src/infrastructure/Validation.mjs'
import { store, takeLink } from './McpLinks.mjs'
import {
  buildRedirect,
  checkAuthorizationRequest,
  describeRedirect,
  ISSUER,
  isThisResource,
  OAuthError,
  registerClient,
  RESOURCE,
  verifyChallenge,
} from './McpOAuth.mjs'
import { accessSchema, sendSecurityAlert } from './McpTokenController.mjs'
import McpTokenManager, { PERMISSIONS, toScope } from './McpTokenManager.mjs'

const VIEW = Path.resolve(
  Path.dirname(fileURLToPath(import.meta.url)),
  '../views/connect-agent'
)
const CODE_TTL = 2 * 60

const SCOPES = [toScope([]), ...PERMISSIONS.map(p => `mcp:${p}`)]

// --- Metadata and the endpoints for clients (no session) --------------------

function resourceMetadata(req, res) {
  res.json({
    resource: RESOURCE,
    authorization_servers: [ISSUER],
    scopes_supported: SCOPES,
    bearer_methods_supported: ['header'],
  })
}

function serverMetadata(req, res) {
  res.json({
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/user/mcp/authorize`,
    token_endpoint: `${ISSUER}/mcp/oauth/token`,
    registration_endpoint: `${ISSUER}/mcp/oauth/register`,
    revocation_endpoint: `${ISSUER}/mcp/oauth/revoke`,
    scopes_supported: SCOPES,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
  })
}

const anyBodySchema = z.object({ body: z.unknown() })
const text = z.string().max(4096).optional()
const tokenSchema = z.object({
  body: z.object({
    grant_type: text,
    code: text,
    redirect_uri: text,
    client_id: text,
    code_verifier: text,
    refresh_token: text,
    resource: text,
  }),
})
const revokeSchema = z.object({ body: z.object({ token: text }) })

/** Answer an OAuthError the way clients of these endpoints expect it. */
function oauthEndpoint(handler) {
  return expressify(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    try {
      await handler(req, res)
    } catch (err) {
      if (!(err instanceof OAuthError)) throw err
      res.status(400).json({ error: err.code, error_description: err.message })
    }
  })
}

async function register(req, res) {
  res.status(201).json(registerClient(parseReq(req, anyBodySchema).body))
}

async function exchangeCode(body) {
  const invalid = () =>
    new OAuthError('invalid_grant', 'The code is invalid or has expired')
  if (!/^[A-Za-z0-9_-]{43}$/.test(body.code ?? '')) throw invalid()
  // Taken before it is checked: a code is spent by the first attempt.
  const grant = await takeLink('code', body.code)
  if (
    !grant ||
    grant.clientId !== body.client_id ||
    grant.redirectUri !== body.redirect_uri ||
    !verifyChallenge(body.code_verifier, grant.codeChallenge)
  ) {
    throw invalid()
  }
  return await McpTokenManager.createConnection(grant.userId, {
    clientId: grant.clientId,
    name: grant.name,
    permissions: grant.permissions,
    projectIds: grant.projectIds,
  })
}

async function token(req, res) {
  const { body } = parseReq(req, tokenSchema)
  if (body.resource != null && !isThisResource(body.resource)) {
    throw new OAuthError('invalid_target', `The resource is ${RESOURCE}`)
  }
  let tokens
  if (body.grant_type === 'authorization_code') {
    tokens = await exchangeCode(body)
  } else if (body.grant_type === 'refresh_token') {
    tokens = await McpTokenManager.refreshConnection(
      body.refresh_token,
      body.client_id
    )
    if (!tokens) {
      throw new OAuthError('invalid_grant', 'The refresh token is not valid')
    }
  } else {
    throw new OAuthError(
      'unsupported_grant_type',
      'Use authorization_code or refresh_token'
    )
  }
  res.json({
    access_token: tokens.accessToken,
    token_type: 'Bearer',
    expires_in: tokens.expiresIn,
    refresh_token: tokens.refreshToken,
    scope: tokens.scope,
  })
}

async function revoke(req, res) {
  const { body } = parseReq(req, revokeSchema)
  await McpTokenManager.revokeConnection(body.token)
  // As RFC 7009 wants it: the same answer for a token that does not exist.
  res.sendStatus(200)
}

// --- Pages and the decision of the user (session) ---------------------------

const requestFields = {
  client_id: text,
  redirect_uri: text,
  response_type: text,
  code_challenge: text,
  code_challenge_method: text,
  state: text,
  scope: text,
  resource: text,
}
const authorizeSchema = z.object({ query: z.object(requestFields) })
const decideSchema = z.object({
  body: z.strictObject({
    request: z.object(requestFields),
    access: accessSchema.nullable(),
  }),
})

async function getOwnProjects(userId) {
  const byAccess = await ProjectGetter.promises.findAllUsersProjects(
    userId,
    'name lastUpdated archived trashed'
  )
  const isIn = list =>
    Array.isArray(list) && list.some(id => id.toString() === userId)
  return Object.values(byAccess)
    .flat()
    .filter(project => !isIn(project.archived) && !isIn(project.trashed))
    .sort((a, b) => (b.lastUpdated ?? 0) - (a.lastUpdated ?? 0))
    .map(project => ({ id: project._id.toString(), name: project.name }))
}

async function renderPage(req, res, data) {
  const user = SessionManager.getSessionUser(req.session)
  // Nobody may put the page in a frame and make the user click on it.
  res.set('X-Frame-Options', 'DENY')
  res.set('Content-Security-Policy', "frame-ancestors 'none'")
  res.set('Cache-Control', 'no-store')
  res.render(VIEW, {
    title: 'mcp_connect_agent',
    mcp: {
      url: RESOURCE,
      email: user.email,
      permissions: PERMISSIONS,
      projects: await getOwnProjects(user._id.toString()),
      ...data,
    },
  })
}

async function connectPage(req, res) {
  await renderPage(req, res, {})
}

async function authorizePage(req, res) {
  const { query } = parseReq(req, authorizeSchema)
  const request = checkAuthorizationRequest(query)
  if (!request) {
    res.status(400)
    return await renderPage(req, res, { invalidRequest: true })
  }
  const { client, error } = request
  if (error) {
    return res.redirect(
      buildRedirect(query.redirect_uri, query.state, {
        error: error.code,
        error_description: error.message,
      })
    )
  }
  await renderPage(req, res, {
    request: query,
    client: { name: client.name, ...describeRedirect(query.redirect_uri) },
  })
}

async function decide(req, res) {
  const { body } = parseReq(req, decideSchema)
  const { request, access } = body
  const checked = checkAuthorizationRequest(request)
  if (!checked || checked.error) return res.sendStatus(400)

  const answer = params =>
    res.json({
      redirect: buildRedirect(request.redirect_uri, request.state, params),
    })
  if (!access) return answer({ error: 'access_denied' })

  const user = SessionManager.getSessionUser(req.session)
  if (await McpTokenManager.hasTooManyTokens(user._id)) {
    return res.status(403).json({ error: 'too many tokens' })
  }
  const code = await store(
    'code',
    {
      userId: user._id.toString(),
      clientId: request.client_id,
      redirectUri: request.redirect_uri,
      codeChallenge: request.code_challenge,
      name: checked.client.name,
      permissions: access.permissions,
      projectIds: access.projectIds,
    },
    CODE_TTL
  )
  logger.info(
    {
      userId: user._id,
      client: checked.client.name,
      permissions: access.permissions,
      projectIds: access.projectIds,
    },
    'mcp: agent authorized'
  )
  sendSecurityAlert(
    user,
    'an agent (MCP client) has been given access to projects of'
  )
  answer({ code })
}

export default {
  resourceMetadata,
  serverMetadata,
  register: oauthEndpoint(register),
  token: oauthEndpoint(token),
  revoke: oauthEndpoint(revoke),
  connectPage: expressify(connectPage),
  authorizePage: expressify(authorizePage),
  decide: expressify(decide),
}
