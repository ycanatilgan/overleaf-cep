import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'

const rclient = RedisWrapper.client('mcp')

const TTL = 15 * 60
export const LINK_MINUTES = TTL / 60

const key = (kind, id) => `mcp:${kind}:${id}`

/** Keep something for a short time under an id that cannot be guessed. */
export async function store(kind, target, ttl) {
  const id = crypto.randomBytes(32).toString('base64url')
  await rclient.set(key(kind, id), JSON.stringify(target), 'EX', ttl)
  return id
}

/**
 * A link that works without the token, for a short time and one purpose, so
 * that an agent can transfer a file with a plain HTTP request.
 *
 * @param {'download' | 'upload'} kind
 * @param {object} target - what the link gives access to; holds the token id
 */
export async function createLink(kind, target) {
  const id = await store(kind, target, TTL)
  return `${Settings.siteUrl}/mcp/${kind}/${id}`
}

export async function getLink(kind, id) {
  const target = await rclient.get(key(kind, id))
  return target ? JSON.parse(target) : null
}

/** Like getLink, but it works only once. */
export async function takeLink(kind, id) {
  const target = await getLink(kind, id)
  const deleted = await rclient.del(key(kind, id))
  return deleted === 1 ? target : null
}
