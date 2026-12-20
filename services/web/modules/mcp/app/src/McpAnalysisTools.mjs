import Path from 'node:path'
import { text as readText } from 'node:stream/consumers'
import { RequestFailedError } from '@overleaf/fetch-utils'
import CompileManager from '../../../../app/src/Features/Compile/CompileManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import Settings from '@overleaf/settings'
import { z } from '../../../../app/src/infrastructure/Validation.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import { checkBibliography, findBibliographyFiles } from './McpBibliography.mjs'
import { findTexFiles } from './McpCompiler.mjs'
import { findDoc, withoutSlash } from './McpDocuments.mjs'
import { McpToolError } from './McpErrors.mjs'
import { getProjectLevel } from './McpProjectAccess.mjs'
import { path, projectId, READ, text } from './McpToolKit.mjs'

const MAX_LISTED = 100
const MAX_PLACES = 3
const MAX_FILES = 50 // that the compile service looks up at once

function formatKeys(title, entries) {
  if (entries.length === 0) return []
  return [
    '',
    `${title} (${entries.length}):`,
    ...entries.slice(0, MAX_LISTED).map(({ key, places }) => {
      const more = places.length - MAX_PLACES
      return `- ${key}  ${places.slice(0, MAX_PLACES).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
    }),
    ...(entries.length > MAX_LISTED ? ['…'] : []),
  ]
}

/**
 * The style and .bib files that neither the project nor TeX Live has. TeX looks
 * for them next to the main document.
 */
async function findMissingFiles(grant, id, sources, docs, files) {
  const allPaths = [...Object.keys(docs), ...Object.keys(files)].map(
    withoutSlash
  )
  const places = new Map()
  for (const { path: source, text: content } of sources) {
    if (!/\.(tex|ltx)$/i.test(source)) continue
    for (const { name, line } of findBibliographyFiles(content)) {
      const key = Path.posix.normalize(name)
      if (!places.has(key)) places.set(key, [])
      places.get(key).push(`${source}:${line}`)
    }
  }
  const { rootDoc_id: rootId, imageName } =
    await ProjectGetter.promises.getProject(id, { rootDoc_id: 1, imageName: 1 })
  const rootPath = Object.keys(docs).find(
    p => docs[p]._id.toString() === rootId?.toString()
  )
  const rootFolder = Path.posix.dirname(withoutSlash(rootPath ?? ''))
  const missing = [...places.keys()]
    .filter(name => !allPaths.includes(Path.posix.join(rootFolder, name)))
    .slice(0, MAX_FILES)
  // TeX Live has no folders that a document could name.
  const names = missing.filter(name => /^\w[\w.+-]{0,200}$/.test(name))
  const onServer = names.length
    ? await findTexFiles(id, grant.userId, names, imageName ?? undefined)
    : new Set()
  return missing
    .filter(name => !onServer.has(name))
    .map(name => {
      const elsewhere = allPaths.find(
        p => Path.posix.basename(p) === Path.posix.basename(name)
      )
      return {
        key: elsewhere ? `${name} (but there is ${elsewhere})` : name,
        places: places.get(name),
      }
    })
}

async function checkCitations(grant, { project_id: id }) {
  await getProjectLevel(grant, id)
  await DocumentUpdaterHandler.promises.flushProjectToMongo(id)
  const docs = await ProjectEntityHandler.promises.getAllDocs(id)
  const sources = Object.entries(docs)
    .filter(([p]) => /\.(tex|ltx|bib|bbl)$/i.test(p))
    .map(([p, doc]) => ({ path: withoutSlash(p), text: doc.lines.join('\n') }))
  // Linked bibliographies (e.g. from Zotero) are files, not documents.
  const files = await ProjectEntityHandler.promises.getAllFiles(id)
  for (const [p, file] of Object.entries(files)) {
    if (!/\.bib$/i.test(p)) continue
    const { stream } = await HistoryManager.promises.requestBlobWithProjectId(
      id,
      file.hash
    )
    sources.push({ path: withoutSlash(p), text: await readText(stream) })
  }

  const result = checkBibliography(sources)
  const missingFiles = await findMissingFiles(grant, id, sources, docs, files)
  const lines = [
    `${result.cited} keys cited, ${result.defined} entries defined.`,
    ...formatKeys(
      'Files that neither the project nor the TeX installation has',
      missingFiles
    ),
    ...formatKeys('Cited but not defined', result.missing),
    ...formatKeys('Defined more than once', result.duplicates),
    ...formatKeys('Defined but never cited', result.unused),
  ]
  if (result.citesAll) {
    lines.push('', 'All entries are cited with \\nocite{*}.')
  }
  if (
    !missingFiles.length &&
    !result.missing.length &&
    !result.duplicates.length &&
    !result.unused.length
  ) {
    lines.push('No problems found.')
  }
  return text(lines.join('\n'))
}

async function countWords(grant, args) {
  await getProjectLevel(grant, args.project_id)
  const main = args.main_file
    ? await findDoc(args.project_id, args.main_file)
    : null
  let texcount
  try {
    ;({ texcount } = await CompileManager.promises.wordCount(
      args.project_id,
      Settings.disablePerUserCompiles ? undefined : grant.userId,
      false,
      undefined,
      main?.path
    ))
  } catch (err) {
    if (!(err instanceof RequestFailedError)) throw err
    throw new McpToolError(
      'The words could not be counted. Run compile first, then try again.'
    )
  }
  if (!texcount) throw new Error('no texcount result')
  return text(
    [
      `Words in text: ${texcount.textWords}`,
      `Words in headers: ${texcount.headWords}`,
      `Words outside text (captions etc.): ${texcount.outside}`,
      `Headers: ${texcount.headers}`,
      `Figures, tables etc.: ${texcount.elements}`,
      `Inline math: ${texcount.mathInline}`,
      `Displayed math: ${texcount.mathDisplay}`,
      ...(texcount.messages ? ['', texcount.messages.trim()] : []),
    ].join('\n')
  )
}

export const ANALYSIS_TOOLS = [
  {
    name: 'check_bibliography',
    title: 'Check bibliography',
    description:
      'Compare the citations in the .tex files with the .bib files (and \\bibitem): keys that are cited but not defined, defined twice, or never cited. Also finds bibliography styles and .bib files that do not exist. Faster than compiling. Files that are not part of the main document are included.',
    schema: z.strictObject({ project_id: projectId }),
    annotations: READ,
    run: checkCitations,
  },
  {
    name: 'count_words',
    title: 'Count words',
    description:
      'Count the words of the main document and the files it includes, as the editor does.',
    schema: z.strictObject({
      project_id: projectId,
      main_file: path
        .optional()
        .describe('Count from this file instead of the main document'),
    }),
    annotations: READ,
    run: countWords,
  },
]
