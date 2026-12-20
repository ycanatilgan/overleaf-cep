// Who is working in a project right now: people with the editor open, and agents.
//
// People have a connection to the real-time service. Agents only send single
// requests, so they count as present for a while after each one. They have a
// Redis key of their own, because the real-time service takes the people's one
// for open connections, e.g. to flush a project when the last one leaves.
import { setTimeout as sleep } from 'node:timers/promises'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import EditorRealTimeController from '../../../../app/src/Features/Editor/EditorRealTimeController.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'

const rclient = RedisWrapper.client('realtime')

// Written by the real-time service (ConnectedUsersManager).
const schema = Settings.redis.realtime?.key_schema
const clientsKey = projectId =>
  schema?.clientsInProject?.({ project_id: projectId }) ??
  `clients_in_project:${projectId}`
const clientKey = (projectId, clientId) =>
  schema?.connectedUser?.({ project_id: projectId, client_id: clientId }) ??
  `connected_user:${projectId}:${clientId}`

// An editor that was alone starts to report its position half a second after
// an agent shows up.
const REFRESH_DELAY_MS = 1500
const MAX_AGE_MS = 10 * 1000

const AGENT_SECONDS = 2 * 60
const agentsKey = projectId => `mcp_agents:${projectId}`

// Claude Code calls itself "Claude Code (name)", with the name that the user gave
// to the connection. That says nothing to the others in the project.
const shortName = name => (name ?? '').replace(/(?<=\S) \([^()]*\)$/, '')

function parseJson(value) {
  try {
    return value ? JSON.parse(value) : null
  } catch {
    return null
  }
}

/** Who has the project open in the editor, one entry per browser tab. */
export async function getOnlineUsers(projectId) {
  const clientIds = await rclient.smembers(clientsKey(projectId))
  if (clientIds.length === 0) return []
  // As the editor does it: connections that are gone do not answer to this.
  EditorRealTimeController.emitToRoom(projectId, 'clientTracking.refresh')
  await sleep(REFRESH_DELAY_MS)
  const clients = await Promise.all(
    clientIds.map(id => rclient.hgetall(clientKey(projectId, id)))
  )
  return clients
    .filter(
      client =>
        client?.user_id &&
        Date.now() - parseInt(client.last_updated_at, 10) < MAX_AGE_MS
    )
    .map(({ cursorData, ...client }) => ({
      ...client,
      cursor: parseJson(cursorData),
    }))
}

/** The agents that did something in the last two minutes. */
export async function getActiveAgents(projectId) {
  const now = Date.now()
  return Object.values(await rclient.hgetall(agentsKey(projectId)))
    .map(parseJson)
    .filter(agent => agent?.expires_at > now)
    .map(({ expires_at: expiresAt, ...agent }) => ({
      ...agent,
      // Not a date: the clock of the browser may be wrong.
      expires_in: expiresAt - now,
    }))
}

/**
 * Show the agent to everybody in the project. `place` is where it works, if the
 * call had to do with a document: { doc_id } or { doc_id, row, column }.
 * Never fails: a tool should not stop working because of this.
 */
export async function showAgent(grant, projectId, place = {}) {
  try {
    const key = agentsKey(projectId)
    const [previous, user] = await Promise.all([
      rclient.hget(key, grant.tokenId).then(parseJson),
      UserGetter.promises.getUser(grant.userId, {
        email: 1,
        first_name: 1,
        last_name: 1,
      }),
    ])
    if (!user) return
    const { doc_id: docId, row, column } = previous ?? {}
    const keepsPlace = !place.doc_id || place.doc_id === docId
    const agent = {
      id: `mcp-${grant.tokenId}`,
      user_id: grant.userId,
      name:
        `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim() || user.email,
      agent_name: shortName(grant.agentName),
      // Without the values that are undefined, also in what is sent below.
      ...JSON.parse(
        JSON.stringify({
          ...(keepsPlace ? { doc_id: docId, row, column } : {}),
          ...place,
        })
      ),
    }
    await rclient
      .multi()
      .hset(
        key,
        grant.tokenId,
        JSON.stringify({
          ...agent,
          expires_at: Date.now() + AGENT_SECONDS * 1000,
        })
      )
      .expire(key, AGENT_SECONDS)
      .exec()
    EditorRealTimeController.emitToRoom(projectId, 'mcp:agent-active', {
      ...agent,
      expires_in: AGENT_SECONDS * 1000,
    })
  } catch (err) {
    logger.warn({ err, projectId }, 'mcp: could not show the agent as active')
  }
}
