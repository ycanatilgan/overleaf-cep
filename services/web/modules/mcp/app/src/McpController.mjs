import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { expressify } from '@overleaf/promise-utils'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import {
  InvalidRequestError,
  parseReq,
  z,
  zz,
} from '../../../../app/src/infrastructure/Validation.mjs'
import { importZip, openZip } from './McpArchives.mjs'
import { openOutputFile } from './McpCompiler.mjs'
import { readDoc } from './McpDocuments.mjs'
import { McpToolError, toToolError } from './McpErrors.mjs'
import { importFile, temporaryPath } from './McpFileTools.mjs'
import { getLink, takeLink } from './McpLinks.mjs'
import { RESOURCE_METADATA_URL } from './McpOAuth.mjs'
import { getActiveAgents, showAgent } from './McpPresence.mjs'
import { getProjectLevel, requireEditor } from './McpProjectAccess.mjs'
import { isIpLimited, isLimited } from './McpRateLimits.mjs'
import McpTokenManager from './McpTokenManager.mjs'
import { callTool, INSTRUCTIONS, listTools } from './McpTools.mjs'

// Until 2025-11-25 a client opens with `initialize`. Since 2026-07-28 there is
// no handshake and every request describes itself in `_meta`. This server keeps
// no state between requests, so it serves both.
const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']
const MODERN_VERSIONS = ['2026-07-28']
const META = 'io.modelcontextprotocol'
const CACHE = { ttlMs: 5 * 60 * 1000, cacheScope: 'private' }

const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603
const HEADER_MISMATCH = -32020
const UNSUPPORTED_VERSION = -32022

const BEARER = /^Bearer\s+(\S+)$/i

const requestSchema = z.object({
  body: z.object({
    jsonrpc: z.literal('2.0'),
    id: z.union([z.string(), z.number()]).optional(),
    method: z.string(),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
})

const linkSchema = z.object({
  params: z.object({ link_id: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
})

class ProtocolError extends Error {
  constructor(status, code, message, data) {
    super(message)
    this.status = status
    this.code = code
    this.data = data
  }
}

function sendError(res, status, id, code, message, data) {
  res.status(status).json({
    jsonrpc: '2.0',
    ...(id !== undefined && { id }),
    error: { code, message, ...(data && { data }) },
  })
}

function serverInfo() {
  return { name: 'overleaf-mcp', title: Settings.appName, version: '1.0.0' }
}

// Agents send no Origin. A browser does, and then it must be this site.
function isForeignOrigin(req) {
  const { origin } = req.headers
  return origin != null && !Settings.allowedOrigins.includes(origin)
}

// Header values that are not plain ASCII arrive as =?base64?...?=
function decodeHeader(value) {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value ?? '')
  return encoded ? Buffer.from(encoded[1], 'base64').toString('utf8') : value
}

/** Returns whether the request follows the protocol without a handshake. */
function checkVersion(req, method, params) {
  const header = req.headers['mcp-protocol-version']
  const meta = params._meta ?? {}
  const version = meta[`${META}/protocolVersion`]
  const unsupported = requested =>
    new ProtocolError(
      400,
      UNSUPPORTED_VERSION,
      'Unsupported protocol version',
      {
        supported: [...MODERN_VERSIONS, ...LEGACY_VERSIONS],
        requested,
      }
    )

  if (version === undefined) {
    if (MODERN_VERSIONS.includes(header)) {
      throw new ProtocolError(
        400,
        INVALID_PARAMS,
        `Missing _meta["${META}/protocolVersion"]`
      )
    }
    if (
      header !== undefined &&
      method !== 'initialize' &&
      !LEGACY_VERSIONS.includes(header)
    ) {
      throw unsupported(header)
    }
    return false
  }

  if (!MODERN_VERSIONS.includes(version)) throw unsupported(version)
  if (typeof meta[`${META}/clientCapabilities`] !== 'object') {
    throw new ProtocolError(
      400,
      INVALID_PARAMS,
      `Missing _meta["${META}/clientCapabilities"]`
    )
  }
  const expected = { 'mcp-protocol-version': version, 'mcp-method': method }
  if (method === 'tools/call') expected['mcp-name'] = params.name
  for (const [name, value] of Object.entries(expected)) {
    if (decodeHeader(req.headers[name]) !== value) {
      throw new ProtocolError(
        400,
        HEADER_MISMATCH,
        `Header mismatch: ${name} is missing or differs from the body`
      )
    }
  }
  return true
}

async function dispatch(grant, method, params, modern) {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: LEGACY_VERSIONS.includes(params.protocolVersion)
          ? params.protocolVersion
          : LEGACY_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: serverInfo(),
        instructions: INSTRUCTIONS,
      }
    case 'ping':
      return {}
    case 'server/discover':
      return {
        supportedVersions: [...MODERN_VERSIONS, ...LEGACY_VERSIONS],
        capabilities: { tools: {} },
        instructions: INSTRUCTIONS,
        ...CACHE,
      }
    case 'tools/list':
      return { tools: listTools(grant), ...(modern && CACHE) }
    case 'tools/call': {
      const result = await callTool(grant, params.name, params.arguments ?? {})
      if (!result) {
        throw new ProtocolError(
          modern ? 400 : 200,
          INVALID_PARAMS,
          `Unknown tool: ${String(params.name).slice(0, 100)}`
        )
      }
      return result
    }
    default:
      throw new ProtocolError(
        modern ? 404 : 200,
        METHOD_NOT_FOUND,
        'Method not found'
      )
  }
}

async function handle(req, res) {
  res.set('Cache-Control', 'no-store')
  if (isForeignOrigin(req)) {
    return sendError(res, 403, undefined, INVALID_REQUEST, 'Origin not allowed')
  }

  const token = BEARER.exec(req.headers.authorization ?? '')?.[1]
  const grant = token ? await McpTokenManager.getGrant(token) : null
  if (!grant) {
    if (token && (await isIpLimited('BAD_TOKEN', req.ip))) {
      return res.sendStatus(429)
    }
    // Tells the client where the user can connect it.
    res.set(
      'WWW-Authenticate',
      `Bearer ${token ? 'error="invalid_token", ' : ''}resource_metadata="${RESOURCE_METADATA_URL}"`
    )
    return sendError(
      res,
      401,
      undefined,
      INVALID_REQUEST,
      'A valid MCP access token is required'
    )
  }
  grant.ip = req.ip
  let body
  try {
    body = parseReq(req, requestSchema).body
  } catch (err) {
    if (!(err instanceof InvalidRequestError)) throw err
    return sendError(
      res,
      400,
      undefined,
      INVALID_REQUEST,
      'The body must be a single JSON-RPC 2.0 request'
    )
  }
  const { id, method, params = {} } = body
  // Notifications (e.g. notifications/initialized) need no action.
  if (id === undefined) return res.sendStatus(202)

  try {
    const modern = checkVersion(req, method, params)
    const result = await dispatch(grant, method, params, modern)
    res.json({
      jsonrpc: '2.0',
      id,
      result: modern
        ? {
            resultType: 'complete',
            ...result,
            _meta: { [`${META}/serverInfo`]: serverInfo() },
          }
        : result,
    })
  } catch (err) {
    if (err instanceof ProtocolError) {
      return sendError(res, err.status, id, err.code, err.message, err.data)
    }
    logger.error({ err, userId: grant.userId, method }, 'mcp: request failed')
    sendError(res, 500, id, INTERNAL_ERROR, 'Internal error')
  }
}

function methodNotAllowed(req, res) {
  res.set('Allow', 'POST')
  res.sendStatus(405)
}

async function openDownload(target, userId) {
  if (target.kind === 'file') {
    const { stream } = await HistoryManager.promises.requestBlobWithProjectId(
      target.projectId,
      target.hash
    )
    return stream
  }
  if (target.kind === 'doc') {
    const { text } = await readDoc(target.projectId, target.docId)
    return Readable.from([Buffer.from(text)])
  }
  if (target.kind === 'zip') {
    return await openZip(target.projectId, target.folder)
  }
  return await openOutputFile(target.projectId, userId, target, 'output.pdf')
}

async function download(req, res) {
  const { params } = parseReq(req, linkSchema)
  const target = await getLink('download', params.link_id)
  if (!target) return res.sendStatus(404)

  // The link ends with the token, or with the user's access to the project.
  const grant = await McpTokenManager.getGrantById(target.tokenId)
  if (!grant) return res.sendStatus(404)
  let stream
  try {
    await getProjectLevel(grant, target.projectId)
    if (
      target.kind === 'zip' &&
      (await isLimited('ZIP_DOWNLOAD', grant.userId, target.projectId))
    ) {
      res.set('Retry-After', '60')
      return res.sendStatus(429)
    }
    stream = await openDownload(target, grant.userId)
  } catch (err) {
    if (!(err instanceof McpToolError)) {
      logger.warn({ err, projectId: target.projectId }, 'mcp: no such output')
    }
    return res.sendStatus(404)
  }
  res.attachment(target.filename)
  res.set({
    'Cache-Control': 'private, no-store',
    'Content-Type':
      target.kind === 'pdf' ? 'application/pdf' : 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
  })
  try {
    await pipeline(stream, res)
  } catch (err) {
    logger.warn({ err, projectId: target.projectId }, 'mcp: download aborted')
    res.destroy()
  }
}

/** Counts what passes and fails above the limit. */
function limitSize(limit) {
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      limiter.size += chunk.length
      callback(
        limiter.size > limit
          ? new McpToolError('The file is too large.')
          : null,
        chunk
      )
    },
  })
  limiter.size = 0
  return limiter
}

const listUploaded = paths =>
  [`Uploaded ${paths.length} files:`, ...paths].join('\n')

async function upload(req, res) {
  const { params } = parseReq(req, linkSchema)
  const fail = (status, message) => {
    // Do not wait for the rest of a body that nobody reads.
    if (!req.complete) res.set('Connection', 'close')
    res.status(status).type('text/plain').send(`${message}\n`)
  }
  // express has already read (and parsed) a body of these types.
  if (req.is(['json', 'urlencoded'])) {
    return fail(
      415,
      'Send the raw file with Content-Type: application/octet-stream, e.g. with curl -T.'
    )
  }
  const target = await takeLink('upload', params.link_id)
  const grant = target && (await McpTokenManager.getGrantById(target.tokenId))
  if (!grant) return fail(404, 'This link is not valid any more.')

  const fsPath = temporaryPath()
  let outcome = 'ok'
  try {
    await requireEditor(grant, target.projectId)
    if (await isLimited('UPLOAD', grant.userId, target.projectId)) {
      throw new McpToolError('Too many uploads. Wait a minute.')
    }
    const limiter = limitSize(Settings.maxUploadSize)
    await pipeline(req, limiter, createWriteStream(fsPath, { mode: 0o600 }))
    if (limiter.size === 0) throw new McpToolError('The file is empty.')
    const options = {
      projectId: target.projectId,
      fsPath,
      userId: grant.userId,
      replace: target.replace,
    }
    const message = target.unzip
      ? listUploaded(await importZip({ ...options, folder: target.path }))
      : `Uploaded ${await importFile({ ...options, path: target.path })} (${limiter.size} bytes).`
    await showAgent(grant, target.projectId)
    res.status(201).type('text/plain').send(`${message}\n`)
  } catch (error) {
    const err = toToolError(error)
    if (err instanceof McpToolError) {
      outcome = 'refused'
      return fail(422, `${err.message} Get a new link to try again.`)
    }
    outcome = 'error'
    logger.error({ err, projectId: target.projectId }, 'mcp: upload failed')
    fail(500, 'Upload failed.')
  } finally {
    await fs.rm(fsPath, { force: true })
    logger.info(
      {
        userId: grant.userId,
        tokenId: grant.tokenId,
        projectId: target.projectId,
        path: target.path,
        outcome,
      },
      'mcp: upload'
    )
  }
}

const activeAgentsSchema = z.object({
  params: z.object({ project_id: zz.objectId() }),
})

async function activeAgents(req, res) {
  const { params } = parseReq(req, activeAgentsSchema)
  res.json({ agents: await getActiveAgents(params.project_id) })
}

export default {
  handle: expressify(handle),
  getActiveAgents: expressify(activeAgents),
  download: expressify(download),
  upload: expressify(upload),
  methodNotAllowed,
}
