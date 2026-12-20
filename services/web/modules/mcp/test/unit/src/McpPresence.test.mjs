import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const APP = '../../../../../app/src'

describe('McpPresence', function () {
  beforeEach(async function (ctx) {
    ctx.clock = sinon.useFakeTimers({ now: 1e12, toFake: ['Date'] })
    ctx.stored = {}
    const multi = {
      hset: (key, field, value) => {
        ctx.stored[key] = { ...ctx.stored[key], [field]: value }
        return multi
      },
      expire: sinon.stub().returnsThis(),
      exec: sinon.stub().resolves(),
    }
    ctx.multi = multi
    ctx.rclient = {
      hget: async (key, field) => ctx.stored[key]?.[field] ?? null,
      hgetall: async key => ctx.stored[key] ?? {},
      multi: () => multi,
    }
    ctx.emitToRoom = sinon.stub()
    ctx.user = { first_name: 'Ada', last_name: '', email: 'ada@example.com' }
    vi.doMock('@overleaf/settings', () => ({ default: { redis: {} } }))
    vi.doMock(`${APP}/infrastructure/RedisWrapper.mjs`, () => ({
      default: { client: () => ctx.rclient },
    }))
    vi.doMock(`${APP}/Features/Editor/EditorRealTimeController.mjs`, () => ({
      default: { emitToRoom: ctx.emitToRoom },
    }))
    vi.doMock(`${APP}/Features/User/UserGetter.mjs`, () => ({
      default: { promises: { getUser: async () => ctx.user } },
    }))
    ctx.presence = await import('../../../app/src/McpPresence.mjs')
    ctx.grant = { userId: 'u', tokenId: 't', agentName: 'Claude' }
    ctx.agent = { id: 'mcp-t', user_id: 'u', name: 'Ada', agent_name: 'Claude' }
  })

  afterEach(function (ctx) {
    ctx.clock.restore()
  })

  it('tells the editors where the agent is', async function (ctx) {
    const place = { doc_id: 'd', row: 3, column: 0 }
    await ctx.presence.showAgent(ctx.grant, 'p', place)
    expect(ctx.emitToRoom.args).to.deep.equal([
      ['p', 'mcp:agent-active', { ...ctx.agent, ...place, expires_in: 120000 }],
    ])
  })

  it('leaves out the name that the user gave to the connection', async function (ctx) {
    ctx.grant.agentName = 'Claude Code (my-latex)'
    await ctx.presence.showAgent(ctx.grant, 'p')
    const [agent] = await ctx.presence.getActiveAgents('p')
    expect(agent.agent_name).to.equal('Claude Code')
  })

  it('keeps the place until the agent moves to another document', async function (ctx) {
    const { showAgent, getActiveAgents } = ctx.presence
    const place = { doc_id: 'd', row: 3, column: 0 }
    await showAgent(ctx.grant, 'p', place)
    await showAgent(ctx.grant, 'p')
    await showAgent(ctx.grant, 'p', { doc_id: 'd' })
    expect((await getActiveAgents('p'))[0]).to.include(place)
    await showAgent(ctx.grant, 'p', { doc_id: 'e' })
    expect(await getActiveAgents('p')).to.deep.equal([
      { ...ctx.agent, doc_id: 'e', expires_in: 120000 },
    ])
  })

  it('forgets an agent after two minutes', async function (ctx) {
    await ctx.presence.showAgent(ctx.grant, 'p')
    ctx.clock.tick(119 * 1000)
    expect(await ctx.presence.getActiveAgents('p')).to.deep.equal([
      { ...ctx.agent, expires_in: 1000 },
    ])
    ctx.clock.tick(1000)
    expect(await ctx.presence.getActiveAgents('p')).to.deep.equal([])
  })

  it('uses the email address of a user without a name', async function (ctx) {
    ctx.user.first_name = ''
    await ctx.presence.showAgent(ctx.grant, 'p')
    expect(ctx.emitToRoom.args[0][2].name).to.equal('ada@example.com')
  })

  it('does not fail', async function (ctx) {
    ctx.multi.exec.rejects(new Error('redis'))
    await ctx.presence.showAgent(ctx.grant, 'p')
    expect(ctx.emitToRoom.called).to.equal(false)
  })
})
