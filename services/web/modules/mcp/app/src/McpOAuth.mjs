// The rules of the OAuth 2.1 flow, without HTTP and storage.
import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import { z } from '../../../../app/src/infrastructure/Validation.mjs'

export const ISSUER = Settings.siteUrl.replace(/\/+$/, '')
export const RESOURCE = `${ISSUER}/mcp`
export const RESOURCE_METADATA_URL = `${ISSUER}/.well-known/oauth-protected-resource/mcp`

export class OAuthError extends Error {
  constructor(code, description) {
    super(description)
    this.code = code
  }
}

// --- Clients ---------------------------------------------------------------
//
// Anyone may register a client, so nothing is stored for it: the client id is
// the registration itself, signed. Registering gives no access; that takes the
// consent of a user, who is shown where the client lives.

const MAX_CLIENT_NAME = 80

const clientKey = crypto
  .createHmac('sha256', String(Settings.security?.sessionSecret ?? ''))
  .update('mcp-oauth-client')
  .digest()

const sign = payload =>
  crypto.createHmac('sha256', clientKey).update(payload).digest('base64url')

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
// Schemes that a browser or the system acts on itself, unlike "cursor:" etc.
const FORBIDDEN_SCHEMES = new Set([
  'about:',
  'blob:',
  'data:',
  'file:',
  'filesystem:',
  'ftp:',
  'javascript:',
  'mailto:',
  'vbscript:',
  'view-source:',
  'ws:',
  'wss:',
])

function parseRedirectUri(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.hash || url.username || url.password) return null
  if (FORBIDDEN_SCHEMES.has(url.protocol)) return null
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) return null
  return url
}

const registrationSchema = z.object({
  redirect_uris: z.array(z.string().max(500)).min(1).max(5),
  client_name: z.string().optional(),
})

export function registerClient(body) {
  const parsed = registrationSchema.safeParse(body)
  if (!parsed.success || !parsed.data.redirect_uris.every(parseRedirectUri)) {
    throw new OAuthError(
      'invalid_redirect_uri',
      'redirect_uris must be 1 to 5 URLs with https, http on localhost, or the scheme of an app'
    )
  }
  const name =
    parsed.data.client_name
      // No control or direction characters that could disguise the name.
      ?.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
      .trim()
      .slice(0, MAX_CLIENT_NAME) || 'MCP client'
  const payload = Buffer.from(
    JSON.stringify({
      n: name,
      r: parsed.data.redirect_uris,
      // Two registrations with the same data are two clients.
      i: crypto.randomBytes(6).toString('base64url'),
    })
  ).toString('base64url')
  return {
    client_id: `${payload}.${sign(payload)}`,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: parsed.data.redirect_uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
}

/** Returns null unless the id was issued by registerClient. */
export function getClient(clientId) {
  if (typeof clientId !== 'string') return null
  const [payload, signature, ...rest] = clientId.split('.')
  if (!payload || !signature || rest.length > 0) return null
  const expected = Buffer.from(sign(payload))
  const actual = Buffer.from(signature)
  if (
    expected.length !== actual.length ||
    !crypto.timingSafeEqual(expected, actual)
  ) {
    return null
  }
  const { n, r } = JSON.parse(Buffer.from(payload, 'base64url').toString())
  return { name: n, redirectUris: r }
}

/** Exact match, except for the port of an app that listens on localhost. */
export function isRegisteredRedirect(client, value) {
  const wanted = typeof value === 'string' && parseRedirectUri(value)
  if (!wanted) return false
  return client.redirectUris.some(registered => {
    if (registered === value) return true
    const url = new URL(registered)
    return (
      wanted.protocol === 'http:' &&
      url.protocol === 'http:' &&
      url.hostname === wanted.hostname &&
      url.pathname === wanted.pathname &&
      url.search === wanted.search
    )
  })
}

/** What to show a user about where the answer goes. */
export function describeRedirect(value) {
  const url = new URL(value)
  if (LOOPBACK.has(url.hostname)) return { kind: 'local' }
  if (url.protocol === 'https:') return { kind: 'web', host: url.host }
  return { kind: 'app', host: url.protocol.replace(/:$/, '') }
}

// --- Authorization requests ------------------------------------------------

/**
 * Check an authorization request. An OAuthError may be reported to the client;
 * null means that it must not be, because the client or its address is not
 * trustworthy.
 */
export function checkAuthorizationRequest(query) {
  const client = getClient(query.client_id)
  if (!client || !isRegisteredRedirect(client, query.redirect_uri)) return null
  return {
    client,
    error: findRequestError(query),
  }
}

function findRequestError(query) {
  if (query.response_type !== 'code') {
    return new OAuthError('unsupported_response_type', 'Use response_type=code')
  }
  if (
    query.code_challenge_method !== 'S256' ||
    !/^[A-Za-z0-9_-]{43}$/.test(query.code_challenge ?? '')
  ) {
    return new OAuthError('invalid_request', 'PKCE with S256 is required')
  }
  if (query.resource != null && !isThisResource(query.resource)) {
    return new OAuthError('invalid_target', `The resource is ${RESOURCE}`)
  }
  return null
}

export function isThisResource(resource) {
  return (
    typeof resource === 'string' && resource.replace(/\/+$/, '') === RESOURCE
  )
}

export function buildRedirect(redirectUri, state, params) {
  const url = new URL(redirectUri)
  for (const [name, value] of Object.entries(params)) {
    url.searchParams.set(name, value)
  }
  if (state != null) url.searchParams.set('state', state)
  url.searchParams.set('iss', ISSUER)
  return url.href
}

export function verifyChallenge(verifier, challenge) {
  return (
    typeof verifier === 'string' &&
    /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) &&
    crypto.createHash('sha256').update(verifier).digest('base64url') ===
      challenge
  )
}
