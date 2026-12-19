import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import ClsiManager from '../../../../app/src/Features/Compile/ClsiManager.mjs'
import CompileManager from '../../../../app/src/Features/Compile/CompileManager.mjs'
import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'
import { McpToolError } from './McpErrors.mjs'

const rclient = RedisWrapper.client('mcp')

// Clients and proxies give up on slow requests (Cloudflare after ~100 s), so a
// long compile is answered with "still running" and its result kept.
const WAIT_MS = (parseInt(process.env.MCP_COMPILE_WAIT, 10) || 75) * 1000
const RUNNING_TTL = 11 * 60 // a compile is cut off after 10 minutes at most
const RESULT_TTL = 60 * 60
const LINK_TTL = 15 * 60
const MAX_LOG_BYTES = 4 * 1024 * 1024

const stateKey = (projectId, userId) => `mcp:compile:${projectId}:${userId}`
const linkKey = id => `mcp:download:${id}`

async function saveState(projectId, userId, state, ttl) {
  await rclient.set(
    stateKey(projectId, userId),
    JSON.stringify(state),
    'EX',
    ttl
  )
}

async function runCompile(projectId, userId, options) {
  const { status, outputFiles, clsiServerId, validationProblems, timings } =
    await CompileManager.promises.compile(projectId, userId, {
      ...options,
      fileLineErrors: true,
    })
  const build = outputFiles?.find(file => file.build)?.build
  const has = path => outputFiles?.some(file => file.path === path) ?? false
  return {
    state: 'done',
    status,
    build,
    clsiServerId,
    hasPdf: has('output.pdf'),
    hasLog: has('output.log'),
    validationProblems,
    seconds: timings?.compileE2E ? Math.round(timings.compileE2E / 1000) : null,
    finishedAt: new Date().toISOString(),
  }
}

export async function getCompileState(projectId, userId) {
  const state = await rclient.get(stateKey(projectId, userId))
  return state ? JSON.parse(state) : null
}

export async function compile(projectId, userId, options) {
  const previous = await getCompileState(projectId, userId)
  if (previous?.state === 'running') return previous

  const running = { state: 'running', startedAt: new Date().toISOString() }
  await saveState(projectId, userId, running, RUNNING_TTL)
  const job = runCompile(projectId, userId, options).then(
    async result => {
      await saveState(projectId, userId, result, RESULT_TTL)
      return result
    },
    async err => {
      logger.error({ err, projectId, userId }, 'mcp: compile failed')
      const result = { state: 'done', status: 'error' }
      await saveState(projectId, userId, result, RESULT_TTL)
      return result
    }
  )
  // Nobody may be waiting any more when it ends.
  job.catch(err => logger.error({ err }, 'mcp: could not save compile result'))

  let timer
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(running), WAIT_MS)
  })
  try {
    return await Promise.race([job, timeout])
  } finally {
    clearTimeout(timer)
  }
}

export async function openOutputFile(projectId, userId, state, path) {
  return await ClsiManager.promises.getOutputFileStream(
    projectId,
    Settings.disablePerUserCompiles ? undefined : userId,
    state.clsiServerId,
    state.build,
    path
  )
}

export async function readLog(projectId, userId, state) {
  if (!state.hasLog) return null
  let stream
  try {
    stream = await openOutputFile(projectId, userId, state, 'output.log')
  } catch (err) {
    logger.warn({ err, projectId, userId }, 'mcp: could not read compile log')
    throw new McpToolError(
      'The output of the last compile is no longer available. Compile again.'
    )
  }
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    chunks.push(chunk)
    size += chunk.length
    if (size >= MAX_LOG_BYTES) break // leaving the loop destroys the stream
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** A link that works without the token, for a short time and one file. */
export async function createDownload(download) {
  const id = crypto.randomBytes(32).toString('base64url')
  await rclient.set(linkKey(id), JSON.stringify(download), 'EX', LINK_TTL)
  return { id, minutes: LINK_TTL / 60 }
}

export async function getDownload(id) {
  const download = await rclient.get(linkKey(id))
  return download ? JSON.parse(download) : null
}
