import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const FEATURES = '../../../../../app/src/Features'
const PROJECT_ID = 'a'.repeat(24)

describe('McpFileTools', function () {
  beforeEach(async function (ctx) {
    ctx.entities = {
      'main.tex': { type: 'doc', path: 'main.tex', entity: { _id: 'main' } },
      'a.tex': { type: 'doc', path: 'a.tex', entity: { _id: 'a' } },
      img: { type: 'folder', path: 'img', entity: { _id: 'img' } },
      'fig.png': { type: 'file', path: 'fig.png', entity: { hash: 'h' } },
    }
    ctx.editor = {
      addDoc: sinon.stub().resolves(),
      deleteEntity: sinon.stub().resolves(),
      mkdirp: sinon.stub().resolves({ lastFolder: { _id: 'target' } }),
      moveEntity: sinon.stub().resolves(),
      renameEntity: sinon.stub().resolves(),
      upsertDoc: sinon.stub().resolves(),
      upsertFile: sinon.stub().resolves(),
    }
    ctx.requireEditor = sinon.stub().resolves()
    ctx.createLink = sinon.stub().resolves('https://latex.example/link')

    vi.doMock('@overleaf/settings', () => ({
      default: {
        max_doc_length: 1000,
        maxUploadSize: 50 * 1024 * 1024,
        path: { uploadFolder: '/nonexistent' },
      },
    }))
    vi.doMock(`${FEATURES}/Editor/EditorController.mjs`, () => ({
      default: { promises: ctx.editor },
    }))
    vi.doMock(`${FEATURES}/Uploads/FileSystemImportManager.mjs`, () => ({
      default: {
        promises: {
          importFile: async fsPath => ({ type: 'file', fsPath }),
        },
      },
    }))
    vi.doMock('../../../app/src/McpDocuments.mjs', () => ({
      SOURCE: 'mcp',
      lookUp: async (_, path) =>
        ctx.entities[path.replace(/^\/+|\/+$/g, '')] ?? null,
      withoutSlash: path => path.replace(/^\.?\/+/, ''),
    }))
    vi.doMock('../../../app/src/McpLinks.mjs', () => ({
      createLink: ctx.createLink,
      LINK_MINUTES: 15,
    }))
    vi.doMock('../../../app/src/McpProjectAccess.mjs', () => ({
      getProjectLevel: sinon.stub().resolves('owner'),
      requireEditor: ctx.requireEditor,
    }))
    vi.doMock('../../../app/src/McpRateLimits.mjs', () => ({
      isLimited: sinon.stub().resolves(false),
    }))
    ctx.module = await import('../../../app/src/McpFileTools.mjs')
    ctx.run = async (name, args) => {
      const tool = ctx.module.FILE_TOOLS.find(t => t.name === name)
      const parsed = tool.schema.parse({ project_id: PROJECT_ID, ...args })
      const content = await tool.run({ userId: 'user', tokenId: 't' }, parsed)
      return content[0].text
    }
  })

  it('checks access before anything else', async function (ctx) {
    ctx.requireEditor.rejects(new Error('no access'))
    const calls = {
      create_file: { path: 'b.tex', content: '' },
      create_folder: { path: 'x' },
      get_upload_link: { path: 'b.png' },
      move_file: { path: 'a.tex', new_path: 'b.tex' },
      delete_file: { path: 'a.tex' },
    }
    for (const [name, args] of Object.entries(calls)) {
      await expect(ctx.run(name, args)).to.be.rejectedWith('no access')
    }
    for (const stub of [...Object.values(ctx.editor), ctx.createLink]) {
      expect(stub.called).to.equal(false)
    }
  })

  it('refuses unsafe paths', async function (ctx) {
    for (const path of ['../x.tex', 'a/../../x', 'a//b', 'x/', '/', 'a\\b']) {
      await expect(
        ctx.run('create_file', { path, content: '' })
      ).to.be.rejectedWith(/not a valid path/)
    }
    expect(ctx.editor.mkdirp.called).to.equal(false)
  })

  it('creates a text file and its folder', async function (ctx) {
    await ctx.run('create_file', { path: 'x/y/b.tex', content: 'a\r\nb' })
    expect(ctx.editor.mkdirp.firstCall.args).to.deep.equal([
      PROJECT_ID,
      '/x/y',
      'user',
    ])
    expect(ctx.editor.addDoc.firstCall.args).to.deep.equal([
      PROJECT_ID,
      'target',
      'b.tex',
      ['a', 'b'],
      'mcp',
      'user',
    ])
  })

  it('does not create over something that exists', async function (ctx) {
    for (const path of ['a.tex', 'img']) {
      await expect(
        ctx.run('create_file', { path, content: '' })
      ).to.be.rejectedWith(/already exists/)
      await expect(ctx.run('get_upload_link', { path })).to.be.rejectedWith(
        /already exists/
      )
    }
  })

  it('refuses broken base64', async function (ctx) {
    await expect(
      ctx.run('create_file', {
        path: 'b.png',
        content: 'not base64!',
        encoding: 'base64',
      })
    ).to.be.rejectedWith(/not valid base64/)
  })

  it('replaces an uploaded file only when allowed', async function (ctx) {
    const file = {
      projectId: PROJECT_ID,
      path: 'a.tex',
      fsPath: '/tmp/x',
      userId: 'user',
    }
    await expect(
      ctx.module.importFile({ ...file, replace: false })
    ).to.be.rejectedWith(/already exists/)
    await expect(
      ctx.module.importFile({ ...file, path: 'img', replace: true })
    ).to.be.rejectedWith(/is a folder/)
    await ctx.module.importFile({ ...file, replace: true })
    expect(ctx.editor.upsertFile.callCount).to.equal(1)
  })

  describe('move_file', function () {
    it('only renames within a folder', async function (ctx) {
      await ctx.run('move_file', { path: 'a.tex', new_path: 'b.tex' })
      expect(ctx.editor.moveEntity.called).to.equal(false)
      expect(ctx.editor.renameEntity.firstCall.args[3]).to.equal('b.tex')
    })

    it('only moves when the name stays', async function (ctx) {
      await ctx.run('move_file', { path: 'a.tex', new_path: 'img/a.tex' })
      expect(ctx.editor.moveEntity.firstCall.args[2]).to.equal('target')
      expect(ctx.editor.renameEntity.called).to.equal(false)
    })

    it('does nothing when the first step would collide', async function (ctx) {
      ctx.entities['img/a.tex'] = { type: 'doc', path: 'img/a.tex' }
      await expect(
        ctx.run('move_file', { path: 'a.tex', new_path: 'img/b.tex' })
      ).to.be.rejectedWith(/already exists/)
      expect(ctx.editor.moveEntity.called).to.equal(false)
    })

    it('does not move a folder into itself', async function (ctx) {
      await expect(
        ctx.run('move_file', { path: 'img', new_path: 'img/sub/img' })
      ).to.be.rejectedWith(/into itself/)
    })
  })

  it('deletes a folder only when told so', async function (ctx) {
    await expect(ctx.run('delete_file', { path: 'img' })).to.be.rejectedWith(
      /recursive/
    )
    await ctx.run('delete_file', { path: 'img', recursive: true })
    expect(ctx.editor.deleteEntity.firstCall.args).to.deep.equal([
      PROJECT_ID,
      'img',
      'folder',
      'mcp',
      'user',
    ])
  })

  it('creates an empty file and an empty folder', async function (ctx) {
    await ctx.run('create_file', { path: 'empty.tex' })
    expect(ctx.editor.addDoc.firstCall.args[3]).to.deep.equal([''])
    ctx.editor.mkdirp.resetHistory()
    await ctx.run('create_folder', { path: 'x/y/' })
    expect(ctx.editor.mkdirp.args).to.deep.equal([[PROJECT_ID, '/x/y', 'user']])
    await expect(ctx.run('create_folder', { path: 'img' })).to.be.rejectedWith(
      /already exists/
    )
    await expect(ctx.run('create_folder', { path: '../x' })).to.be.rejectedWith(
      /not a valid path/
    )
  })

  it('gives a link to upload a zip', async function (ctx) {
    const folders = { '/': '', img: 'img', 'new/one/': 'new/one' }
    for (const [path, folder] of Object.entries(folders)) {
      await ctx.run('get_upload_link', { path, unzip: true })
      const [, target] = ctx.createLink.lastCall.args
      expect(target).to.include({ path: folder, unzip: true, replace: false })
    }
    await expect(
      ctx.run('get_upload_link', { path: 'a.tex', unzip: true })
    ).to.be.rejectedWith(/not a folder/)
    await expect(
      ctx.run('get_upload_link', { path: 'a/../..', unzip: true })
    ).to.be.rejectedWith(/not a valid path/)
  })

  it('gives links to download files and folders', async function (ctx) {
    const expected = [
      ['a.tex', { kind: 'doc', docId: 'a', filename: 'a.tex' }],
      ['fig.png', { kind: 'file', hash: 'h', filename: 'fig.png' }],
      ['img', { kind: 'zip', folder: 'img', filename: 'img.zip' }],
      [undefined, { kind: 'zip', folder: '', filename: 'project.zip' }],
    ]
    for (const [path, target] of expected) {
      await ctx.run('get_file_link', { path })
      expect(ctx.createLink.lastCall.args[1]).to.include(target)
    }
    await expect(ctx.run('get_file_link', { path: 'no' })).to.be.rejectedWith(
      /no file or folder/
    )
  })
})
