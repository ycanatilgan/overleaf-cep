// Small questions about a project that need a sandbox to answer: what a page of
// its PDF looks like, and which files its TeX installation has.
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import Path from 'node:path'
import { expressify } from '@overleaf/promise-utils'
import Settings from '@overleaf/settings'
import { parseReq, z, zz } from '@overleaf/validation-tools'
import CommandRunner from './CommandRunner.js'
import Errors from './Errors.js'
import OutputCacheManager from './OutputCacheManager.js'

const TIMEOUT_MS = 30 * 1000
const PAGE_LONG_SIDE = 1500 // pixels
const PAGE_QUALITY = 85

const projectParams = {
  project_id: zz.objectId(),
  user_id: zz.objectId().optional(),
}

const getCompileName = ({ project_id: projectId, user_id: userId }) =>
  userId ? `${projectId}-${userId}` : projectId

const pdfPageSchema = z.object({
  params: z.object({
    ...projectParams,
    build_id: zz.buildId(),
    page: z.coerce.number().int().min(1).max(99999),
  }),
})

/** A page of the PDF of a build, as a JPEG. */
async function getPdfPage(req, res) {
  if (!Settings.enablePdfConversions) return res.sendStatus(404)
  const { params } = parseReq(req, pdfPageSchema)
  const name = getCompileName(params)
  const pdf = Path.join(
    Settings.path.outputDir,
    name,
    OutputCacheManager.CACHE_SUBDIR,
    params.build_id,
    'output.pdf'
  )
  const dir = Path.join(Settings.path.compilesDir, crypto.randomUUID())
  await fs.mkdir(dir)
  try {
    try {
      await fs.copyFile(pdf, Path.join(dir, 'input.pdf'))
    } catch (err) {
      if (err.code === 'ENOENT') return res.sendStatus(404)
      throw err
    }
    let exitCode
    try {
      ;({ exitCode } = await CommandRunner.promises.run(
        name,
        [
          'pdftocairo',
          '-jpeg',
          '-jpegopt',
          `quality=${PAGE_QUALITY}`,
          '-singlefile',
          '-f',
          params.page,
          '-l',
          params.page,
          '-scale-to',
          PAGE_LONG_SIDE,
          'input.pdf',
          'page',
        ],
        dir,
        Settings.pdftocairoImage,
        TIMEOUT_MS,
        {},
        'conversions',
        null
      ))
    } catch (err) {
      if (err.code !== 1) throw err
      exitCode = 1
    }
    if (exitCode !== 0) return res.sendStatus(422) // e.g. no such page
    const image = Path.join(dir, 'page.jpg')
    // The sandbox could have left a link to another file.
    if (!(await fs.lstat(image)).isFile()) return res.sendStatus(422)
    res.type('image/jpeg').send(await fs.readFile(image))
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

const texFilesSchema = z.object({
  params: z.object(projectParams),
  body: z.object({
    names: z
      .array(z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,200}$/))
      .min(1)
      .max(50),
    image: z.string().optional(),
  }),
})

/** Which of these files come with TeX Live, whatever the project contains. */
async function findTexFiles(req, res) {
  const { params, body } = parseReq(req, texFilesSchema)
  const { allowedImages } = Settings.clsi?.docker ?? {}
  if (body.image && allowedImages && !allowedImages.includes(body.image)) {
    throw new Errors.InvalidParameter('invalid image')
  }
  const dir = Path.join(Settings.path.compilesDir, crypto.randomUUID())
  await fs.mkdir(dir)
  try {
    const { stdout } = await CommandRunner.promises.run(
      getCompileName(params),
      // kpsewhich fails when any file is missing, but still prints the others.
      ['sh', '-c', 'kpsewhich "$@" || true', 'sh', ...body.names],
      dir,
      body.image,
      TIMEOUT_MS,
      {},
      'conversions',
      null
    )
    const found = new Set(
      stdout.split('\n').map(line => Path.basename(line.trim()))
    )
    res.json({ found: body.names.filter(name => found.has(name)) })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

export default {
  getPdfPage: expressify(getPdfPage),
  findTexFiles: expressify(findTexFiles),
}
