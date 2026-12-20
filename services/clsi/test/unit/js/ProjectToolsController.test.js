import fs from 'node:fs/promises'
import os from 'node:os'
import Path from 'node:path'
import sinon from 'sinon'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PROJECT = 'a'.repeat(24)
const USER = 'b'.repeat(24)
const BUILD = '1234-abcd'

describe('ProjectToolsController', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.root = await fs.mkdtemp(Path.join(os.tmpdir(), 'clsi-tools-'))
    const path = {
      compilesDir: Path.join(ctx.root, 'compiles'),
      outputDir: Path.join(ctx.root, 'output'),
    }
    const build = Path.join(
      path.outputDir,
      `${PROJECT}-${USER}`,
      'generated-files',
      BUILD
    )
    await fs.mkdir(path.compilesDir)
    await fs.mkdir(build, { recursive: true })
    await fs.writeFile(Path.join(build, 'output.pdf'), 'pdf')
    ctx.compilesDir = path.compilesDir

    ctx.run = sinon.stub()
    ctx.Settings = {
      path,
      enablePdfConversions: true,
      pdftocairoImage: 'pdftocairo',
      clsi: { docker: { allowedImages: ['tex'] } },
    }
    vi.doMock('@overleaf/settings', () => ({ default: ctx.Settings }))
    vi.doMock('../../../app/js/CommandRunner', () => ({
      default: { promises: { run: ctx.run } },
    }))
    vi.doMock('../../../app/js/OutputCacheManager', () => ({
      default: { CACHE_SUBDIR: 'generated-files' },
    }))
    ctx.controller = (
      await import('../../../app/js/ProjectToolsController')
    ).default
    ctx.call = (name, params, body) =>
      new Promise((resolve, reject) => {
        const res = {
          type: () => res,
          send: resolve,
          json: resolve,
          sendStatus: resolve,
        }
        const req = { params: { project_id: PROJECT, ...params }, body }
        ctx.controller[name](req, res, reject)
      })
    ctx.page = params =>
      ctx.call('getPdfPage', {
        user_id: USER,
        build_id: BUILD,
        page: '3',
        ...params,
      })
  })

  afterEach(async function (ctx) {
    // The answer is sent before the folder is removed.
    await vi.waitFor(async () =>
      expect(await fs.readdir(ctx.compilesDir)).to.deep.equal([])
    )
    await fs.rm(ctx.root, { recursive: true })
  })

  it('renders a page in the sandbox', async function (ctx) {
    ctx.run.callsFake(async (name, command, dir) => {
      await fs.writeFile(Path.join(dir, 'page.jpg'), 'jpeg')
      return { exitCode: 0 }
    })
    expect((await ctx.page()).toString()).to.equal('jpeg')
    const [name, command, , image] = ctx.run.firstCall.args
    expect(name).to.equal(`${PROJECT}-${USER}`)
    expect(command.join(' ')).to.contain('-f 3 -l 3')
    expect(image).to.equal('pdftocairo')
  })

  it('refuses a page that does not exist', async function (ctx) {
    ctx.run.resolves({ exitCode: 99 })
    expect(await ctx.page()).to.equal(422)
    ctx.run.rejects(Object.assign(new Error('exited'), { code: 1 }))
    expect(await ctx.page()).to.equal(422)
  })

  it('does not follow a link out of the sandbox', async function (ctx) {
    ctx.run.callsFake(async (name, command, dir) => {
      await fs.symlink('/etc/hostname', Path.join(dir, 'page.jpg'))
      return { exitCode: 0 }
    })
    expect(await ctx.page()).to.equal(422)
  })

  it('needs a build and the setting', async function (ctx) {
    expect(await ctx.page({ build_id: '1234-ffff' })).to.equal(404)
    await expect(ctx.page({ build_id: '../x' })).to.be.rejected
    await expect(ctx.page({ page: '-1' })).to.be.rejected
    ctx.Settings.enablePdfConversions = false
    expect(await ctx.page()).to.equal(404)
    expect(ctx.run.called).to.equal(false)
  })

  it('finds files of TeX Live', async function (ctx) {
    ctx.run.resolves({ stdout: '/usr/share/x/plain.bst\n' })
    const body = { names: ['plain.bst', 'other.bst'], image: 'tex' }
    expect(await ctx.call('findTexFiles', {}, body)).to.deep.equal({
      found: ['plain.bst'],
    })
    expect(ctx.run.firstCall.args[1].slice(-2)).to.deep.equal(body.names)
  })

  it('refuses other names and images', async function (ctx) {
    for (const name of ['-help', '../x.bst', '$(id)', 'a b', '']) {
      const call = ctx.call('findTexFiles', {}, { names: [name] })
      await expect(call).to.be.rejected
    }
    const call = ctx.call('findTexFiles', {}, { names: ['a'], image: 'evil' })
    await expect(call).to.be.rejected
    expect(ctx.run.called).to.equal(false)
  })
})
