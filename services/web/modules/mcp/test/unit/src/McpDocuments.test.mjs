import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const MODULE_PATH = '../../../app/src/McpDocuments.mjs'
const FEATURES = '../../../../../app/src/Features'

describe('McpDocuments', function () {
  beforeEach(async function (ctx) {
    ctx.doc = { lines: ['one', 'two'], version: 7 }
    ctx.project = {}
    ctx.DocumentUpdaterHandler = {
      promises: {
        flushDocToMongo: sinon.stub().resolves(),
        setDocument: sinon.stub().resolves(),
      },
    }
    vi.doMock(`${FEATURES}/DocumentUpdater/DocumentUpdaterHandler.mjs`, () => ({
      default: ctx.DocumentUpdaterHandler,
    }))
    vi.doMock(`${FEATURES}/Project/ProjectEntityHandler.mjs`, () => ({
      default: {
        promises: {
          getDoc: sinon.stub().callsFake(async () => ({ ...ctx.doc })),
          getAllEntities: sinon.stub().resolves({
            docs: [{ path: '/sections/a.tex', doc: { _id: 'doc' } }],
            files: [{ path: '/fig.png', file: { _id: 'file' } }],
            folders: [
              { path: '/', folder: { _id: 'root' } },
              { path: '/sections', folder: { _id: 'folder' } },
            ],
          }),
        },
      },
    }))
    vi.doMock(`${FEATURES}/Project/ProjectGetter.mjs`, () => ({
      default: {
        promises: {
          getProject: sinon.stub().callsFake(async () => ctx.project),
        },
      },
    }))
    ctx.McpDocuments = await import(MODULE_PATH)
    const { RequestFailedError } = await import('@overleaf/fetch-utils')
    ctx.requestFailed = status =>
      new RequestFailedError('http://document-updater', {}, { status })
    ctx.change = opts =>
      ctx.McpDocuments.changeDoc({
        projectId: 'project',
        docId: 'doc',
        userId: 'user',
        level: 'owner',
        change: text => text.replace('two', 'TWO'),
        ...opts,
      })
    ctx.setDocument = ctx.DocumentUpdaterHandler.promises.setDocument
  })

  it('sends the version the change is based on', async function (ctx) {
    const result = await ctx.change()
    expect(result.changed).to.equal(true)
    expect(ctx.setDocument.args).to.deep.equal([
      ['project', 'doc', 'user', ['one', 'TWO'], 'mcp', false, 7],
    ])
  })

  it('starts again from the new text after a concurrent edit', async function (ctx) {
    ctx.setDocument.onFirstCall().callsFake(async () => {
      ctx.doc = { lines: ['zero', 'one', 'two'], version: 8 }
      throw ctx.requestFailed(422)
    })
    await ctx.change()
    expect(ctx.setDocument.secondCall.args.slice(3)).to.deep.equal([
      ['zero', 'one', 'TWO'],
      'mcp',
      false,
      8,
    ])
  })

  it('gives up when the document keeps changing', async function (ctx) {
    ctx.setDocument.rejects(ctx.requestFailed(422))
    await expect(ctx.change()).to.be.rejectedWith(/editing this file right now/)
    expect(ctx.setDocument.callCount).to.equal(5)
  })

  it('does not hide other failures', async function (ctx) {
    ctx.setDocument.rejects(ctx.requestFailed(500))
    await expect(ctx.change()).to.be.rejectedWith('request failed')
    expect(ctx.setDocument.callCount).to.equal(1)
  })

  it('writes nothing when nothing changes', async function (ctx) {
    const result = await ctx.change({ change: text => text })
    expect(result.changed).to.equal(false)
    expect(ctx.setDocument.called).to.equal(false)
  })

  describe('suggestions', function () {
    const suggested = ctx => ctx.setDocument.firstCall.args[5]

    it('are forced for reviewers', async function (ctx) {
      await ctx.change({ level: 'review', suggest: false })
      expect(suggested(ctx)).to.equal(true)
    })

    it('follow the project when nothing is asked', async function (ctx) {
      ctx.project = { track_changes: { user: true } }
      await ctx.change()
      expect(suggested(ctx)).to.equal(true)
    })

    it('ignore the setting of other users', async function (ctx) {
      ctx.project = { track_changes: { other: true } }
      await ctx.change()
      expect(suggested(ctx)).to.equal(false)
    })

    it('can be turned off by an editor', async function (ctx) {
      ctx.project = { track_changes: true }
      await ctx.change({ level: 'readAndWrite', suggest: false })
      expect(suggested(ctx)).to.equal(false)
    })
  })

  it('finds files with or without a leading slash', async function (ctx) {
    const { findEntity, findDoc } = ctx.McpDocuments
    expect((await findEntity('p', 'sections/a.tex')).type).to.equal('doc')
    expect((await findEntity('p', './sections/a.tex')).type).to.equal('doc')
    expect((await findEntity('p', '/fig.png')).type).to.equal('file')
    expect((await ctx.McpDocuments.lookUp('p', 'sections/')).type).to.equal(
      'folder'
    )
    await expect(findEntity('p', 'sections')).to.be.rejectedWith(/no file/)
    await expect(findEntity('p', 'nope.tex')).to.be.rejectedWith(/no file/)
    await expect(findDoc('p', 'fig.png')).to.be.rejectedWith(/not an editable/)
  })
})
