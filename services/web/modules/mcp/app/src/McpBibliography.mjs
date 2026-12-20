// Citations and bibliography entries, as far as they can be read without TeX.
import { lineAt } from './McpText.mjs'

// \cite, \citep, \parencite, \textcites, \nocite, \citeauthor … with up to two
// optional arguments.
const CITE =
  /\\([A-Za-z]{0,20}cite[A-Za-z]{0,20})\*?\s{0,10}(?:\[[^\]]{0,500}\]\s{0,10}){0,2}\{([^{}]{0,5000})\}/gi
// Commands that set up citations instead of citing.
const NOT_CITING = /style|declare|command|setup|reset|newcite|citeform/i
// The further arguments of \cites{a}{b}.
const NEXT_ARGUMENT =
  /^\s{0,10}(?:\[[^\]]{0,500}\]\s{0,10}){0,2}\{([^{}]{0,5000})\}/
const BIB_ITEM =
  /\\bibitem\s{0,10}(?:\[[^\]]{0,500}\]\s{0,10})?\{([^{}]{1,500})\}/g
const BIB_ENTRY =
  /@([A-Za-z]{1,30})\s{0,10}[{(]\s{0,10}([^,\s{}()"]{1,500})\s{0,10},/g
const NOT_ENTRIES = new Set(['comment', 'string', 'preamble'])

/** Blank out comments, keeping every position. */
function withoutComments(text) {
  return text.replace(/(?<!\\)%.*/g, comment => ' '.repeat(comment.length))
}

const splitKeys = list =>
  list
    .split(',')
    .map(key => key.trim())
    .filter(key => key && !key.includes('#') && !key.includes('\\'))

export function findCitations(source) {
  const text = withoutComments(source)
  const found = []
  for (const match of text.matchAll(CITE)) {
    if (NOT_CITING.test(match[1])) continue
    const line = lineAt(text, match.index)
    const lists = [match[2]]
    if (/cites$/i.test(match[1])) {
      let rest = text.slice(match.index + match[0].length)
      for (let next; (next = NEXT_ARGUMENT.exec(rest)); ) {
        lists.push(next[1])
        rest = rest.slice(next[0].length)
      }
    }
    for (const key of lists.flatMap(splitKeys)) found.push({ key, line })
  }
  return found
}

export function findBibItems(source) {
  const text = withoutComments(source)
  return [...text.matchAll(BIB_ITEM)].map(match => ({
    key: match[1].trim(),
    line: lineAt(text, match.index),
  }))
}

export function findBibEntries(text) {
  return [...text.matchAll(BIB_ENTRY)]
    .filter(match => !NOT_ENTRIES.has(match[1].toLowerCase()))
    .map(match => ({ key: match[2], line: lineAt(text, match.index) }))
}

/**
 * Compare what is cited with what is defined.
 *
 * @param {{ path: string, text: string }[]} files - .tex and .bib files
 */
export function checkBibliography(files) {
  const citations = new Map()
  const definitions = new Map()
  const add = (map, path, { key, line }) => {
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(`${path}:${line}`)
  }
  for (const { path, text } of files) {
    if (/\.bib$/i.test(path)) {
      for (const entry of findBibEntries(text)) add(definitions, path, entry)
    } else {
      for (const entry of findCitations(text)) add(citations, path, entry)
      for (const entry of findBibItems(text)) add(definitions, path, entry)
    }
  }
  const citesAll = citations.delete('*') // \nocite{*}
  const toList = (map, isWanted) =>
    [...map].filter(isWanted).map(([key, places]) => ({ key, places }))
  return {
    cited: citations.size,
    defined: definitions.size,
    citesAll,
    missing: toList(citations, ([key]) => !definitions.has(key)),
    unused: citesAll ? [] : toList(definitions, ([key]) => !citations.has(key)),
    duplicates: toList(definitions, ([, places]) => places.length > 1),
  }
}
