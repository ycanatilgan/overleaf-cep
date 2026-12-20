import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const APP = '../../../../../app/src'
const PROJECT_ID = 'a'.repeat(24)

describe('McpTools', function () {
  beforeEach(async function (ctx) {
    ctx.grant = {
      userId: 'user',
      tokenId: 'token',
      permissions: new Set(['write']),
      projectIds: null,
    }
    ctx.state = { state: 'done', status: 'success', build: 'b', hasPdf: true }
    ctx.log = ''
    ctx.bibliographyLog = null
    ctx.renderPage = sinon.stub().resolves(Buffer.from('jpeg'))
    vi.stubEnv('ENABLE_PDF_CONVERSIONS', 'true')
    ctx.changeDoc = sinon.stub().resolves({ changed: false })

    const features = {
      'DocumentUpdater/DocumentUpdaterHandler': {},
      'History/HistoryManager': {},
      'Project/ProjectEntityHandler': {},
      'Project/ProjectGetter': {},
    }
    for (const [name, promises] of Object.entries(features)) {
      vi.doMock(`${APP}/Features/${name}.mjs`, () => ({
        default: { promises },
      }))
    }
    ctx.isLimited = sinon.stub().resolves(false)
    vi.doMock('../../../app/src/McpRateLimits.mjs', () => ({
      isLimited: ctx.isLimited,
    }))
    ctx.showAgent = sinon.stub().resolves()
    vi.doMock('../../../app/src/McpPresence.mjs', () => ({
      showAgent: ctx.showAgent,
    }))
    vi.doMock('../../../app/src/McpCompiler.mjs', () => ({
      compile: async () => ctx.state,
      getCompileState: async () => ctx.state,
      readLog: async () => ctx.log,
      readBibliographyLog: async () => ctx.bibliographyLog,
      renderPage: ctx.renderPage,
    }))
    vi.doMock('../../../app/src/McpLinks.mjs', () => ({
      createLink: sinon.stub(),
      LINK_MINUTES: 15,
    }))
    for (const name of [
      'Analysis',
      'Comment',
      'File',
      'History',
      'Member',
      'Project',
    ]) {
      vi.doMock(`../../../app/src/Mcp${name}Tools.mjs`, () => ({
        [`${name.toUpperCase()}_TOOLS`]: [],
      }))
    }
    vi.doMock('../../../app/src/McpDocuments.mjs', () => ({
      changeDoc: ctx.changeDoc,
      findDoc: async (_, path) => ({ path, entity: { _id: 'doc' } }),
      findEntity: sinon.stub(),
      readDoc: sinon.stub(),
      withoutSlash: path => path,
    }))
    vi.doMock('../../../app/src/McpProjectAccess.mjs', () => ({
      getProjectLevel: async () => 'owner',
      getWriteLevel: async () => 'owner',
    }))
    ctx.tools = await import('../../../app/src/McpTools.mjs')
    ctx.call = (name, args) =>
      ctx.tools.callTool(ctx.grant, name, { project_id: PROJECT_ID, ...args })
  })

  it('describes the arguments of every tool', function (ctx) {
    for (const tool of ctx.tools.listTools(ctx.grant)) {
      expect(tool.inputSchema.type).to.equal('object')
      expect(tool.inputSchema.additionalProperties).to.equal(false)
      expect(tool.annotations.readOnlyHint).to.be.a('boolean')
    }
  })

  it('hides the writing tools from a read-only token', async function (ctx) {
    ctx.grant.permissions = new Set()
    const names = ctx.tools.listTools(ctx.grant).map(tool => tool.name)
    expect(names).to.contain('read_file')
    expect(names).not.to.contain('edit_file')
    expect(names).not.to.contain('rewrite_file')
    expect(await ctx.call('edit_file', {})).to.equal(null)
  })

  it('explains invalid arguments', async function (ctx) {
    const result = await ctx.call('edit_file', { path: 'a.tex', edits: [] })
    expect(result.isError).to.equal(true)
    expect(result.content[0].text).to.match(/Invalid arguments.*edits/)
    expect(ctx.changeDoc.called).to.equal(false)
  })

  it('stops compiling at the limit', async function (ctx) {
    await ctx.call('compile')
    expect(ctx.isLimited.args).to.deep.equal([['COMPILE', 'user', PROJECT_ID]])
    ctx.isLimited.resolves(true)
    const result = await ctx.call('compile')
    expect(result.isError).to.equal(true)
    expect(result.content[0].text).to.match(/Too many/)
  })

  it('shows the agent where it edits', async function (ctx) {
    ctx.changeDoc.resolves({ changed: true, before: 'a\nb', after: 'a\nbcd' })
    await ctx.call('rewrite_file', { path: 'a', version: 1, content: 'x' })
    expect(ctx.showAgent.args).to.deep.equal([
      [ctx.grant, PROJECT_ID, { doc_id: 'doc', row: 1, column: 3 }],
    ])
  })

  it('shows the agent after other calls, unless they fail', async function (ctx) {
    await ctx.call('compile')
    expect(ctx.showAgent.args).to.deep.equal([[ctx.grant, PROJECT_ID]])
    ctx.isLimited.resolves(true)
    await ctx.call('compile')
    expect(ctx.showAgent.callCount).to.equal(1)
  })

  it('hides internal errors', async function (ctx) {
    ctx.changeDoc.rejects(new Error('secret'))
    const result = await ctx.call('rewrite_file', {
      path: 'a',
      version: 1,
      content: '',
    })
    expect(result.isError).to.equal(true)
    expect(result.content[0].text).not.to.contain('secret')
  })

  it('does not rewrite a file that changed in between', async function (ctx) {
    ctx.changeDoc.callsFake(async ({ change }) => {
      expect(change('old', 7)).to.equal('x')
      change('old, and more', 8)
    })
    const result = await ctx.call('rewrite_file', {
      path: 'a',
      version: 7,
      content: 'x',
    })
    expect(result.content[0].text).to.match(/Nothing was changed/)
  })

  describe('compile', function () {
    const run = async ctx => (await ctx.call('compile')).content[0].text

    it('reports a success', async function (ctx) {
      expect(await run(ctx)).to.match(/^Compiled successfully/)
    })

    it('reports errors even when there is a PDF', async function (ctx) {
      ctx.log = './main.tex:3: Undefined control sequence.\nl.3 \\foo'
      const text = await run(ctx)
      expect(text).to.match(/^Compiled with errors/)
      expect(text).to.contain('main.tex:3: Undefined control sequence.')
    })

    it('says when it takes longer', async function (ctx) {
      ctx.state = { state: 'running', startedAt: 'now' }
      expect(await run(ctx)).to.match(/^Still compiling/)
    })
  })

  describe('the bibliography in a compile result', function () {
    const run = async ctx => (await ctx.call('compile')).content[0].text

    it('is not a success when BibTeX fails', async function (ctx) {
      ctx.log = '(./output.bbl)'
      ctx.bibliographyLog =
        "I couldn't open style file x.bst\n---line 5 of file output.aux"
      const text = await run(ctx)
      expect(text).to.match(/^Compiled with errors/)
      expect(text).to.contain("I couldn't open style file x.bst")
    })

    it('is an error when it was not created', async function (ctx) {
      ctx.log = 'No file output.bbl.'
      const text = await run(ctx)
      expect(text).to.match(/^Compiled with errors/)
      expect(text).to.contain('check_bibliography')
    })

    it('ignores a log that is left over', async function (ctx) {
      ctx.log = '(./main.tex)'
      ctx.bibliographyLog =
        "I couldn't open style file x.bst---line 5 of file a"
      expect(await run(ctx)).to.match(/^Compiled successfully/)
    })
  })

  describe('get_compile_log', function () {
    const read = async (ctx, args) =>
      (await ctx.call('get_compile_log', args)).content.map(c => c.text)

    beforeEach(function (ctx) {
      ctx.log = Array.from({ length: 300 }, (_, i) => `l${i + 1}`).join('\n')
    })

    it('reads from the end unless told where to start', async function (ctx) {
      expect((await read(ctx))[0]).to.contain('lines 101-300 of 300')
      expect((await read(ctx, { limit: 2 }))[1]).to.equal('l299\nl300')
      expect((await read(ctx, { offset: 5, limit: 2 }))[1]).to.equal('l5\nl6')
    })

    it('reads the log of the bibliography', async function (ctx) {
      const args = { log: 'bibliography' }
      expect((await read(ctx, args))[0]).to.match(/has not run/)
      ctx.bibliographyLog = 'This is BibTeX'
      expect((await read(ctx, args))[1]).to.equal('This is BibTeX')
    })
  })

  describe('view_pdf', function () {
    it('shows pages as images', async function (ctx) {
      ctx.log = 'Output written on output.pdf (2 pages, 1 bytes).'
      const { content } = await ctx.call('view_pdf', { pages: [2, 2, 9] })
      expect(content.map(c => c.text ?? c.mimeType)).to.deep.equal([
        'Page 2 of 2',
        'image/jpeg',
        'There is no page 9: the PDF has 2 pages.',
      ])
      expect(ctx.renderPage.callCount).to.equal(1)
      expect(ctx.isLimited.args).to.deep.equal([
        ['COMPILE', 'user', PROJECT_ID],
      ])
    })

    it('takes only a few pages at a time', async function (ctx) {
      const result = await ctx.call('view_pdf', { pages: [1, 2, 3, 4, 5] })
      expect(result.isError).to.equal(true)
    })

    it('is not offered when pages cannot be rendered', async function (ctx) {
      vi.stubEnv('ENABLE_PDF_CONVERSIONS', '')
      vi.resetModules()
      const tools = await import('../../../app/src/McpTools.mjs')
      const names = tools.listTools(ctx.grant).map(tool => tool.name)
      expect(names).to.contain('get_pdf')
      expect(names).not.to.contain('view_pdf')
    })
  })
})
