import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import { ObjectId } from 'mongodb'
import { db } from '../../../../app/src/infrastructure/mongodb.mjs'

const TOKEN_PREFIX = 'olm_'
const TOKEN_REGEX = /^olm_[A-Za-z0-9_-]{43}$/
const TOKEN_TYPE = 'mcp_access_token'
const BASE_SCOPE = 'mcp'
const DAY_MS = 24 * 60 * 60 * 1000

// Every token can read the projects it covers and compile them. Anything more
// is granted explicitly, and never exceeds what the user may do in the editor.
//   write   edit and comment, change files and settings
//   create  create projects
//   share   invite, change and remove members of the user's own projects
export const PERMISSIONS = ['write', 'create', 'share']

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function parseScope(scope) {
  const granted = new Set((scope || '').split(' '))
  return PERMISSIONS.filter(permission =>
    granted.has(`${BASE_SCOPE}:${permission}`)
  )
}

function describeToken(token) {
  return {
    id: token._id.toString(),
    name: token.name,
    accessTokenPartial: token.accessTokenPartial,
    permissions: parseScope(token.scope),
    projectIds: token.projectIds?.map(id => id.toString()) ?? null,
    createdAt: token.createdAt,
    expiresAt: token.expiresAt,
    lastUsedAt: token.lastUsedAt ?? null,
  }
}

async function isActiveUser(userId) {
  const user = await db.users.findOne(
    { _id: new ObjectId(userId) },
    { projection: { _id: 1, suspended: 1 } }
  )
  return user != null && !user.suspended
}

async function toGrant(query) {
  const now = new Date()
  const token = await db.oauthAccessTokens.findOne({
    ...query,
    type: TOKEN_TYPE,
    expiresAt: { $gt: now },
  })
  if (!token?.user_id || !(await isActiveUser(token.user_id))) return null
  return {
    tokenId: token._id.toString(),
    userId: token.user_id.toString(),
    permissions: new Set(parseScope(token.scope)),
    // null: every project of the user
    projectIds: token.projectIds
      ? new Set(token.projectIds.map(id => id.toString()))
      : null,
    lastUsedAt: token.lastUsedAt,
  }
}

const McpTokenManager = {
  async getTokens(userId) {
    const tokens = await db.oauthAccessTokens
      .find(
        { user_id: new ObjectId(userId), type: TOKEN_TYPE },
        { projection: { accessToken: 0 } }
      )
      .sort({ createdAt: 1 })
      .toArray()
    return tokens.map(describeToken)
  },

  async countTokens(userId) {
    return await db.oauthAccessTokens.countDocuments({
      user_id: new ObjectId(userId),
      type: TOKEN_TYPE,
    })
  },

  async createToken(userId, { name, permissions, projectIds, expiresInDays }) {
    const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url')
    const createdAt = new Date()
    const doc = {
      accessToken: hashToken(token),
      accessTokenPartial: token.slice(0, 8),
      type: TOKEN_TYPE,
      name,
      user_id: new ObjectId(userId),
      scope: [
        BASE_SCOPE,
        ...PERMISSIONS.filter(p => permissions.includes(p)).map(
          p => `${BASE_SCOPE}:${p}`
        ),
      ].join(' '),
      projectIds: projectIds?.map(id => new ObjectId(id)) ?? null,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + expiresInDays * DAY_MS),
    }
    const { insertedId } = await db.oauthAccessTokens.insertOne(doc)
    // The only time the token itself is available: the database has its hash.
    return { ...describeToken({ ...doc, _id: insertedId }), accessToken: token }
  },

  /** Let a token that is limited to some projects use one more. */
  async addProject(tokenId, projectId) {
    await db.oauthAccessTokens.updateOne(
      {
        _id: new ObjectId(tokenId),
        type: TOKEN_TYPE,
        projectIds: { $type: 'array' },
      },
      { $addToSet: { projectIds: new ObjectId(projectId) } }
    )
  },

  async deleteToken(userId, tokenId) {
    const { deletedCount } = await db.oauthAccessTokens.deleteOne({
      _id: new ObjectId(tokenId),
      user_id: new ObjectId(userId),
      type: TOKEN_TYPE,
    })
    return deletedCount > 0
  },

  async deleteAllTokens(userId) {
    await db.oauthAccessTokens.deleteMany({
      user_id: new ObjectId(userId),
      type: TOKEN_TYPE,
    })
  },

  /** What a token sent by a client allows, or null when it is not valid. */
  async getGrant(token) {
    if (typeof token !== 'string' || !TOKEN_REGEX.test(token)) return null
    const grant = await toGrant({ accessToken: hashToken(token) })
    if (!grant) return null
    // Once a minute is precise enough and saves a write on every request.
    const now = new Date()
    if (!grant.lastUsedAt || now - grant.lastUsedAt > 60 * 1000) {
      db.oauthAccessTokens
        .updateOne(
          { _id: new ObjectId(grant.tokenId) },
          { $set: { lastUsedAt: now } }
        )
        .catch(err => logger.error({ err }, 'mcp: failed to update lastUsedAt'))
    }
    return grant
  },

  /** The same for a token known by its id (download links). */
  async getGrantById(tokenId) {
    return await toGrant({ _id: new ObjectId(tokenId) })
  },
}

export default McpTokenManager
