import { describe, expect, it } from 'vitest'
import {
  applyEdits,
  changeEnd,
  changedLines,
  countPages,
  getBibliographyState,
  groupProblems,
  lineAt,
  parseBibliographyLog,
  parseLatexLog,
  searchLines,
} from '../../../app/src/McpText.mjs'

describe('McpText', function () {
  describe('changeEnd', function () {
    it('finds the end of the changed text', function () {
      const end = (a, b) => Object.values(changeEnd(a, b))
      expect(end('a\nb\nc', 'a\nxyz\nc')).to.deep.equal([1, 3])
      expect(end('one two', 'one, two')).to.deep.equal([0, 4])
      expect(end('a\nb\nc', 'a\nc')).to.deep.equal([1, 0])
      expect(end('', 'a\nbc')).to.deep.equal([1, 2])
      expect(end('abc', '')).to.deep.equal([0, 0])
      expect(end('aa', 'aaa')).to.deep.equal([0, 3])
    })
  })

  describe('applyEdits', function () {
    const edit = (oldText, newText, replaceAll = false) => ({
      old_text: oldText,
      new_text: newText,
      replace_all: replaceAll,
    })

    it('applies edits in order', function () {
      expect(applyEdits('a b c', [edit('b', 'x'), edit('x c', 'y')])).to.equal(
        'a y'
      )
    })

    it('does not interpret replacement patterns', function () {
      expect(applyEdits('cost', [edit('cost', '$& $1 $$')])).to.equal(
        '$& $1 $$'
      )
    })

    it('matches text sent with Windows line endings', function () {
      expect(applyEdits('a\nb\nc', [edit('a\r\nb', 'x\r\ny')])).to.equal(
        'x\ny\nc'
      )
    })

    it('refuses a passage that is not there', function () {
      expect(() => applyEdits('abc', [edit('x', 'y')])).to.throw(/not found/)
    })

    it('refuses an ambiguous passage and names the lines', function () {
      expect(() => applyEdits('a\nb\na', [edit('a', 'y')])).to.throw(
        /2 times \(lines 1, 3\)/
      )
    })

    it('replaces all occurrences when asked', function () {
      expect(applyEdits('a b a', [edit('a', 'aa', true)])).to.equal('aa b aa')
    })

    it('refuses an edit that changes nothing', function () {
      expect(() => applyEdits('a', [edit('a', 'a')])).to.throw(/the same/)
    })
  })

  it('counts lines', function () {
    expect(lineAt('a\nb\nc', 0)).to.equal(1)
    expect(lineAt('a\nb\nc', 1)).to.equal(1)
    expect(lineAt('a\nb\nc', 2)).to.equal(2)
    expect(lineAt('a\nb\nc', 4)).to.equal(3)
  })

  it('finds the changed lines', function () {
    expect(changedLines('a\nb\nc', 'a\nx\nc')).to.deep.equal({
      first: 2,
      last: 2,
    })
    expect(changedLines('a\nc', 'a\nb1\nb2\nc')).to.deep.equal({
      first: 2,
      last: 3,
    })
    expect(changedLines('a\nb', 'a')).to.deep.equal({ first: 1, last: 1 })
  })

  it('searches without case by default and shortens long lines', function () {
    const lines = ['Foo', 'bar', `${'x'.repeat(300)} foo ${'y'.repeat(300)}`]
    const matches = searchLines(lines, 'foo', {
      caseSensitive: false,
      limit: 10,
    })
    expect(matches.map(m => m.line)).to.deep.equal([1, 3])
    expect(matches[1].text.length).to.be.lessThan(250)
    expect(
      searchLines(lines, 'foo', { caseSensitive: true, limit: 10 })
    ).to.have.length(1)
    expect(
      searchLines(lines, 'o', { caseSensitive: false, limit: 1 })
    ).to.have.length(1)
  })

  describe('parseLatexLog', function () {
    it('reports errors with file, line and context', function () {
      const { errors } = parseLatexLog(
        [
          '(./main.tex (./sections/intro.tex',
          './sections/intro.tex:12: Undefined control sequence.',
          'l.12 \\foo',
          '         {bar}',
          './sections/intro.tex:12: Undefined control sequence.',
          'l.12 \\foo',
          './main.tex:40:  ==> Fatal error occurred, no output PDF file produced!',
        ].join('\n')
      )
      expect(errors).to.deep.equal([
        {
          file: 'sections/intro.tex',
          line: 12,
          message: 'Undefined control sequence.',
          context: '\\foo',
        },
      ])
    })

    it('reports errors without a file', function () {
      const { errors } = parseLatexLog(
        '! Emergency stop.\n<*> main.tex\nl.7 \\end'
      )
      expect(errors).to.deep.equal([
        { file: null, line: 7, message: 'Emergency stop.', context: '\\end' },
      ])
    })

    it('joins lines that TeX wrapped', function () {
      const long = `./main.tex:3: ${'m'.repeat(79 - 14)}`
      const { errors } = parseLatexLog(`${long}\nrest\n`)
      expect(errors[0].message).to.equal(`${'m'.repeat(79 - 14)}rest`)
    })

    it('reports warnings and counts bad boxes', function () {
      const { errors, warnings, badBoxes } = parseLatexLog(
        [
          "LaTeX Warning: Citation `x' on page 1 undefined on input line 5.",
          '',
          'Package hyperref Warning: Token not allowed',
          "(hyperref)                removing `math shift' on input line 9.",
          '',
          'Overfull \\hbox (3.0pt too wide) in paragraph at lines 5--6',
        ].join('\n')
      )
      expect(errors).to.deep.equal([])
      expect(warnings.map(w => w.line)).to.deep.equal([5, 9])
      expect(badBoxes).to.equal(1)
    })
  })

  describe('parseBibliographyLog', function () {
    it('reports what stops BibTeX', function () {
      const { errors, warnings } = parseBibliographyLog(
        [
          'The top-level auxiliary file: output.aux',
          "I couldn't open style file missing.bst",
          '---line 5 of file output.aux',
          ' : \\bibstyle{missing',
          "I'm skipping whatever remains of this command",
          "I was expecting a `,' or a `}'---line 4 of file refs.bib",
          'I found no style file---while reading file output.aux',
          'Warning--empty journal in a1',
          '(There were 3 error messages)',
        ].join('\n')
      )
      expect(errors).to.deep.equal([
        {
          file: null,
          line: null,
          message: "I couldn't open style file missing.bst",
        },
        {
          file: 'refs.bib',
          line: 4,
          message: "I was expecting a `,' or a `}'",
        },
        { file: null, line: null, message: 'I found no style file' },
      ])
      expect(warnings.map(w => w.message)).to.deep.equal([
        'empty journal in a1',
      ])
    })

    it('does not call a document without citations an error', function () {
      const { errors, warnings } = parseBibliographyLog(
        'I found no \\citation commands---while reading file output.aux'
      )
      expect(errors).to.deep.equal([])
      expect(warnings).to.have.length(1)
    })

    it('reads the log of Biber', function () {
      const { errors, warnings } = parseBibliographyLog(
        [
          '[0] Config.pm:307> INFO - This is Biber 2.21',
          "[99] Utils.pm:410> WARN - I didn't find a database entry for 'x'",
          "[99] Utils.pm:411> ERROR - Cannot find 'refs.bib'!",
        ].join('\n')
      )
      expect(errors.map(e => e.message)).to.deep.equal([
        "Cannot find 'refs.bib'!",
      ])
      expect(warnings).to.have.length(1)
    })
  })

  it('knows whether there was a bibliography', function () {
    expect(getBibliographyState('(./output.bbl) [1]')).to.equal('used')
    expect(getBibliographyState('No file output.bbl.')).to.equal('missing')
    expect(getBibliographyState('(./main.tex)')).to.equal(null)
  })

  it('counts the pages', function () {
    const log = 'Output written on output.pdf (12 pages, 3 bytes).'
    expect(countPages(log)).to.equal(12)
    expect(countPages('No pages of output.')).to.equal(null)
  })

  describe('groupProblems', function () {
    const at = (line, message) => ({ file: null, line, message })

    it('joins problems of one kind', function () {
      const undefinedCitation = (key, line) =>
        at(
          line,
          `LaTeX Warning: Citation \`${key}' on page 1 undefined on input line ${line}.`
        )
      const other = at(null, 'LaTeX Warning: There were undefined references.')
      const groups = groupProblems([
        undefinedCitation('a', 3),
        other,
        undefinedCitation('b', 14),
      ])
      expect(groups).to.have.length(2)
      expect(groups[0].message).to.equal(
        '2 × LaTeX Warning: Citation "…" on page … undefined on input line ….'
      )
      expect(groups[0].examples).to.equal('a (line 3), b (line 14)')
      expect(groups[1]).to.equal(other)
    })

    it('joins the warnings of BibTeX and shortens long lists', function () {
      const problems = Array.from({ length: 15 }, (_, i) =>
        at(null, `empty journal in key${i}`)
      )
      const [group, ...rest] = groupProblems(problems)
      expect(rest).to.deep.equal([])
      expect(group.message).to.equal('15 × empty journal in …')
      expect(group.examples).to.match(/^key0, .*key9 and 5 more$/)
    })
  })
})
