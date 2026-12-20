// Text handling without side effects: edits, search, LaTeX logs.
import { McpToolError } from './McpErrors.mjs'

const MAX_LISTED_LINES = 10

export function normalizeNewlines(text) {
  return text.replace(/\r\n?/g, '\n')
}

export function lineAt(text, offset) {
  let line = 1
  for (
    let i = text.indexOf('\n');
    i !== -1 && i < offset;
    i = text.indexOf('\n', i + 1)
  ) {
    line++
  }
  return line
}

function findOffsets(text, wanted) {
  const offsets = []
  for (
    let i = text.indexOf(wanted);
    i !== -1;
    i = text.indexOf(wanted, i + wanted.length)
  ) {
    offsets.push(i)
  }
  return offsets
}

function listLines(text, offsets) {
  const lines = offsets.slice(0, MAX_LISTED_LINES).map(o => lineAt(text, o))
  return lines.join(', ') + (offsets.length > MAX_LISTED_LINES ? ', …' : '')
}

/**
 * Apply exact replacements one after the other. Throws without a partial
 * result when one of them does not match as expected.
 */
export function applyEdits(text, edits) {
  edits.forEach((edit, index) => {
    const which = edits.length > 1 ? `Edit ${index + 1}: ` : ''
    const oldText = normalizeNewlines(edit.old_text)
    const newText = normalizeNewlines(edit.new_text)
    if (oldText === newText) {
      throw new McpToolError(`${which}old_text and new_text are the same.`)
    }
    const offsets = findOffsets(text, oldText)
    if (offsets.length === 0) {
      throw new McpToolError(
        `${which}old_text was not found. It must match the file exactly, ` +
          'including spaces and line breaks. The file may have changed: read it again. Nothing was changed.'
      )
    }
    if (offsets.length > 1 && !edit.replace_all) {
      throw new McpToolError(
        `${which}old_text occurs ${offsets.length} times (lines ${listLines(text, offsets)}). ` +
          'Include more surrounding text, or set replace_all. Nothing was changed.'
      )
    }
    text = text.split(oldText).join(newText)
  })
  return text
}

/** First and last line (from 1) of `after` that differ from `before`. */
export function changedLines(before, after) {
  const a = before.split('\n')
  const b = after.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end++
  }
  const first = Math.min(start + 1, b.length)
  return { first, last: Math.max(first, b.length - end) }
}

/** Where the cursor would be after typing the change: row and column from 0. */
export function changeEnd(before, after) {
  const max = Math.min(before.length, after.length)
  let start = 0
  while (start < max && before[start] === after[start]) start++
  let end = 0
  while (
    end < max - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++
  }
  const offset = after.length - end
  const lineStart = offset > 0 ? after.lastIndexOf('\n', offset - 1) + 1 : 0
  return { row: lineAt(after, offset) - 1, column: offset - lineStart }
}

/** Plain text only: a regular expression from a client could block the server. */
export function searchLines(lines, query, { caseSensitive, limit }) {
  const wanted = caseSensitive ? query : query.toLowerCase()
  const matches = []
  for (let i = 0; i < lines.length && matches.length < limit; i++) {
    const at = (caseSensitive ? lines[i] : lines[i].toLowerCase()).indexOf(
      wanted
    )
    if (at !== -1) {
      // Paragraphs are often a single long line: show the part that matches.
      const from = Math.max(0, at - 100)
      const to = at + query.length + 100
      matches.push({
        line: i + 1,
        text:
          (from > 0 ? '…' : '') +
          lines[i].slice(from, to).trim() +
          (to < lines[i].length ? '…' : ''),
      })
    }
  }
  return matches
}

const DIFF_CONTEXT = 80
const MAX_DIFF_CHARS = 60 * 1000

/**
 * The changes of a diff from project-history, a list of unchanged (u), inserted
 * (i) and deleted (d) parts, with some text around them.
 */
export function formatDiff(parts) {
  const blocks = []
  let block = null
  let before = ''
  let line = 1
  parts.forEach(({ u, i, d }, index) => {
    if (u == null) {
      block ??= `line ${line}:\n${before}`
      block += i != null ? `{+${i}+}` : `[-${d}-]`
      line += (i ?? '').split('\n').length - 1
      return
    }
    line += u.split('\n').length - 1
    const isLast = index === parts.length - 1
    if (block != null && !isLast && u.length <= 2 * DIFF_CONTEXT) {
      block += u
      return
    }
    const isLong = u.length > DIFF_CONTEXT
    if (block != null) {
      blocks.push(block + u.slice(0, DIFF_CONTEXT) + (isLong ? '…' : ''))
      block = null
    }
    before = (isLong ? '…' : '') + u.slice(-DIFF_CONTEXT)
  })
  if (block != null) blocks.push(block)
  const result = blocks.join('\n\n')
  return result.length > MAX_DIFF_CHARS
    ? `${result.slice(0, MAX_DIFF_CHARS)}\n… (cut off: choose revisions that are closer together)`
    : result
}

const WRAP_LIMIT = 79 // TeX wraps log lines at this length
const FILE_LINE_ERROR = /^(\/?[^\s:()][^:()]*\.\w+):(\d+): (.+)$/
const WARNING =
  /^(?:LaTeX|(?:Package|Class|Module) \S+)(?: \w+)? Warning: (.*)$/
const BAD_BOX = /^(?:Over|Under)full \\[hv]box/

function unwrap(log) {
  const lines = []
  let wrapped = false
  for (const line of normalizeNewlines(log).split('\n')) {
    if (wrapped) lines[lines.length - 1] += line
    else lines.push(line)
    wrapped = line.length === WRAP_LIMIT
  }
  return lines
}

/** Errors and warnings of a log written with -file-line-error. */
export function parseLatexLog(log) {
  const errors = []
  const warnings = []
  let badBoxes = 0
  const seen = new Set()
  const add = (list, entry) => {
    const key = `${entry.file}:${entry.line}:${entry.message}`
    if (!seen.has(key)) {
      seen.add(key)
      list.push(entry)
    }
  }
  const lines = unwrap(log)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const located = FILE_LINE_ERROR.exec(line)
    if (located || (line.startsWith('! ') && !line.includes('==> Fatal'))) {
      const entry = located
        ? {
            file: located[1].replace(/^\.\/|^\/compile\//, ''),
            line: parseInt(located[2], 10),
            message: located[3],
          }
        : { file: null, line: null, message: line.slice(2) }
      if (entry.message.includes('==> Fatal error')) continue
      // "l.12 \foo" marks where TeX stopped: it names the culprit.
      for (let j = i + 1; j < lines.length && j <= i + 12; j++) {
        const context = /^l\.(\d+)\s?(.*)$/.exec(lines[j])
        if (context) {
          entry.line ??= parseInt(context[1], 10)
          if (context[2].trim()) entry.context = context[2].trim()
          break
        }
      }
      add(errors, entry)
      continue
    }
    const warning = WARNING.exec(line)
    if (warning) {
      let message = line
      for (let j = i + 1; j < lines.length && j <= i + 5; j++) {
        const next = /^(?:\(\S+\))?\s+(\S.*)$/.exec(lines[j])
        if (!next) break
        message += ` ${next[1]}`
      }
      const at = /on input line (\d+)/.exec(message)
      add(warnings, {
        file: null,
        line: at ? parseInt(at[1], 10) : null,
        message,
      })
      continue
    }
    if (BAD_BOX.test(line)) badBoxes++
  }
  return { errors, warnings, badBoxes }
}
