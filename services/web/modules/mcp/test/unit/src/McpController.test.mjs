import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const MODERN = '2026-07-28'
const META = 'io.modelcontextprotocol'

describe('McpController', function () {
  beforeEach(async function (ctx) {
    ctx.grant = { userId: 'user', tokenId: 'token', permissions: new Set() }
    ctx.isIpLimited = sinon.stub().resolves(false)
    ctx.getGrant = sinon.stub().resolves(null)
    ctx.getGrant.withArgs('good').callsFake(async () => ctx.grant)
    ctx.takeLink = sinon.stub().resolves(null)
    ctx.callTool = sinon.stub().resolves(null)
    ctx.callTool.withArgs(sinon.match.any, 'read_file').resolves({
      content: [{ type: 'text', text: 'hi' }],
    })

    vi.doMock('@overleaf/settings', () => ({
      default: {
        appName: 'Test',
        allowedOrigins: ['https://latex.example'],
        maxUploadSize: 1024,
        siteUrl: 'https://latex.example',
      },
    }))
    vi.doMock('../../../app/src/McpRateLimits.mjs', () => ({
      isIpLimited: ctx.isIpLimited,
      isLimited: sinon.stub().resolves(false),
    }))
    vi.doMock('../../../app/src/McpTokenManager.mjs', () => ({
      default: {
        getGrant: ctx.getGrant,
        getGrantById: sinon.stub().callsFake(async () => ctx.grant),
      },
    }))
    vi.doMock(
      '../../../../../app/src/Features/History/HistoryManager.mjs',
      () => ({ default: { promises: {} } })
    )
    ctx.importZip = sinon.stub().resolves(['x/a.tex', 'x/b.png'])
    vi.doMock('../../../app/src/McpArchives.mjs', () => ({
      importZip: ctx.importZip,
      openZip: sinon.stub(),
    }))
    vi.doMock('../../../app/src/McpDocuments.mjs', () => ({
      readDoc: sinon.stub(),
    }))
    vi.doMock('../../../app/src/McpCompiler.mjs', () => ({
      openOutputFile: sinon.stub(),
    }))
    vi.doMock('../../../app/src/McpFileTools.mjs', () => ({
      // Like the real one, it answers with the path as it was stored.
      importFile: async ({ path: wanted }) => wanted,
      temporaryPath: () =>
        path.join(os.tmpdir(), `mcp-test-${crypto.randomUUID()}`),
    }))
    vi.doMock('../../../app/src/McpLinks.mjs', () => ({
      getLink: sinon.stub(),
      takeLink: ctx.takeLink,
    }))
    vi.doMock('../../../app/src/McpPresence.mjs', () => ({
      getActiveAgents: sinon.stub(),
      showAgent: sinon.stub(),
    }))
    vi.doMock('../../../app/src/McpProjectAccess.mjs', () => ({
      getProjectLevel: sinon.stub(),
      requireEditor: sinon.stub(),
    }))
    vi.doMock('../../../app/src/McpTools.mjs', () => ({
      INSTRUCTIONS: 'instructions',
      listTools: () => [{ name: 'read_file' }],
      callTool: ctx.callTool,
    }))
    const { default: controller } =
      await import('../../../app/src/McpController.mjs')

    ctx.send = async (body, headers = {}) => {
      const res = { headers: {}, statusCode: 200, body: undefined }
      await new Promise((resolve, reject) => {
        res.set = (name, value) => {
          res.headers[name] = value
        }
        res.status = code => {
          res.statusCode = code
          return res
        }
        res.json = value => {
          res.body = value
          resolve()
        }
        res.sendStatus = code => {
          res.statusCode = code
          resolve()
        }
        controller.handle(
          {
            ip: '192.0.2.1',
            method: 'POST',
            headers: { authorization: 'Bearer good', ...headers },
            body,
            params: {},
            query: {},
          },
          res,
          reject
        )
      })
      return res
    }
    ctx.upload = async content => {
      const req = Object.assign(Readable.from([Buffer.from(content)]), {
        params: { link_id: 'a'.repeat(43) },
        is: () => false,
      })
      const res = { statusCode: 200, body: undefined }
      await new Promise((resolve, reject) => {
        res.set = () => res
        res.type = () => res
        res.status = code => {
          res.statusCode = code
          return res
        }
        res.send = value => {
          res.body = value
          resolve()
        }
        controller.upload(req, res, reject)
      })
      return res
    }
    ctx.modern = (method, params = {}, headers = {}) =>
      ctx.send(
        {
          jsonrpc: '2.0',
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              [`${META}/protocolVersion`]: MODERN,
              [`${META}/clientCapabilities`]: {},
            },
          },
        },
        {
          'mcp-protocol-version': MODERN,
          'mcp-method': method,
          ...(params.name && { 'mcp-name': params.name }),
          ...headers,
        }
      )
  })

  describe('access', function () {
    it('asks for a token', async function (ctx) {
      const res = await ctx.send({}, { authorization: undefined })
      expect(res.statusCode).to.equal(401)
      expect(res.headers['WWW-Authenticate']).to.equal(
        'Bearer resource_metadata="https://latex.example/.well-known/oauth-protected-resource/mcp"'
      )
    })

    it('refuses an invalid token', async function (ctx) {
      const res = await ctx.send({}, { authorization: 'Bearer bad' })
      expect(res.statusCode).to.equal(401)
      expect(res.headers['WWW-Authenticate']).to.contain('invalid_token')
    })

    it('slows down guessing', async function (ctx) {
      ctx.isIpLimited.withArgs('BAD_TOKEN', '192.0.2.1').resolves(true)
      const res = await ctx.send({}, { authorization: 'Bearer bad' })
      expect(res.statusCode).to.equal(429)
    })

    it('refuses other web sites', async function (ctx) {
      const res = await ctx.send({}, { origin: 'https://evil.example' })
      expect(res.statusCode).to.equal(403)
      expect(ctx.getGrant.called).to.equal(false)
    })
  })

  describe('clients with a handshake', function () {
    it('agrees on the requested version', async function (ctx) {
      const res = await ctx.send({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' },
      })
      expect(res.body.id).to.equal(0)
      expect(res.body.result).to.include({
        protocolVersion: '2025-06-18',
        instructions: 'instructions',
      })
    })

    it('offers its own version for an unknown one', async function (ctx) {
      const res = await ctx.send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '1999-01-01' },
      })
      expect(res.body.result.protocolVersion).to.equal('2025-11-25')
    })

    it('accepts notifications', async function (ctx) {
      const res = await ctx.send({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      })
      expect(res.statusCode).to.equal(202)
    })

    it('calls tools without the newer result fields', async function (ctx) {
      const res = await ctx.send(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'read_file', arguments: { a: 1 } },
        },
        { 'mcp-protocol-version': '2025-11-25' }
      )
      expect(res.body.result).to.deep.equal({
        content: [{ type: 'text', text: 'hi' }],
      })
      expect(ctx.callTool.firstCall.args).to.deep.equal([
        ctx.grant,
        'read_file',
        { a: 1 },
      ])
    })

    it('refuses an unknown version header', async function (ctx) {
      const res = await ctx.send(
        { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        { 'mcp-protocol-version': '1999-01-01' }
      )
      expect(res.statusCode).to.equal(400)
      expect(res.body.error.code).to.equal(-32022)
    })
  })

  describe('clients without a handshake', function () {
    it('can discover the server', async function (ctx) {
      const res = await ctx.modern('server/discover')
      expect(res.body.result.resultType).to.equal('complete')
      expect(res.body.result.supportedVersions).to.contain(MODERN)
      expect(res.body.result.ttlMs).to.be.a('number')
    })

    it('can call tools', async function (ctx) {
      const res = await ctx.modern('tools/call', { name: 'read_file' })
      expect(res.statusCode).to.equal(200)
      expect(res.body.result.resultType).to.equal('complete')
      expect(res.body.result.content[0].text).to.equal('hi')
    })

    it('must send matching headers', async function (ctx) {
      const res = await ctx.modern(
        'tools/call',
        { name: 'read_file' },
        { 'mcp-name': 'other' }
      )
      expect(res.statusCode).to.equal(400)
      expect(res.body.error.code).to.equal(-32020)
      expect(ctx.callTool.called).to.equal(false)
    })

    it('get 404 for an unknown method', async function (ctx) {
      const res = await ctx.modern('nope')
      expect(res.statusCode).to.equal(404)
      expect(res.body.error.code).to.equal(-32601)
    })
  })

  describe('uploads', function () {
    it('say what was stored', async function (ctx) {
      ctx.takeLink.resolves({ projectId: 'project', path: 'img/a.png' })
      const res = await ctx.upload('12345')
      expect(res.statusCode).to.equal(201)
      expect(res.body).to.equal('Uploaded img/a.png (5 bytes).\n')
    })

    it('need a valid link', async function (ctx) {
      const res = await ctx.upload('12345')
      expect(res.statusCode).to.equal(404)
    })
  })

  it('reports an unknown tool', async function (ctx) {
    const res = await ctx.modern('tools/call', { name: 'nope' })
    expect(res.body.error.code).to.equal(-32602)
  })

  it('refuses batches', async function (ctx) {
    const res = await ctx.send([{ jsonrpc: '2.0', id: 1, method: 'ping' }])
    expect(res.statusCode).to.equal(400)
  })

  it('hides internal errors', async function (ctx) {
    ctx.callTool.withArgs(sinon.match.any, 'boom').rejects(new Error('secret'))
    const res = await ctx.modern('tools/call', { name: 'boom' })
    expect(res.statusCode).to.equal(500)
    expect(JSON.stringify(res.body)).not.to.contain('secret')
  })
})
