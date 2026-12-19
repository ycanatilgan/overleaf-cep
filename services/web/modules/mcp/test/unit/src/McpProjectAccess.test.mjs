import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const FEATURES = '../../../../../app/src/Features'

describe('McpProjectAccess', function () {
  beforeEach(async function (ctx) {
    ctx.getLevel = sinon.stub().resolves('owner')
    vi.doMock(`${FEATURES}/Authorization/AuthorizationManager.mjs`, () => ({
      default: {
        promises: { getPrivilegeLevelForProject: ctx.getLevel },
        isRestrictedUser: (user, level, isTokenMember, isInvited) =>
          isTokenMember && !isInvited,
      },
    }))
    ctx.viaLink = false
    vi.doMock(`${FEATURES}/Collaborators/CollaboratorsGetter.mjs`, () => ({
      default: {
        promises: {
          userIsTokenMember: async () => ctx.viaLink,
          isUserInvitedMemberOfProject: async () => !ctx.viaLink,
        },
      },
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

  describe('files and settings', function () {
    it('are closed to reviewers', async function (ctx) {
      ctx.getLevel.resolves('review')
      await expect(
        ctx.access.requireEditor(ctx.grant, 'p1')
      ).to.be.rejectedWith(/reviewer/)
    })

    it('are open to editors', async function (ctx) {
      ctx.getLevel.resolves('readAndWrite')
      await ctx.access.requireEditor(ctx.grant, 'p1')
      await expect(ctx.access.requireOwner(ctx.grant, 'p1')).to.be.rejectedWith(
        /owner/
      )
    })
  })

  describe('sharing', function () {
    it('needs its own permission', async function (ctx) {
      await expect(
        ctx.access.requireSharing(ctx.grant, 'p1')
      ).to.be.rejectedWith(/did not allow/)
      ctx.grant.permissions = new Set(['share'])
      await ctx.access.requireSharing(ctx.grant, 'p1')
    })

    it('is for owners only', async function (ctx) {
      ctx.grant.permissions = new Set(['write', 'share'])
      ctx.getLevel.resolves('readAndWrite')
      await expect(
        ctx.access.requireSharing(ctx.grant, 'p1')
      ).to.be.rejectedWith(/owner/)
    })
  })

  describe('members and comments', function () {
    beforeEach(function (ctx) {
      ctx.getLevel.resolves('readOnly')
    })

    it('are open to invited viewers', async function (ctx) {
      await ctx.access.getCommentLevel(ctx.grant, 'p1')
    })

    it('are closed to viewers with a link', async function (ctx) {
      ctx.viaLink = true
      await expect(
        ctx.access.getMemberLevel(ctx.grant, 'p1')
      ).to.be.rejectedWith(/view link/)
    })

    it('cannot be added to with a read-only token', async function (ctx) {
      ctx.grant.permissions = new Set(['share'])
      await ctx.access.getMemberLevel(ctx.grant, 'p1')
      await expect(
        ctx.access.getCommentLevel(ctx.grant, 'p1')
      ).to.be.rejectedWith(/read-only/)
    })
  })
})
