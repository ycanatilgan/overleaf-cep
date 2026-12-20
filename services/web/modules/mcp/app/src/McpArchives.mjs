// Several files at once: unpack a zip into a project, pack files into one.
import { once } from 'node:events'
import fs from 'node:fs/promises'
import Path from 'node:path'
import archiver from 'archiver'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import ArchiveManager from '../../../../app/src/Features/Uploads/ArchiveManager.mjs'
import FileTypeManager from '../../../../app/src/Features/Uploads/FileTypeManager.mjs'
import { withoutSlash } from './McpDocuments.mjs'
import { McpToolError, toToolError } from './McpErrors.mjs'
import { checkPath, importFile, temporaryPath } from './McpFileTools.mjs'

// Files are added one by one while the agent waits for the answer.
export const MAX_ZIP_FILES = 200
const MAX_LISTED = 10

async function listFiles(dir) {
  const entries = await fs.readdir(dir, {
    recursive: true,
    withFileTypes: true,
  })
  return entries
    .filter(entry => entry.isFile())
    .map(entry =>
      Path.relative(dir, Path.join(entry.parentPath, entry.name))
        .split(Path.sep)
        .join('/')
    )
    .filter(path => !FileTypeManager.shouldIgnore(path))
    .sort()
}

function listSome(paths) {
  const more = paths.length - MAX_LISTED
  return paths.slice(0, MAX_LISTED).join(', ') + (more > 0 ? ', …' : '')
}

/** Refuse before anything is changed if the files do not fit in. */
async function checkConflicts(projectId, paths, replace) {
  const { docs, files, folders } =
    await ProjectEntityHandler.promises.getAllEntities(projectId)
  const toSet = list => new Set(list.map(entry => withoutSlash(entry.path)))
  const existing = toSet([...docs, ...files])
  const existingFolders = toSet(folders)
  const blocked = paths.filter(path => {
    if (existingFolders.has(path)) return true
    const parts = path.split('/')
    return parts.some(
      (_, i) => i > 0 && existing.has(parts.slice(0, i).join('/'))
    )
  })
  if (blocked.length > 0) {
    throw new McpToolError(
      `A file and a folder would have the same name: ${listSome(blocked)}. Nothing was changed.`
    )
  }
  const taken = replace ? [] : paths.filter(path => existing.has(path))
  if (taken.length > 0) {
    throw new McpToolError(
      `${taken.length} of the files already exist: ${listSome(taken)}. Nothing was changed. Use replace=true to replace them.`
    )
  }
}

/**
 * Add the files of a zip to a folder of a project, "" for the project itself.
 * Returns the paths of the files.
 */
export async function importZip({
  projectId,
  folder,
  fsPath,
  userId,
  replace,
}) {
  const dir = temporaryPath()
  try {
    await fs.mkdir(dir, { mode: 0o700 })
    await ArchiveManager.promises.extractZipArchive(fsPath, dir)
    const names = await listFiles(dir)
    if (names.length === 0) throw new McpToolError('The zip has no files.')
    if (names.length > MAX_ZIP_FILES) {
      throw new McpToolError(
        `The zip has ${names.length} files; at most ${MAX_ZIP_FILES} are allowed. Nothing was changed. Split it.`
      )
    }
    const targets = names.map(name =>
      checkPath(folder ? `${folder}/${name}` : name)
    )
    await checkConflicts(projectId, targets, replace)
    for (const [i, path] of targets.entries()) {
      try {
        await importFile({
          projectId,
          path,
          fsPath: Path.join(dir, names[i]),
          userId,
          replace,
        })
      } catch (error) {
        const err = toToolError(error)
        if (!(err instanceof McpToolError)) throw err
        throw new McpToolError(
          `Stopped at ${path}: ${err.message} The ${i} files before it were uploaded.`
        )
      }
    }
    return targets
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** A zip with the current files of a folder, "" for the whole project. */
export async function openZip(projectId, folder) {
  await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
  const { docs, files } =
    await ProjectEntityHandler.promises.getAllEntities(projectId)
  const contents = await ProjectEntityHandler.promises.getAllDocs(projectId)
  const prefix = folder ? `${folder}/` : ''
  const isInside = ({ path }) => withoutSlash(path).startsWith(prefix)
  const nameOf = path => withoutSlash(path).slice(prefix.length)

  const archive = archiver('zip')
  const closed = new AbortController()
  archive.on('close', () => closed.abort())
  const fill = async () => {
    for (const { path } of docs.filter(isInside)) {
      const lines = contents[path]?.lines
      if (lines) archive.append(lines.join('\n'), { name: nameOf(path) })
    }
    for (const { path, file } of files.filter(isInside)) {
      const { stream } = await HistoryManager.promises.requestBlobWithProjectId(
        projectId,
        file.hash
      )
      stream.on('error', err => archive.destroy(err))
      const added = once(archive, 'entry', { signal: closed.signal })
      archive.append(stream, { name: nameOf(path) })
      await added
    }
    await archive.finalize()
  }
  fill().catch(err => archive.destroy(err))
  return archive
}
