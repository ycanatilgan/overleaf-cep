import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'
import fs from 'node:fs'
import os from 'node:os'
import Path from 'node:path'
import Errors from '../../../../app/src/Features/Errors/Errors.js'

const MODULE_PATH =
  '../../../../app/src/Features/Project/ProjectSizeLimitHandler.mjs'

vi.mock('../../../../app/src/Features/Errors/Errors.js', () =>
  vi.importActual('../../../../app/src/Features/Errors/Errors.js')
)

const MB = 1024 * 1024

describe('ProjectSizeLimitHandler', function () {
  beforeEach(async function (ctx) {
    ctx.projectId = '4eecb1c1bffa66588e0000a1'
    ctx.historyId = 1234
    ctx.settings = { maxProjectSize: 10 * MB }
    ctx.project = {
      _id: ctx.projectId,
      overleaf: { history: { id: ctx.historyId } },
      rootFolder: [{}],
    }
    ctx.files = [
      { path: '/a.png', file: { hash: 'aaaa' } },
      { path: '/b.png', file: { hash: 'bbbb' } },
      // the same content twice is stored once
      { path: '/fig/a.png', file: { hash: 'aaaa' } },
    ]
    ctx.ProjectGetter = {
      promises: { getProject: sinon.stub().resolves(ctx.project) },
    }
    ctx.ProjectEntityHandler = {
      getAllEntitiesFromProject: sinon.stub().returns({ files: ctx.files }),
    }
    ctx.HistoryManager = {
      promises: {
        getBlobStats: sinon.stub().resolves({ totalBytes: 6 * MB }),
      },
    }

    vi.doMock('@overleaf/settings', () => ({ default: ctx.settings }))
    vi.doMock('../../../../app/src/Features/Project/ProjectGetter', () => ({
      default: ctx.ProjectGetter,
    }))
    vi.doMock(
      '../../../../app/src/Features/Project/ProjectEntityHandler',
      () => ({ default: ctx.ProjectEntityHandler })
    )
    vi.doMock('../../../../app/src/Features/History/HistoryManager', () => ({
      default: ctx.HistoryManager,
    }))

    ctx.handler = (await import(MODULE_PATH)).default
  })

  describe('getProjectFilesSize', function () {
    it('asks the history service for the size of the distinct blobs', async function (ctx) {
      const size = await ctx.handler.promises.getProjectFilesSize(ctx.projectId)
      expect(size).to.equal(6 * MB)
      expect(ctx.HistoryManager.promises.getBlobStats).to.have.been.calledWith(
        ctx.historyId,
        ['aaaa', 'bbbb']
      )
    })

    it('does not call the history service for a project without files', async function (ctx) {
      ctx.ProjectEntityHandler.getAllEntitiesFromProject.returns({ files: [] })
      const size = await ctx.handler.promises.getProjectFilesSize(ctx.projectId)
      expect(size).to.equal(0)
      expect(ctx.HistoryManager.promises.getBlobStats).not.to.have.been.called
    })

    it('throws NotFoundError for a missing project', async function (ctx) {
      ctx.ProjectGetter.promises.getProject.resolves(null)
      await expect(
        ctx.handler.promises.getProjectFilesSize(ctx.projectId)
      ).to.be.rejectedWith(Errors.NotFoundError)
    })
  })

  describe('checkFileUpload', function () {
    it('allows a file that fits', async function (ctx) {
      await ctx.handler.promises.checkFileUpload(ctx.projectId, 4 * MB)
    })

    it('rejects a file that would exceed the limit', async function (ctx) {
      await expect(
        ctx.handler.promises.checkFileUpload(ctx.projectId, 4 * MB + 1)
      ).to.be.rejectedWith(Errors.ProjectSizeLimitError)
    })

    it('has a callback version', async function (ctx) {
      const err = await new Promise(resolve =>
        ctx.handler.checkFileUpload(ctx.projectId, 5 * MB, resolve)
      )
      expect(err).to.be.instanceOf(Errors.ProjectSizeLimitError)
    })

    it('does nothing when no limit is set', async function (ctx) {
      ctx.settings.maxProjectSize = 0
      await ctx.handler.promises.checkFileUpload(ctx.projectId, 100 * MB)
      expect(ctx.ProjectGetter.promises.getProject).not.to.have.been.called
    })
  })

  describe('checkImportDirectory', function () {
    beforeEach(function (ctx) {
      ctx.dir = fs.mkdtempSync(Path.join(os.tmpdir(), 'project-size-'))
      fs.mkdirSync(Path.join(ctx.dir, 'figures'))
      fs.writeFileSync(Path.join(ctx.dir, 'main.tex'), Buffer.alloc(1 * MB))
      fs.writeFileSync(
        Path.join(ctx.dir, 'figures', 'big.png'),
        Buffer.alloc(8 * MB)
      )
    })

    afterEach(function (ctx) {
      fs.rmSync(ctx.dir, { recursive: true, force: true })
    })

    it('allows contents within the limit', async function (ctx) {
      await ctx.handler.promises.checkImportDirectory(ctx.dir)
    })

    it('rejects contents over the limit, counting subdirectories', async function (ctx) {
      fs.writeFileSync(
        Path.join(ctx.dir, 'figures', 'more.png'),
        Buffer.alloc(2 * MB)
      )
      await expect(
        ctx.handler.promises.checkImportDirectory(ctx.dir)
      ).to.be.rejectedWith(Errors.ProjectSizeLimitError)
    })

    it('does nothing when no limit is set', async function (ctx) {
      ctx.settings.maxProjectSize = 0
      await ctx.handler.promises.checkImportDirectory('/does/not/exist')
    })
  })
})
