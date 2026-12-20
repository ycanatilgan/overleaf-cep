import logger from '@overleaf/logger'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'

// Agents have no limits of their own: they share those of the editor. A limiter
// is identified by its name, so these count together with what the user does in
// the browser. Keep names, numbers and keys as in router.mjs and UploadsRouter.mjs.
const SITE_LIMITERS = {
  COMPILE: new RateLimiter('compile-project-http', {
    points: 200,
    duration: 10 * 60,
  }),
  UPLOAD: new RateLimiter('file-upload', { points: 500, duration: 60 * 15 }),
  CREATE_PROJECT: new RateLimiter('create-project', {
    points: 20,
    duration: 60,
  }),
  ZIP_DOWNLOAD: new RateLimiter('zip-download', { points: 10, duration: 60 }),
}

// For sites whose reverse proxy limits the editor's routes more strictly: it
// cannot see what a request to /mcp does, so the same limits can be set here, as
// "uses/seconds". They are off by default.
const PROXY_LIMITERS = Object.fromEntries(
  ['COMPILE', 'COMPILE_PROJECT', 'UPLOAD', 'UPLOAD_PROJECT'].map(name => [
    name,
    createProxyLimiter(name),
  ])
)

// Requests that do not come from a known user, per IP address.
const IP_LIMITERS = {
  BAD_TOKEN: new RateLimiter('mcp-bad-token', { points: 30, duration: 60 }),
  OAUTH: new RateLimiter('mcp-oauth', { points: 60, duration: 60 }),
  LINK: new RateLimiter('mcp-link', { points: 60, duration: 60 }),
}

export function parseLimit(value) {
  const [, points, duration] =
    /^([1-9]\d{0,6})\/([1-9]\d{0,6})$/.exec(value) ?? []
  return points
    ? { points: parseInt(points, 10), duration: parseInt(duration, 10) }
    : null
}

function createProxyLimiter(name) {
  const variable = `MCP_RATE_LIMIT_${name}`
  const value = process.env[variable]?.trim()
  if (!value) return null
  const limit = parseLimit(value)
  if (!limit) {
    throw new Error(`${variable} must be uses/seconds, e.g. 15/60`)
  }
  return new RateLimiter(
    `mcp-${name.toLowerCase().replaceAll('_', '-')}`,
    limit
  )
}

async function isUsedUp(limiter, key, method) {
  if (!limiter) return false
  try {
    await limiter.consume(key, 1, { method })
    return false
  } catch (err) {
    if (err instanceof Error) throw err
    logger.info({ limiter: limiter.name, key }, 'mcp: rate limit reached')
    return true
  }
}

/**
 * Count a compile, an upload, a zip download or a new project of a user. Returns whether a
 * limit was already reached. Check the access to the project first.
 *
 * @param {'COMPILE' | 'UPLOAD' | 'ZIP_DOWNLOAD' | 'CREATE_PROJECT'} action
 */
export async function isLimited(action, userId, projectId) {
  const siteKey = projectId ? `${projectId}:${userId}` : userId
  return (
    (await isUsedUp(PROXY_LIMITERS[action], userId, 'userId')) ||
    (projectId != null &&
      (await isUsedUp(
        PROXY_LIMITERS[`${action}_PROJECT`],
        projectId,
        'projectId'
      ))) ||
    (await isUsedUp(SITE_LIMITERS[action], siteKey, 'userId'))
  )
}

/** The same for requests without a valid token. */
export async function isIpLimited(name, ip) {
  return await isUsedUp(IP_LIMITERS[name], ip, 'ip')
}

export function limitByIp(name) {
  return (req, res, next) => {
    isIpLimited(name, req.ip).then(limited => {
      if (!limited) return next()
      res.set('Retry-After', '60')
      res.sendStatus(429)
    }, next)
  }
}
