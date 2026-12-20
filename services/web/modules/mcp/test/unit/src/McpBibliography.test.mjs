import { describe, expect, it } from 'vitest'
import {
  checkBibliography,
  findBibEntries,
  findBibliographyFiles,
  findCitations,
} from '../../../app/src/McpBibliography.mjs'
import { formatDiff } from '../../../app/src/McpText.mjs'

const keys = list => list.map(entry => entry.key)

describe('McpBibliography', function () {
  it('finds the usual citation commands', function () {
    expect(
      keys(
        findCitations(
          [
            '\\cite{a} \\citep[see][p.~3]{b, c}',
            '\\citet*{d} \\parencite{e} \\Citeauthor{f} \\nocite{g}',
            '\\textcites[1]{h}[2]{i}{j} \\autocite{',
            '  k,',
            '  l}',
          ].join('\n')
        )
      )
    ).to.deep.equal([...'abcdefghijkl'])
  })

  it('ignores comments, setup commands and macro definitions', function () {
    expect(
      findCitations(
        '% \\cite{a}\n\\citestyle{b} \\setcitestyle{c}\n\\newcommand{\\x}[1]{\\cite{#1}}'
      )
    ).to.deep.equal([])
    expect(keys(findCitations('50\\% \\cite{a}'))).to.deep.equal(['a'])
  })

  it('reports the line', function () {
    expect(findCitations('x\n% c\n\\cite{a}')).to.deep.equal([
      { key: 'a', line: 3 },
    ])
  })

  it('reads bibliography entries', function () {
    expect(
      keys(
        findBibEntries(
          '@article{a,\n title={x}}\n@String{foo = "x"}\n@comment{b, }\n@Book( c:2020 ,'
        )
      )
    ).to.deep.equal(['a', 'c:2020'])
  })

  it('compares both', function () {
    const result = checkBibliography([
      { path: 'main.tex', text: '\\cite{a,b}\n\\cite{b}\\bibitem{d}' },
      { path: 'refs.bib', text: '@misc{a,}\n@misc{c,}\n@misc{c,}' },
    ])
    expect(result).to.deep.include({ cited: 2, defined: 3, citesAll: false })
    expect(result.missing).to.deep.equal([
      { key: 'b', places: ['main.tex:1', 'main.tex:2'] },
    ])
    expect(keys(result.unused)).to.deep.equal(['d', 'c'])
    expect(keys(result.duplicates)).to.deep.equal(['c'])
  })

  it('knows \\nocite{*}', function () {
    const result = checkBibliography([
      { path: 'main.tex', text: '\\nocite{*}' },
      { path: 'refs.bib', text: '@misc{a,}' },
    ])
    expect(result.citesAll).to.equal(true)
    expect(result.unused).to.deep.equal([])
  })

  it('is fast on hostile input', function () {
    const start = Date.now()
    for (const part of ['\\cite[', '\\cite{', '\\', 'cite', '@a{', ' ', '[']) {
      const text = part.repeat(200000)
      findCitations(text)
      findCitations('\\cite' + text)
      findBibEntries(text)
    }
    expect(Date.now() - start).to.be.lessThan(5000)
  })
})

describe('formatDiff', function () {
  it('returns nothing without changes', function () {
    expect(formatDiff([{ u: 'same' }])).to.equal('')
    expect(formatDiff([])).to.equal('')
  })

  it('marks changes and shows the line', function () {
    expect(
      formatDiff([
        { u: 'one\ntwo ' },
        { d: 'old' },
        { i: 'new' },
        { u: ' end' },
      ])
    ).to.equal('line 2:\none\ntwo [-old-]{+new+} end')
  })

  it('leaves out long unchanged parts', function () {
    const long = 'x\n'.repeat(200)
    const result = formatDiff([
      { i: 'A' },
      { u: long },
      { d: 'B' },
      { u: long },
    ])
    expect(result).to.match(/^line 1:\n\{\+A\+\}x\n/)
    expect(result).to.match(/line 201:\n…(x\n)+\[-B-\]x\n/)
    expect(result.length).to.be.lessThan(400)
  })

  it('finds the files that a bibliography needs', function () {
    const names = source => keys2(findBibliographyFiles(source))
    const keys2 = list => list.map(entry => entry.name)
    expect(
      names('\\bibliographystyle{aasjournal}\n\\bibliography{refs, b.bib}')
    ).to.deep.equal(['aasjournal.bst', 'refs.bib', 'b.bib'])
    expect(
      names('\\usepackage[backend=biber,style=apa]{biblatex}')
    ).to.deep.equal(['apa.bbx', 'apa.cbx'])
    expect(
      names(
        '\\addbibresource{a.bib}\\addbibresource[location=remote]{http://x}'
      )
    ).to.deep.equal(['a.bib'])
    expect(
      names('% \\bibliographystyle{x}\n\\usepackage{natbib}')
    ).to.deep.equal([])
    expect(names('\\bibliographystyle{\\style}')).to.deep.equal([])
  })
})
