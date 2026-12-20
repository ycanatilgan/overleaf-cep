import { fetchJson, RequestFailedError } from '@overleaf/fetch-utils'
import Settings from '@overleaf/settings'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import { z } from '../../../../app/src/infrastructure/Validation.mjs'
import { withoutSlash } from './McpDocuments.mjs'
import { McpToolError } from './McpErrors.mjs'
import { getMemberLevel } from './McpProjectAccess.mjs'
import { formatDiff } from './McpText.mjs'
import { path, projectId, READ, text } from './McpToolKit.mjs'

const TIMEOUT_MS = 60 * 1000
const ORIGINS = {
  mcp: 'via MCP',
  upload: 'upload',
  'git-bridge': 'via Git',
  'file-restore': 'file restored',
  'project-restore': 'project restored',
}

async function request(id, resource, query) {
  const url = new URL(
    `${Settings.apis.project_history.url}/project/${id}/${resource}`
  )
  for (const [name, value] of Object.entries(query)) {
    if (value != null) url.searchParams.set(name, value)
  }
  return await fetchJson(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
}

async function getUpdates(id, query) {
  // Include what was typed a moment ago.
  await DocumentUpdaterHandler.promises.flushProjectToMongo(id)
  await HistoryManager.promises.flushProject(id)
  return await request(id, 'updates', query)
}

function describeUser(user) {
  if (!user) return 'unknown'
  return (
    `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim() ||
    user.email ||
    'unknown'
  )
}

function describeUpdate({ fromV, toV, meta, pathnames, project_ops: ops }) {
  const users = [...new Set((meta.users ?? []).map(describeUser))]
  const origin = meta.origin && (ORIGINS[meta.origin.kind] ?? meta.origin.kind)
  const actions = []
  if (pathnames?.length) actions.push(`edited ${pathnames.join(', ')}`)
  for (const op of ops ?? []) {
    if (op.add) actions.push(`added ${op.add.pathname}`)
    if (op.remove) actions.push(`removed ${op.remove.pathname}`)
    if (op.rename) {
      actions.push(`moved ${op.rename.pathname} to ${op.rename.newPathname}`)
    }
  }
  const time = new Date(meta.end_ts)
    .toISOString()
    .slice(0, 16)
    .replace('T', ' ')
  return `${fromV}..${toV}  ${time} UTC  ${users.join(', ') || 'unknown'}${origin ? ` (${origin})` : ''}: ${actions.join('; ') || 'other change'}`
}

async function listChanges(grant, args) {
  await getMemberLevel(grant, args.project_id)
  const data = await getUpdates(args.project_id, {
    min_count: args.limit,
    before: args.before,
  })
  await HistoryManager.promises.injectUserDetails(data)
  const { updates, nextBeforeTimestamp } = data
  if (updates.length === 0) return text('No changes.')
  return text(
    [
      'Revisions (from..to), newest first:',
      ...updates.map(describeUpdate),
      ...(nextBeforeTimestamp
        ? ['', `Older changes: before=${nextBeforeTimestamp}`]
        : []),
    ].join('\n')
  )
}

async function showChange(grant, args) {
  await getMemberLevel(grant, args.project_id)
  const { updates } = await getUpdates(args.project_id, { min_count: 1 })
  const latest = updates[0]?.toV ?? 0
  const to = args.to_revision ?? latest
  if (to > latest || args.from_revision > to) {
    throw new McpToolError(
      `Revisions must be in order and at most ${latest}. Use list_changes.`
    )
  }
  const name = withoutSlash(args.path)
  if (args.from_revision === to) return text(`No change in ${name}.`)
  let diff
  try {
    ;({ diff } = await request(args.project_id, 'diff', {
      pathname: name,
      from: args.from_revision,
      to,
    }))
  } catch (err) {
    if (err instanceof RequestFailedError && err.response.status < 500) {
      throw new McpToolError(
        `"${name}" did not exist between these revisions. Use its name at that time, see list_changes.`
      )
    }
    throw err
  }
  if (!Array.isArray(diff)) {
    throw new McpToolError(`"${name}" is not a text file.`)
  }
  const changes = formatDiff(diff)
  if (!changes) return text(`No change in ${name}.`)
  return text(
    `${name}, revision ${args.from_revision} to ${to}. [-removed-] {+added+}, line numbers of the new text.\n\n${changes}`
  )
}

const revision = z.number().int().min(0)

export const HISTORY_TOOLS = [
  {
    name: 'list_changes',
    title: 'List changes',
    description:
      'Recent history of a project: who changed which files when, and whether it was done through an agent (via MCP). Use show_change to see the text of a change.',
    schema: z.strictObject({
      project_id: projectId,
      limit: z.number().int().min(1).max(100).default(20),
      before: z
        .number()
        .int()
        .optional()
        .describe('For older changes, as given at the end of a previous list'),
    }),
    annotations: READ,
    run: listChanges,
  },
  {
    name: 'show_change',
    title: 'Show change',
    description:
      'Show what changed in a text file between two revisions from list_changes, e.g. what others did since you last looked.',
    schema: z.strictObject({
      project_id: projectId,
      path,
      from_revision: revision,
      to_revision: revision.optional().describe('Omit for the current state'),
    }),
    annotations: READ,
    run: showChange,
  },
]
