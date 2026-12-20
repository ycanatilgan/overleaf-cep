import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

describe('McpRateLimits', function () {
  beforeEach(function (ctx) {
    ctx.created = {}
    ctx.consume = sinon.stub().resolves()
    vi.doMock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({
      RateLimiter: class {
        constructor(name, options) {
          ctx.created[name] = options
        }

        consume(...args) {
          return ctx.consume(...args)
        }
      },
    }))
    ctx.load = async (env = {}) => {
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
      return await import('../../../app/src/McpRateLimits.mjs')
    }
  })

  afterEach(function () {
    vi.unstubAllEnvs()
  })

  it('counts with the limiters of the site', async function (ctx) {
    const { isLimited } = await ctx.load()
    expect(ctx.created).to.have.property('compile-project-http')
    await isLimited('COMPILE', 'user', 'project')
    await isLimited('CREATE_PROJECT', 'user')
    expect(ctx.consume.args.map(args => args[0])).to.deep.equal([
      'project:user',
      'user',
    ])
  })

  it('has the same limits as the routes of the editor', async function (ctx) {
    const root = new URL('../../../../../app/src/', import.meta.url)
    await ctx.load()
    const sources = await Promise.all(
      ['router.mjs', 'Features/Uploads/UploadsRouter.mjs'].map(file =>
        readFile(new URL(file, root), 'utf8')
      )
    )
    const source = sources.join('\n').replace(/\s+/g, ' ')
    for (const [name, limit] of [
      ['compile-project-http', 'points: 200, duration: 10 * 60'],
      ['file-upload', 'points: 500, duration: 60 * 15'],
      ['create-project', 'points: 20, duration: 60'],
    ]) {
      expect(source).to.contain(`new RateLimiter('${name}', { ${limit}, })`)
    }
    expect(ctx.created['compile-project-http']).to.deep.equal({
      points: 200,
      duration: 600,
    })
    expect(ctx.created['file-upload']).to.deep.equal({
      points: 500,
      duration: 900,
    })
    expect(ctx.created['create-project']).to.deep.equal({
      points: 20,
      duration: 60,
    })
  })

  it('can repeat the limits of a proxy', async function (ctx) {
    const { isLimited } = await ctx.load({
      MCP_RATE_LIMIT_COMPILE: '15/60',
      MCP_RATE_LIMIT_COMPILE_PROJECT: '30/60',
    })
    expect(ctx.created['mcp-compile']).to.deep.equal({
      points: 15,
      duration: 60,
    })
    await isLimited('COMPILE', 'user', 'project')
    expect(ctx.consume.args.map(args => args[0])).to.deep.equal([
      'user',
      'project',
      'project:user',
    ])
  })

  it('does not start with a wrong value', async function (ctx) {
    await expect(
      ctx.load({ MCP_RATE_LIMIT_UPLOAD: '0/60' })
    ).to.be.rejectedWith(/MCP_RATE_LIMIT_UPLOAD/)
  })

  it('tells when a limit is reached', async function (ctx) {
    const { isLimited } = await ctx.load()
    expect(await isLimited('UPLOAD', 'user', 'project')).to.equal(false)
    ctx.consume.callsFake(() => Promise.reject({ msBeforeNext: 1 })) // eslint-disable-line prefer-promise-reject-errors
    expect(await isLimited('UPLOAD', 'user', 'project')).to.equal(true)
    ctx.consume.rejects(new Error('redis is down'))
    await expect(isLimited('UPLOAD', 'user', 'project')).to.be.rejectedWith(
      'redis'
    )
  })
})
