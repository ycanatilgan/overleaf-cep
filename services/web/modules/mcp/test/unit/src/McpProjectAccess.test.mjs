import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const FEATURES = '../../../../../app/src/Features'

describe('McpProjectAccess', function () {
  beforeEach(async function (ctx) {
    ctx.getLevel = sinon.stub().resolves('owner')
    vi.doMock(`${FEATURES}/Authorization/AuthorizationManager.mjs`, () => ({
      default: { promises: { getPrivilegeLevelForProject: ctx.getLevel } },
    }))
    ctx.access = await import('../../../app/src/McpProjectAccess.mjs')
    ctx.grant = {
      userId: 'user',
      permissions: new Set(['write']),
      projectIds: null,
    }
  })

  it('ignores the site-admin role and public access', async function (ctx) {
    expect(await ctx.access.getProjectLevel(ctx.grant, 'p1')).to.equal('owner')
    expect(ctx.getLevel.args).to.deep.equal([
      ['user', 'p1', null, { ignoreSiteAdmin: true, ignorePublicAccess: true }],
    ])
  })

  it('refuses projects the token does not cover', async function (ctx) {
    ctx.grant.projectIds = new Set(['p1'])
    await ctx.access.getProjectLevel(ctx.grant, 'p1')
    await expect(
      ctx.access.getProjectLevel(ctx.grant, 'p2')
    ).to.be.rejectedWith(/no access/)
    expect(ctx.getLevel.callCount).to.equal(1)
  })

  it('refuses projects the user is not a member of', async function (ctx) {
    ctx.getLevel.resolves(false)
    await expect(
      ctx.access.getProjectLevel(ctx.grant, 'p1')
    ).to.be.rejectedWith(/no access/)
  })

  it('refuses to write without the permission', async function (ctx) {
    ctx.grant.permissions = new Set()
    await expect(ctx.access.getWriteLevel(ctx.grant, 'p1')).to.be.rejectedWith(
      /read-only/
    )
  })

  it('refuses to write for viewers', async function (ctx) {
    ctx.getLevel.resolves('readOnly')
    await expect(ctx.access.getWriteLevel(ctx.grant, 'p1')).to.be.rejectedWith(
      /only view/
    )
  })

  it('lets reviewers through, to suggest', async function (ctx) {
    ctx.getLevel.resolves('review')
    expect(await ctx.access.getWriteLevel(ctx.grant, 'p1')).to.equal('review')
  })
})
