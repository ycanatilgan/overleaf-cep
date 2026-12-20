import { buffer } from 'node:stream/consumers'
import {
  fetchJson,
  fetchStream,
  RequestFailedError,
} from '@overleaf/fetch-utils'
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
const MAX_LOG_BYTES = 4 * 1024 * 1024
const CLSI_TIMEOUT_MS = 40 * 1000

const stateKey = (projectId, userId) => `mcp:compile:${projectId}:${userId}`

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
    hasBibliographyLog: has('output.blg'),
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

const compileUser = userId =>
  Settings.disablePerUserCompiles ? undefined : userId

export async function openOutputFile(projectId, userId, state, path) {
  return await ClsiManager.promises.getOutputFileStream(
    projectId,
    compileUser(userId),
    state.clsiServerId,
    state.build,
    path
  )
}

async function readOutputText(projectId, userId, state, path) {
  let stream
  try {
    stream = await openOutputFile(projectId, userId, state, path)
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

export async function readLog(projectId, userId, state) {
  if (!state.hasLog) return null
  return await readOutputText(projectId, userId, state, 'output.log')
}

/** The log of BibTeX or Biber. It can be from an earlier compile. */
export async function readBibliographyLog(projectId, userId, state) {
  if (!state.hasBibliographyLog) return null
  return await readOutputText(projectId, userId, state, 'output.blg')
}

function clsiUrl(projectId, userId, path) {
  const user = compileUser(userId)
  return new URL(
    `${Settings.apis.clsi.url}/project/${projectId}${user ? `/user/${user}` : ''}/${path}`
  )
}

/** A page of the PDF as a JPEG, or null if there is no such page. */
export async function renderPage(projectId, userId, state, page) {
  const url = clsiUrl(projectId, userId, `build/${state.build}/page/${page}`)
  try {
    return await buffer(
      await fetchStream(url, { signal: AbortSignal.timeout(CLSI_TIMEOUT_MS) })
    )
  } catch (err) {
    if (!(err instanceof RequestFailedError)) throw err
    if (err.response.status === 422) return null
    if (err.response.status !== 404) throw err
    throw new McpToolError('The PDF is no longer available. Compile again.')
  }
}

/** Which of these files the TeX installation of the server has. */
export async function findTexFiles(projectId, userId, names, image) {
  const { found } = await fetchJson(clsiUrl(projectId, userId, 'tex-files'), {
    method: 'POST',
    json: { names, image },
    signal: AbortSignal.timeout(CLSI_TIMEOUT_MS),
  })
  return new Set(found)
}
