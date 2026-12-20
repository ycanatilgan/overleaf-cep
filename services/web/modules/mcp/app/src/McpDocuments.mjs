import { RequestFailedError } from '@overleaf/fetch-utils'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import PrivilegeLevels from '../../../../app/src/Features/Authorization/PrivilegeLevels.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import { McpToolError } from './McpErrors.mjs'

// Recorded in the history ("via MCP"), next to the user's name.
export const SOURCE = 'mcp'
const MAX_ATTEMPTS = 5

export function withoutSlash(path) {
  return path.replace(/^\.?\/+/, '')
}

/** The file or folder at a path, or null. */
export async function lookUp(projectId, path) {
  const wanted = withoutSlash(path).replace(/\/+$/, '')
  const { docs, files, folders } =
    await ProjectEntityHandler.promises.getAllEntities(projectId)
  const at = list => list.find(entry => withoutSlash(entry.path) === wanted)
  const doc = at(docs)
  if (doc) return { type: 'doc', path: wanted, entity: doc.doc }
  const file = at(files)
  if (file) return { type: 'file', path: wanted, entity: file.file }
  const folder = at(folders)
  if (folder) return { type: 'folder', path: wanted, entity: folder.folder }
  return null
}

export async function findEntity(projectId, path) {
  const found = await lookUp(projectId, path)
  if (!found || found.type === 'folder') {
    throw new McpToolError(
      `There is no file "${withoutSlash(path)}" in this project. Use get_project to see its files.`
    )
  }
  return found
}

export async function findDoc(projectId, path) {
  const found = await findEntity(projectId, path)
  if (found.type !== 'doc') {
    throw new McpToolError(`"${found.path}" is not an editable text file.`)
  }
  return found
}

// Flush, then read from the database: unlike asking document-updater for the
// doc, this does not leave it loaded in Redis when nobody has it open.
export async function readDoc(projectId, docId) {
  await DocumentUpdaterHandler.promises.flushDocToMongo(projectId, docId)
  const { lines, version } = await ProjectEntityHandler.promises.getDoc(
    projectId,
    docId
  )
  return { text: lines.join('\n'), version }
}

/**
 * Whether an edit is recorded as a suggestion: always for reviewers, otherwise
 * as asked, and by default the way the project is set up for this user.
 */
async function shouldSuggest(level, userId, projectId, asked) {
  if (level === PrivilegeLevels.REVIEW) return true
  if (asked != null) return asked
  const { track_changes: state } = await ProjectGetter.promises.getProject(
    projectId,
    { track_changes: 1 }
  )
  return state === true || state?.[userId] === true
}

/**
 * Change a document with `change(text, version)`. When somebody else edits it at the
 * same moment, start again from their text instead of overwriting it.
 */
export async function changeDoc({
  projectId,
  docId,
  userId,
  level,
  suggest: asked,
  change,
}) {
  const suggest = await shouldSuggest(level, userId, projectId, asked)
  for (let attempt = 1; ; attempt++) {
    const { text: before, version } = await readDoc(projectId, docId)
    const after = change(before, version)
    if (after === before) return { before, after, suggest, changed: false }
    try {
      await DocumentUpdaterHandler.promises.setDocument(
        projectId,
        docId,
        userId,
        after.split('\n'),
        SOURCE,
        suggest,
        version
      )
      return { before, after, suggest, changed: true }
    } catch (err) {
      const status =
        err instanceof RequestFailedError ? err.response.status : null
      if (status === 406 || status === 413) {
        throw new McpToolError('The file would become too large.')
      }
      if (status !== 422) throw err
      if (attempt === MAX_ATTEMPTS) {
        throw new McpToolError(
          'Somebody is editing this file right now, so the change could not be applied. Nothing was changed. Try again in a moment.'
        )
      }
    }
  }
}
