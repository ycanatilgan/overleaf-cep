import { z } from '../../../../app/src/infrastructure/Validation.mjs'
import { tokenThreadResolveAccess } from '../../../token-api/app/src/TokenApiAuthMiddleware.mjs'
import TokenApiController from '../../../token-api/app/src/TokenApiController.mjs'
import { withoutSlash } from './McpDocuments.mjs'
import { McpToolError } from './McpErrors.mjs'
import { getCommentLevel, getMemberLevel } from './McpProjectAccess.mjs'
import { normalizeNewlines } from './McpText.mjs'
import { ADD, path, projectId, READ, text } from './McpToolKit.mjs'

// Comments appear under the user's name; readers should know who wrote them.
const SIGNATURE = '\n\n(via MCP)'
const MAX_SUGGESTIONS = 100

const threadId = z
  .string()
  .regex(/^[0-9a-f]{24}$/, 'must be a thread id from list_comments')
  .describe('Thread id, from list_comments')
const content = z
  .string()
  .max(9000)
  .refine(value => value.trim() !== '', 'must not be empty')

/**
 * Call handlers of the comments REST API (module token-api) in-process. Access
 * is checked here, because that API has its own tokens.
 */
async function callApi(handlers, { grant, level, params, body = {} }) {
  return await new Promise((resolve, reject) => {
    const req = {
      params,
      body,
      query: {},
      headers: {},
      tokenUserId: grant.userId,
      tokenPrivilegeLevel: level,
    }
    const res = {
      statusCode: 200,
      status(code) {
        res.statusCode = code
        return res
      },
      json(value) {
        resolve({ status: res.statusCode, body: value })
      },
      sendStatus(code) {
        resolve({ status: code })
      },
    }
    const run = index => err => {
      if (err) return reject(err)
      handlers[index](req, res, run(index + 1)).catch(reject)
    }
    run(0)()
  })
}

async function getThreads(grant, level, id) {
  const { status, body } = await callApi([TokenApiController.getThreads], {
    grant,
    level,
    params: { project_id: id },
  })
  if (status !== 200) throw new Error(`unexpected status ${status}`)
  return body
}

async function findThread(grant, level, args) {
  const { threads } = await getThreads(grant, level, args.project_id)
  const thread = threads.find(t => t.id === args.thread_id)
  if (!thread) {
    throw new McpToolError(
      'There is no such comment thread in this project. Use list_comments.'
    )
  }
  return thread
}

const when = time => (time ? `${time.slice(0, 16).replace('T', ' ')} UTC` : '?')
const nameOf = author => author?.name ?? 'unknown'

function formatThread(thread) {
  const where = thread.file
    ? `${thread.file}:${thread.line}`
    : 'commented text was deleted'
  return [
    '',
    `[${thread.id}] ${where}${thread.resolved ? ' (resolved)' : ''}`,
    ...(thread.quote ? [`  on: ${JSON.stringify(thread.quote)}`] : []),
    ...thread.messages.map(
      m =>
        `  ${nameOf(m.author)}, ${when(m.time)}: ${m.content.replaceAll('\n', '\n    ')}`
    ),
  ]
}

async function listComments(grant, args) {
  const level = await getMemberLevel(grant, args.project_id)
  const { threads, changes } = await getThreads(grant, level, args.project_id)
  const wanted = args.path == null ? null : withoutSlash(args.path)
  const inFile = entry => wanted == null || entry.file === wanted

  const selected = threads.filter(
    t => inFile(t) && (args.include_resolved || !t.resolved)
  )
  const lines = [
    `Comment threads (${selected.length}):`,
    ...selected.flatMap(formatThread),
  ]
  const suggestions = changes.filter(inFile)
  if (suggestions.length > 0) {
    lines.push(
      '',
      `Suggested changes, to be accepted or rejected in the editor (${suggestions.length}):`,
      ...suggestions
        .slice(0, MAX_SUGGESTIONS)
        .map(
          c =>
            `  ${c.file}:${c.line} ${c.type} ${JSON.stringify(c.text)} by ${nameOf(c.author)}`
        )
    )
    if (suggestions.length > MAX_SUGGESTIONS) lines.push('  …')
  }
  return text(lines.join('\n'))
}

const CONFLICTS = {
  'quote not found':
    'The quote was not found. It must match the file exactly. Read the file again.',
  'quote ambiguous': 'The quote occurs more than once. Quote a longer passage.',
}

async function addComment(grant, args) {
  const level = await getCommentLevel(grant, args.project_id)
  const { status, body } = await callApi([TokenApiController.createComment], {
    grant,
    level,
    params: { project_id: args.project_id },
    body: {
      file: withoutSlash(args.path),
      quote: normalizeNewlines(args.quote),
      content: args.content + SIGNATURE,
    },
  })
  if (status === 404) {
    throw new McpToolError(`There is no text file "${args.path}".`)
  }
  if (status === 409) {
    throw new McpToolError(
      CONFLICTS[body.reason] ??
        'The file changed at the same moment. Nothing was added. Try again.'
    )
  }
  if (status !== 201) throw new McpToolError('The comment was not accepted.')
  return text(
    `Commented on ${body.file}:${body.line}, thread ${body.thread_id}.`
  )
}

async function replyComment(grant, args) {
  const level = await getCommentLevel(grant, args.project_id)
  await findThread(grant, level, args)
  const { status } = await callApi([TokenApiController.sendMessage], {
    grant,
    level,
    params: { project_id: args.project_id, thread_id: args.thread_id },
    body: { content: args.content + SIGNATURE },
  })
  if (status !== 201) throw new McpToolError('The reply was not accepted.')
  return text('Replied.')
}

async function resolveComment(grant, args) {
  const level = await getCommentLevel(grant, args.project_id)
  const thread = await findThread(grant, level, args)
  if (!thread.doc_id) {
    throw new McpToolError('The commented text was deleted.')
  }
  const { status } = await callApi(
    [
      tokenThreadResolveAccess,
      args.reopen
        ? TokenApiController.reopenThread
        : TokenApiController.resolveThread,
    ],
    {
      grant,
      level,
      params: {
        project_id: args.project_id,
        doc_id: thread.doc_id,
        thread_id: args.thread_id,
      },
    }
  )
  if (status === 403) {
    throw new McpToolError(
      'The user may not do this: reviewers can resolve only their own threads, viewers none.'
    )
  }
  if (status !== 204) throw new McpToolError('This was not accepted.')
  return text(args.reopen ? 'Reopened.' : 'Resolved.')
}

export const COMMENT_TOOLS = [
  {
    name: 'list_comments',
    title: 'List comments',
    description:
      'List review comments with file, line, quoted text and replies, and the suggested changes that wait for a decision.',
    schema: z.strictObject({
      project_id: projectId,
      path: path.optional().describe('Only for this file'),
      include_resolved: z.boolean().default(false),
    }),
    annotations: READ,
    run: listComments,
  },
  {
    name: 'add_comment',
    title: 'Add comment',
    description:
      'Attach a review comment to a passage of a text file, without changing the text.',
    schema: z.strictObject({
      project_id: projectId,
      path,
      quote: z
        .string()
        .min(1)
        .max(10000)
        .describe(
          'Passage to comment on, exactly as in the file; must be unique'
        ),
      content: content.describe('The comment'),
    }),
    annotations: ADD,
    permission: 'write',
    run: addComment,
  },
  {
    name: 'reply_comment',
    title: 'Reply to comment',
    description: 'Reply in a comment thread.',
    schema: z.strictObject({
      project_id: projectId,
      thread_id: threadId,
      content: content.describe('The reply'),
    }),
    annotations: ADD,
    permission: 'write',
    run: replyComment,
  },
  {
    name: 'resolve_comment',
    title: 'Resolve comment',
    description:
      'Mark a comment thread as resolved, or reopen it. Reply first if the author should know what was done.',
    schema: z.strictObject({
      project_id: projectId,
      thread_id: threadId,
      reopen: z.boolean().default(false),
    }),
    annotations: { ...ADD, idempotentHint: true },
    permission: 'write',
    run: resolveComment,
  },
]
