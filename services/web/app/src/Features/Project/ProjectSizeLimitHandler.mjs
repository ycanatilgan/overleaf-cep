import fs from 'node:fs'
import Path from 'node:path'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import OError from '@overleaf/o-error'
import { callbackify } from '@overleaf/promise-utils'
import Errors from '../Errors/Errors.js'
import HistoryManager from '../History/HistoryManager.mjs'
import ProjectGetter from './ProjectGetter.mjs'
import ProjectEntityHandler from './ProjectEntityHandler.mjs'

// Optional limit on the total size of the files in a project, set with
// MAX_PROJECT_SIZE (in MB). Without it there is no limit, as before.
//
// The limit applies to binary files (uploads, linked files, imported zip
// contents). Text documents are not counted: each one is already limited in
// size, and they are edited rather than uploaded.

function getLimit() {
  return Settings.maxProjectSize || 0
}

function isEnabled() {
  return getLimit() > 0
}

/**
 * Total size in bytes of the distinct file blobs in the current project tree.
 *
 * @param {string} projectId
 * @return {Promise<number>}
 */
async function getProjectFilesSize(projectId) {
  const project = await ProjectGetter.promises.getProject(projectId, {
    rootFolder: true,
    'overleaf.history.id': true,
  })
  if (project == null) {
    throw new Errors.NotFoundError('project not found')
  }
  const { files } = ProjectEntityHandler.getAllEntitiesFromProject(project)
  const hashes = new Set()
  for (const { file } of files) {
    if (file.hash) {
      hashes.add(file.hash)
    }
  }
  if (hashes.size === 0) {
    return 0
  }
  const historyId = project.overleaf?.history?.id
  if (!historyId) {
    throw new OError('missing history id', { projectId })
  }
  const { totalBytes } = await HistoryManager.promises.getBlobStats(
    historyId,
    Array.from(hashes)
  )
  return totalBytes || 0
}

function _throwLimitError(info) {
  throw new Errors.ProjectSizeLimitError('project size limit exceeded', {
    ...info,
    limit: getLimit(),
  })
}

/**
 * Throws ProjectSizeLimitError if adding a file of `size` bytes would take the
 * project over the limit.
 *
 * @param {string} projectId
 * @param {number} size
 */
async function checkFileUpload(projectId, size) {
  if (!isEnabled()) {
    return
  }
  const currentSize = await getProjectFilesSize(projectId)
  if (currentSize + size > getLimit()) {
    logger.debug(
      { projectId, currentSize, size, limit: getLimit() },
      'file upload would exceed project size limit'
    )
    _throwLimitError({ projectId, currentSize, size })
  }
}

/**
 * Sum of the sizes of the regular files below `dir`. Symlinks are not
 * followed (the zip importer does not follow them either).
 *
 * @param {string} dir
 * @return {Promise<number>}
 */
async function _getDirectorySize(dir) {
  let total = 0
  const entries = await fs.promises.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const entryPath = Path.join(dir, entry.name)
    if (entry.isDirectory()) {
      total += await _getDirectorySize(entryPath)
    } else if (entry.isFile()) {
      const stat = await fs.promises.lstat(entryPath)
      total += stat.size
    }
  }
  return total
}

/**
 * Throws ProjectSizeLimitError if the extracted contents of an archive are
 * larger than the limit. Used before a project is created from a zip file,
 * since its files are uploaded before they are added to the project tree.
 *
 * @param {string} contentsPath
 */
async function checkImportDirectory(contentsPath) {
  if (!isEnabled()) {
    return
  }
  const size = await _getDirectorySize(contentsPath)
  if (size > getLimit()) {
    _throwLimitError({ size })
  }
}

export default {
  isEnabled,
  getLimit,
  checkFileUpload: callbackify(checkFileUpload),
  promises: {
    getProjectFilesSize,
    checkFileUpload,
    checkImportDirectory,
  },
}
