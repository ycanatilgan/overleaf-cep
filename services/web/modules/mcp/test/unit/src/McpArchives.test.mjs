import fs from 'node:fs/promises'
import os from 'node:os'
import Path from 'node:path'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const FEATURES = '../../../../../app/src/Features'

describe('McpArchives', function () {
  beforeEach(async function (ctx) {
    ctx.zipped = { 'a.tex': 'a', 'img/b.png': 'b', '__MACOSX/a.tex': 'x' }
    ctx.entities = {
      docs: [{ path: '/main.tex' }, { path: '/img/old.tex' }],
      files: [{ path: '/img/c.png', file: { hash: 'h' } }],
      folders: [{ path: '/' }, { path: '/img' }],
    }
    ctx.importFile = sinon.stub().resolves()

    vi.doMock(`${FEATURES}/DocumentUpdater/DocumentUpdaterHandler.mjs`, () => ({
      default: {
        promises: { flushProjectToMongo: sinon.stub().resolves() },
      },
    }))
    ctx.requestBlob = sinon
      .stub()
      .callsFake(async () => ({ stream: Readable.from([Buffer.from('png')]) }))
    vi.doMock(`${FEATURES}/History/HistoryManager.mjs`, () => ({
      default: { promises: { requestBlobWithProjectId: ctx.requestBlob } },
    }))
    vi.doMock(`${FEATURES}/Project/ProjectEntityHandler.mjs`, () => ({
      default: {
        promises: {
          getAllEntities: async () => ctx.entities,
          getAllDocs: async () => ({
            '/main.tex': { lines: ['main'] },
            '/img/old.tex': { lines: ['old', 'text'] },
          }),
        },
      },
    }))
    vi.doMock(`${FEATURES}/Uploads/ArchiveManager.mjs`, () => ({
      default: {
        promises: {
          extractZipArchive: async (_, dir) => {
            for (const [name, content] of Object.entries(ctx.zipped)) {
              const target = Path.join(dir, name)
              await fs.mkdir(Path.dirname(target), { recursive: true })
              await fs.writeFile(target, content)
            }
          },
        },
      },
    }))
    vi.doMock(`${FEATURES}/Uploads/FileTypeManager.mjs`, () => ({
      default: { shouldIgnore: path => path.startsWith('__MACOSX') },
    }))
    vi.doMock('../../../app/src/McpDocuments.mjs', () => ({
      withoutSlash: path => path.replace(/^\/+/, ''),
    }))
    vi.doMock('../../../app/src/McpFileTools.mjs', () => ({
      checkPath: path => path,
      importFile: ctx.importFile,
      temporaryPath: () =>
        (ctx.dir = Path.join(os.tmpdir(), `mcp-test-${crypto.randomUUID()}`)),
    }))
    ctx.module = await import('../../../app/src/McpArchives.mjs')
    ctx.run = options =>
      ctx.module.importZip({
        projectId: 'p',
        folder: '',
        fsPath: 'x.zip',
        userId: 'user',
        replace: false,
        ...options,
      })
  })

  it('adds the files with their folders', async function (ctx) {
    const paths = await ctx.run({ folder: 'new' })
    expect(paths).to.deep.equal(['new/a.tex', 'new/img/b.png'])
    expect(ctx.importFile.args.map(([file]) => file.path)).to.deep.equal(paths)
    await expect(fs.stat(ctx.dir)).to.be.rejectedWith(/ENOENT/)
  })

  it('changes nothing when a file exists', async function (ctx) {
    ctx.zipped = { 'a.tex': '', 'main.tex': '' }
    await expect(ctx.run()).to.be.rejectedWith(/1 of the files.*main\.tex/)
    expect(ctx.importFile.called).to.equal(false)
    await ctx.run({ replace: true })
    expect(ctx.importFile.callCount).to.equal(2)
  })

  it('does not mix up files and folders', async function (ctx) {
    for (const name of ['img', 'main.tex/a.tex']) {
      ctx.zipped = { [name]: '' }
      await expect(ctx.run({ replace: true })).to.be.rejectedWith(/same name/)
    }
    expect(ctx.importFile.called).to.equal(false)
  })

  it('limits the number of files', async function (ctx) {
    const count = ctx.module.MAX_ZIP_FILES + 1
    ctx.zipped = Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`${i}.tex`, ''])
    )
    await expect(ctx.run()).to.be.rejectedWith(/at most/)
    expect(ctx.importFile.called).to.equal(false)
  })

  it('says how far it came', async function (ctx) {
    const error = new Error('limit')
    error.name = 'ProjectSizeLimitError'
    ctx.importFile.onSecondCall().rejects(error)
    await expect(ctx.run()).to.be.rejectedWith(
      /Stopped at img\/b\.png.*The 1 files before/
    )
  })

  it('packs a folder or the whole project', async function (ctx) {
    const names = async folder => {
      const data = await buffer(await ctx.module.openZip('p', folder))
      return [
        'main.tex',
        'img/old.tex',
        'img/c.png',
        'old.tex',
        'c.png',
      ].filter(name => hasEntry(data, name))
    }
    const hasEntry = (zip, name) => {
      // Central directory: the name follows 42 bytes after the signature.
      for (let at = zip.indexOf('PK\x01\x02'); at >= 0; ) {
        const length = zip.readUInt16LE(at + 28)
        if (zip.toString('utf8', at + 46, at + 46 + length) === name)
          return true
        at = zip.indexOf('PK\x01\x02', at + 46)
      }
      return false
    }
    expect(await names('')).to.deep.equal([
      'main.tex',
      'img/old.tex',
      'img/c.png',
    ])
    expect(await names('img')).to.deep.equal(['old.tex', 'c.png'])
  })

  it('ends the download when a file cannot be read', async function (ctx) {
    ctx.requestBlob.rejects(new Error('gone'))
    const archive = await ctx.module.openZip('p', '')
    await expect(buffer(archive)).to.be.rejectedWith(/gone/)
  })
})
