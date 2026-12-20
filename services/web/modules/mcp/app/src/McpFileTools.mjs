import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import Path from 'node:path'
import Settings from '@overleaf/settings'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import SafePath from '../../../../app/src/Features/Project/SafePath.mjs'
import FileSystemImportManager from '../../../../app/src/Features/Uploads/FileSystemImportManager.mjs'
import { z } from '../../../../app/src/infrastructure/Validation.mjs'
import { lookUp, SOURCE, withoutSlash } from './McpDocuments.mjs'
import { McpToolError } from './McpErrors.mjs'
import { createLink, LINK_MINUTES } from './McpLinks.mjs'
import { getProjectLevel, requireEditor } from './McpProjectAccess.mjs'
import { isLimited } from './McpRateLimits.mjs'
import { normalizeNewlines } from './McpText.mjs'
import { ADD, path, projectId, READ, text, WRITE } from './McpToolKit.mjs'

const { basename, dirname, join } = Path.posix
const MAX_INLINE_BYTES = 1024 * 1024

export function checkPath(wanted) {
  const clean = withoutSlash(wanted)
  if (!clean || !clean.split('/').every(SafePath.isCleanFilename)) {
    throw new McpToolError(`"${wanted}" is not a valid path.`)
  }
  return clean
}

async function checkFree(id, wanted) {
  const existing = await lookUp(id, wanted)
  if (existing) {
    throw new McpToolError(
      `"${existing.path}" already exists. Nothing was changed.`
    )
  }
}

/** The id of the folder for a file, created if necessary. */
async function ensureFolder(id, filePath, userId) {
  const { lastFolder } = await EditorController.promises.mkdirp(
    id,
    dirname(`/${filePath}`),
    userId
  )
  return lastFolder._id
}

/** Put a file from disk at a path. The site decides whether it is text. */
export async function importFile({
  projectId: id,
  path: wanted,
  fsPath,
  userId,
  replace,
}) {
  const filePath = checkPath(wanted)
  const existing = await lookUp(id, filePath)
  if (existing?.type === 'folder') {
    throw new McpToolError(`"${filePath}" is a folder.`)
  }
  if (existing && !replace) {
    throw new McpToolError(`"${filePath}" already exists.`)
  }
  const name = basename(filePath)
  const content = await FileSystemImportManager.promises.importFile(
    fsPath,
    `/${name}`
  )
  const folderId = await ensureFolder(id, filePath, userId)
  if (content.type === 'doc') {
    await EditorController.promises.upsertDoc(
      id,
      folderId,
      name,
      content.lines,
      SOURCE,
      userId
    )
  } else {
    await EditorController.promises.upsertFile(
      id,
      folderId,
      name,
      content.fsPath,
      null,
      SOURCE,
      userId
    )
  }
  return filePath
}

export function temporaryPath() {
  return Path.join(Settings.path.uploadFolder, `mcp-${crypto.randomUUID()}`)
}

async function createBinaryFile(grant, args, filePath) {
  const data = Buffer.from(args.content, 'base64')
  // Buffer.from skips what it cannot decode, which would store garbage.
  const withoutPadding = value => value.replace(/[\s=]/g, '')
  if (
    withoutPadding(data.toString('base64')) !== withoutPadding(args.content)
  ) {
    throw new McpToolError('The content is not valid base64.')
  }
  if (data.length > MAX_INLINE_BYTES) {
    throw new McpToolError(
      'Too large to be sent this way. Use get_upload_link.'
    )
  }
  if (await isLimited('UPLOAD', grant.userId, args.project_id)) {
    throw new McpToolError('Too many uploads. Wait a minute.')
  }
  const fsPath = temporaryPath()
  try {
    await fs.writeFile(fsPath, data, { mode: 0o600 })
    await importFile({
      projectId: args.project_id,
      path: filePath,
      fsPath,
      userId: grant.userId,
      replace: false,
    })
  } finally {
    await fs.rm(fsPath, { force: true })
  }
  return text(`Created ${filePath} (${data.length} bytes).`)
}

async function createFile(grant, args) {
  await requireEditor(grant, args.project_id)
  const filePath = checkPath(args.path)
  await checkFree(args.project_id, filePath)
  if (args.encoding === 'base64') {
    return await createBinaryFile(grant, args, filePath)
  }

  const content = normalizeNewlines(args.content)
  if (content.length > Settings.max_doc_length) {
    throw new McpToolError('The file is too large.')
  }
  await EditorController.promises.addDoc(
    args.project_id,
    await ensureFolder(args.project_id, filePath, grant.userId),
    basename(filePath),
    content.split('\n'),
    SOURCE,
    grant.userId
  )
  return text(`Created ${filePath}.`)
}

async function createFolder(grant, args) {
  await requireEditor(grant, args.project_id)
  const folderPath = checkPath(args.path.replace(/\/+$/, ''))
  await checkFree(args.project_id, folderPath)
  await EditorController.promises.mkdirp(
    args.project_id,
    `/${folderPath}`,
    grant.userId
  )
  return text(`Created the folder ${folderPath}.`)
}

/** The folder to unpack a zip into, "" for the project itself. */
async function checkUnzipFolder(id, wanted) {
  const folder = withoutSlash(wanted).replace(/\/+$/, '')
  if (!folder || folder === '.') return ''
  const existing = await lookUp(id, checkPath(folder))
  if (existing && existing.type !== 'folder') {
    throw new McpToolError(`"${folder}" is a file, not a folder.`)
  }
  return folder
}

async function getUploadLink(grant, args) {
  await requireEditor(grant, args.project_id)
  let filePath
  if (args.unzip) {
    filePath = await checkUnzipFolder(args.project_id, args.path)
  } else {
    filePath = checkPath(args.path)
    if (!args.replace) await checkFree(args.project_id, filePath)
  }
  const link = await createLink('upload', {
    tokenId: grant.tokenId,
    projectId: args.project_id,
    path: filePath,
    replace: args.replace,
    unzip: args.unzip,
  })
  const limit = Math.floor(Settings.maxUploadSize / 1024 / 1024)
  const [what, file] = args.unzip
    ? ['zip', 'files.zip']
    : ['raw file', 'local-file']
  return text(
    `${link}\n\nSend the ${what} with an HTTP PUT, for example:\ncurl -T ${file} '${link}'\n\nThe link works once, within ${LINK_MINUTES} minutes, for a file of up to ${limit} MB.`
  )
}

async function getFileLink(grant, args) {
  await getProjectLevel(grant, args.project_id)
  const wanted = withoutSlash(args.path ?? '').replace(/\/+$/, '')
  const found = wanted ? await findAny(args.project_id, wanted) : null
  const target = { tokenId: grant.tokenId, projectId: args.project_id }
  let what
  if (!found || found.type === 'folder') {
    what = found ? `${found.path} as a zip` : 'the whole project as a zip'
    target.kind = 'zip'
    target.folder = found?.path ?? ''
    target.filename = `${found ? basename(found.path) : 'project'}.zip`
  } else {
    what = found.path
    target.filename = basename(found.path)
    if (found.type === 'doc') {
      target.kind = 'doc'
      target.docId = found.entity._id.toString()
    } else {
      target.kind = 'file'
      target.hash = found.entity.hash
    }
  }
  const link = await createLink('download', target)
  return text(
    `${link}\n\nDownload ${what} with an HTTP GET. The link works for ${LINK_MINUTES} minutes, and anyone who has it can use it.`
  )
}

async function findAny(id, wanted) {
  const found = await lookUp(id, wanted)
  if (!found) {
    throw new McpToolError(
      `There is no file or folder "${withoutSlash(wanted)}" in this project.`
    )
  }
  if (!found.path) {
    throw new McpToolError('The project folder itself cannot be changed.')
  }
  return found
}

async function moveFile(grant, args) {
  await requireEditor(grant, args.project_id)
  const { type, entity, path: from } = await findAny(args.project_id, args.path)
  const to = checkPath(args.new_path)
  await checkFree(args.project_id, to)

  const rename = () =>
    EditorController.promises.renameEntity(
      args.project_id,
      entity._id,
      type,
      basename(to),
      grant.userId,
      SOURCE
    )
  if (dirname(from) === dirname(to)) {
    await rename()
  } else {
    if (type === 'folder' && to.startsWith(`${from}/`)) {
      throw new McpToolError('A folder cannot be moved into itself.')
    }
    const renamed = basename(from) !== basename(to)
    // Moved, then renamed: the old name must be free in the new folder too.
    if (renamed) {
      await checkFree(args.project_id, join(dirname(to), basename(from)))
    }
    await EditorController.promises.moveEntity(
      args.project_id,
      entity._id,
      await ensureFolder(args.project_id, to, grant.userId),
      type,
      grant.userId,
      SOURCE
    )
    if (renamed) await rename()
  }
  return text(
    `Moved ${from} to ${to}. References to it in the text are not updated.`
  )
}

async function deleteFile(grant, args) {
  await requireEditor(grant, args.project_id)
  const found = await findAny(args.project_id, args.path)
  if (found.type === 'folder' && !args.recursive) {
    throw new McpToolError(
      `"${found.path}" is a folder. Set recursive to delete it with everything in it.`
    )
  }
  await EditorController.promises.deleteEntity(
    args.project_id,
    found.entity._id,
    found.type,
    SOURCE,
    grant.userId
  )
  return text(
    `Deleted ${found.path}. It can be restored from the project history in the editor.`
  )
}

export const FILE_TOOLS = [
  {
    name: 'create_file',
    title: 'Create file',
    description:
      'Create a new file; missing folders are created too. Leave out content for an empty file. Fails if the path exists. Images and other binary files up to 1 MB can be sent as base64; use get_upload_link for larger ones or when the file is on disk.',
    schema: z.strictObject({
      project_id: projectId,
      path,
      content: z.string().default(''),
      encoding: z.enum(['text', 'base64']).default('text'),
    }),
    annotations: ADD,
    permission: 'write',
    run: createFile,
  },
  {
    name: 'create_folder',
    title: 'Create folder',
    description:
      'Create an empty folder, with the folders above it. Not needed before creating or uploading files.',
    schema: z.strictObject({
      project_id: projectId,
      path: path.describe('Path of the new folder, e.g. "figures/raw"'),
    }),
    annotations: ADD,
    permission: 'write',
    run: createFolder,
  },
  {
    name: 'get_upload_link',
    title: 'Get upload link',
    description:
      'Get a link to upload a file from disk (figure, data, PDF) with a plain HTTP PUT, e.g. curl. Better than create_file for anything binary. For several files, send one zip with unzip=true instead of asking for many links.',
    schema: z.strictObject({
      project_id: projectId,
      path: path.describe(
        'Path of the new file. With unzip, the folder to unpack into, "/" for the project itself'
      ),
      unzip: z
        .boolean()
        .default(false)
        .describe(
          'The upload is a zip: add the files in it, keeping its folders'
        ),
      replace: z
        .boolean()
        .default(false)
        .describe('Allow replacing existing files'),
    }),
    annotations: WRITE,
    permission: 'write',
    run: getUploadLink,
  },
  {
    name: 'get_file_link',
    title: 'Get download link',
    description:
      'Get a temporary link to download a file, a folder (as a zip) or the whole project (as a zip). To read a text, use read_file.',
    schema: z.strictObject({
      project_id: projectId,
      path: path
        .optional()
        .describe('File or folder. Omit for the whole project'),
    }),
    annotations: READ,
    run: getFileLink,
  },
  {
    name: 'move_file',
    title: 'Move or rename file',
    description:
      'Move or rename a file or folder. Missing folders are created. References such as \\input or \\includegraphics must be changed separately.',
    schema: z.strictObject({
      project_id: projectId,
      path,
      new_path: path.describe('New full path, including the name'),
    }),
    annotations: WRITE,
    permission: 'write',
    run: moveFile,
  },
  {
    name: 'delete_file',
    title: 'Delete file',
    description:
      'Delete a file or folder from a project, for all its members. Only when the user asked for it.',
    schema: z.strictObject({
      project_id: projectId,
      path,
      recursive: z
        .boolean()
        .default(false)
        .describe('Required to delete a folder and its contents'),
    }),
    annotations: WRITE,
    permission: 'write',
    run: deleteFile,
  },
]
