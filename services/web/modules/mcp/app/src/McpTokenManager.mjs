import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import { ObjectId } from 'mongodb'
import { db } from '../../../../app/src/infrastructure/mongodb.mjs'

const TOKEN_PREFIX = 'olm_'
const TOKEN_REGEX = /^olm_[A-Za-z0-9_-]{43}$/
const TOKEN_TYPE = 'mcp_access_token'
const BASE_SCOPE = 'mcp'
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_TOKENS = 20

// Of an agent that the user connected in the browser (OAuth): a short-lived
// access token and a refresh token that changes with every use. The connection
// ends when it is not used for this long.
const REFRESH_PREFIX = 'olr_'
const REFRESH_REGEX = /^olr_[A-Za-z0-9_-]{43}$/
const ACCESS_TTL_MS = 60 * 60 * 1000
const CONNECTION_DAYS = 90
// The answer to a refresh can get lost, and the client then tries again.
const REFRESH_RETRY_MS = 60 * 1000

// Every token can read the projects it covers and compile them. Anything more
// is granted explicitly, and never exceeds what the user may do in the editor.
//   write   edit and comment, change files and settings
//   create  create projects
//   share   invite, change and remove members of the user's own projects
export const PERMISSIONS = ['write', 'create', 'share']

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function generateToken(prefix) {
  return prefix + crypto.randomBytes(32).toString('base64url')
}

export function toScope(permissions) {
  return [
    BASE_SCOPE,
    ...PERMISSIONS.filter(p => permissions.includes(p)).map(
      p => `${BASE_SCOPE}:${p}`
    ),
  ].join(' ')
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
    // Connected in the browser, as opposed to a token copied by the user.
    isConnection: token.refreshToken != null,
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
  if (
    query.accessToken &&
    token?.accessTokenExpiresAt &&
    token.accessTokenExpiresAt <= now
  ) {
    return null
  }
  if (!token?.user_id || !(await isActiveUser(token.user_id))) return null
  return {
    tokenId: token._id.toString(),
    userId: token.user_id.toString(),
    // What the agent calls itself. The name of a token is the user's own note.
    agentName: token.refreshToken != null ? token.name : null,
    permissions: new Set(parseScope(token.scope)),
    // null: every project of the user
    projectIds: token.projectIds
      ? new Set(token.projectIds.map(id => id.toString()))
      : null,
    lastUsedAt: token.lastUsedAt,
  }
}

function newSecrets() {
  const accessToken = generateToken(TOKEN_PREFIX)
  const refreshToken = generateToken(REFRESH_PREFIX)
  const now = Date.now()
  return {
    secrets: { accessToken, refreshToken, expiresIn: ACCESS_TTL_MS / 1000 },
    fields: {
      accessToken: hashToken(accessToken),
      accessTokenExpiresAt: new Date(now + ACCESS_TTL_MS),
      refreshToken: hashToken(refreshToken),
      expiresAt: new Date(now + CONNECTION_DAYS * DAY_MS),
    },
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

  async hasTooManyTokens(userId) {
    const count = await db.oauthAccessTokens.countDocuments({
      user_id: new ObjectId(userId),
      type: TOKEN_TYPE,
      expiresAt: { $gt: new Date() },
    })
    return count >= MAX_TOKENS
  },

  async createToken(userId, { name, permissions, projectIds, expiresInDays }) {
    const token = generateToken(TOKEN_PREFIX)
    const createdAt = new Date()
    const doc = {
      accessToken: hashToken(token),
      accessTokenPartial: token.slice(0, 8),
      type: TOKEN_TYPE,
      name,
      user_id: new ObjectId(userId),
      scope: toScope(permissions),
      projectIds: projectIds?.map(id => new ObjectId(id)) ?? null,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + expiresInDays * DAY_MS),
    }
    const { insertedId } = await db.oauthAccessTokens.insertOne(doc)
    // The only time the token itself is available: the database has its hash.
    return { ...describeToken({ ...doc, _id: insertedId }), accessToken: token }
  },

  /** Connect an agent that the user approved in the browser. */
  async createConnection(userId, { clientId, name, permissions, projectIds }) {
    // Connecting the same client again replaces its connection.
    const clientHash = hashToken(clientId)
    await db.oauthAccessTokens.deleteMany({
      user_id: new ObjectId(userId),
      type: TOKEN_TYPE,
      clientHash,
    })
    const { secrets, fields } = newSecrets()
    await db.oauthAccessTokens.insertOne({
      type: TOKEN_TYPE,
      name,
      clientHash,
      user_id: new ObjectId(userId),
      scope: toScope(permissions),
      projectIds: projectIds?.map(id => new ObjectId(id)) ?? null,
      createdAt: new Date(),
      ...fields,
    })
    return { ...secrets, scope: toScope(permissions) }
  },

  /** New tokens for a connection, or null when it is not valid (any more). */
  async refreshConnection(refreshToken, clientId) {
    if (!REFRESH_REGEX.test(refreshToken ?? '') || !clientId) return null
    const now = new Date()
    const hash = hashToken(refreshToken)
    const connection = await db.oauthAccessTokens.findOne({
      type: TOKEN_TYPE,
      clientHash: hashToken(clientId),
      $or: [{ refreshToken: hash }, { previousRefreshToken: hash }],
      expiresAt: { $gt: now },
    })
    if (!connection) return null
    const isCurrent = connection.refreshToken === hash
    if (!isCurrent && now - connection.refreshedAt > REFRESH_RETRY_MS) {
      // Used twice: one of the two users of this token stole it. End it.
      logger.warn(
        { userId: connection.user_id, tokenId: connection._id },
        'mcp: refresh token reused, connection revoked'
      )
      await db.oauthAccessTokens.deleteOne({ _id: connection._id })
      return null
    }
    if (!(await isActiveUser(connection.user_id))) return null

    const { secrets, fields } = newSecrets()
    const { matchedCount } = await db.oauthAccessTokens.updateOne(
      { _id: connection._id, refreshToken: connection.refreshToken },
      {
        $set: {
          ...fields,
          previousRefreshToken: hash,
          // A retry does not extend the time for further retries.
          refreshedAt: isCurrent ? now : connection.refreshedAt,
        },
      }
    )
    return matchedCount === 1 ? { ...secrets, scope: connection.scope } : null
  },

  /** End a connection, given its access or refresh token. */
  async revokeConnection(token) {
    if (!TOKEN_REGEX.test(token ?? '') && !REFRESH_REGEX.test(token ?? '')) {
      return
    }
    const hash = hashToken(token)
    await db.oauthAccessTokens.deleteOne({
      type: TOKEN_TYPE,
      refreshToken: { $exists: true },
      $or: [{ accessToken: hash }, { refreshToken: hash }],
    })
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
