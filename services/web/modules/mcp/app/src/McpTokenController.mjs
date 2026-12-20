import logger from '@overleaf/logger'
import { expressify } from '@overleaf/promise-utils'
import Settings from '@overleaf/settings'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import EmailHandler from '../../../../app/src/Features/Email/EmailHandler.mjs'
import {
  parseReq,
  z,
  zz,
} from '../../../../app/src/infrastructure/Validation.mjs'
import McpTokenManager, { PERMISSIONS } from './McpTokenManager.mjs'

const MAX_PROJECTS = 200

/** What the user allows an agent. */
export const accessSchema = z.strictObject({
  permissions: z.array(z.enum(PERMISSIONS)).default([]),
  // null: all projects of the user, including future ones
  projectIds: z.array(zz.objectId()).min(1).max(MAX_PROJECTS).nullable(),
})

const createTokenSchema = z.object({
  body: accessSchema.extend({
    name: z.string().trim().min(1).max(60),
    expiresInDays: z.number().int().min(1).max(365).default(365),
  }),
})

const deleteTokenSchema = z.object({
  params: z.object({ token_id: zz.objectId() }),
})

export async function sendSecurityAlert(user, what) {
  try {
    await EmailHandler.promises.sendEmail('securityAlert', {
      to: user.email,
      actionDescribed: `${what} your account ${user.email}`,
      action: 'agent access (MCP) granted',
      steps: [
        { text: 'Remove the agent', url: `${Settings.siteUrl}/user/mcp` },
        {
          text: 'Change your password',
          url: `${Settings.siteUrl}/user/settings`,
        },
      ],
    })
  } catch (err) {
    logger.error(
      { err, userId: user._id },
      'mcp: could not send security alert'
    )
  }
}

async function getTokens(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  res.json(await McpTokenManager.getTokens(userId))
}

async function createToken(req, res) {
  const { body } = parseReq(req, createTokenSchema)
  const user = SessionManager.getSessionUser(req.session)
  if (await McpTokenManager.hasTooManyTokens(user._id)) {
    return res.status(403).json({ error: 'too many tokens' })
  }
  const token = await McpTokenManager.createToken(user._id, body)
  logger.info(
    {
      userId: user._id,
      tokenId: token.id,
      permissions: token.permissions,
      projectIds: token.projectIds,
    },
    'mcp: token created'
  )
  // Not awaited; logs its own errors.
  sendSecurityAlert(user, 'a new MCP access token has been generated for')
  res.set('Cache-Control', 'no-store')
  res.status(201).json(token)
}

async function deleteToken(req, res) {
  const { params } = parseReq(req, deleteTokenSchema)
  const userId = SessionManager.getLoggedInUserId(req.session)
  const deleted = await McpTokenManager.deleteToken(userId, params.token_id)
  res.sendStatus(deleted ? 204 : 404)
}

export default {
  getTokens: expressify(getTokens),
  createToken: expressify(createToken),
  deleteToken: expressify(deleteToken),
}
