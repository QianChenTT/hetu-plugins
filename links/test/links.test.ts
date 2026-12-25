import { ChangeSet, Text } from '@codemirror/state'
import { MarkdownParser } from '@lezer/markdown'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LinkIndex, MAX_LINKS, MAX_OLD, wikilinks as foundWikilinks } from '../src/links.ts'
import { inlineLinks, markdownLinks as foundLinks, MAX_BRACKETS, parseNote } from '../src/markdown.ts'

const wikilinks = (text: string) => foundWikilinks(text).map(link => link.target)
const markdownLinks = (text: string) => foundLinks(text).map(link => link.target)


function indexOf(notes: Record<string, string>): LinkIndex {
  const index = new LinkIndex()
  for (const [path, text] of Object.entries(notes)) index.set(path, text)
  return index
}

describe('wikilinks', () => {
  it('finds each target as written, an alias, a heading and a block left off', () => {
    expect(wikilinks('see [[a]], [[b|Bee]], [[c#Part]] and [[d#^block|x]]')).toEqual(['a', 'b', 'c', 'd'])
  })

  it('counts an embed as a link', () => {
    expect(wikilinks('![[pic.png]] ![[note]]')).toEqual(['pic.png', 'note'])
  })

  it('leaves out a link to a heading of the note itself', () => {
    expect(wikilinks('[[#Top]] [[|x]]')).toEqual([])
  })

  it('leaves out links in inline code and in fenced blocks of backticks or tildes', () => {
    expect(wikilinks('`[[a]]` [[b]]\n```\n[[c]]\n```\n~~~md\n[[d]]\n~~~\n[[e]]')).toEqual(['b', 'e'])
  })

  it('keeps a fence open until a fence as long closes it', () => {
    expect(wikilinks('````\n```\n[[a]]\n````\n[[b]]')).toEqual(['b'])
  })

  it('reads no link across lines or with a bracket inside', () => {
    expect(wikilinks('[[a\nb]] [[c[d]] [[]]')).toEqual([])
  })

  it(`keeps at most ${MAX_LINKS} links of one note`, () => {
    expect(wikilinks('[[x]] '.repeat(MAX_LINKS + 5))).toHaveLength(MAX_LINKS)
  })
})

describe('the link index', () => {
  it('resolves a bare name to the note of that name nearest the top, case not counted', () => {
    const index = indexOf({ 'deep/down/Note.md': '', 'top/note.md': '', 'other.md': '' })
    expect(index.resolve('NOTE')).toBe('top/note.md')
    expect(index.resolve('other.md')).toBe('other.md')
    expect(index.resolve('missing')).toBeNull()
  })

  it('resolves a target written composed to a note whose name is decomposed, and the other way round', () => {
    const [composed, decomposed] = ['R\u00e9sum\u00e9', 'Re\u0301sume\u0301']
    const index = new LinkIndex()
    index.set(`Inbox/${decomposed}.md`, `[[${composed.toUpperCase()} two]]`)
    index.set(`${composed} two.md`, '')
    index.set('other.md', `[[${composed}]] [[inbox/${composed}]] [[${decomposed} two]]`)
    expect(index.resolve(composed)).toBe(`Inbox/${decomposed}.md`)
    expect(index.resolve(`Inbox/${composed}`)).toBe(`Inbox/${decomposed}.md`)
    expect(index.resolve(`${decomposed} two`)).toBe(`${composed} two.md`)
    expect(index.backlinks(`${composed} two.md`)).toEqual([`Inbox/${decomposed}.md`, 'other.md'])
    expect(index.outgoing('other.md').map(link => link.path)).toEqual([`Inbox/${decomposed}.md`, `${composed} two.md`])
  })

  it('resolves a target with a folder by the whole path or its end', () => {
    const index = indexOf({ 'a/b/note.md': '', 'c/note.md': '' })
    expect(index.resolve('a/b/note')).toBe('a/b/note.md')
    expect(index.resolve('b/note')).toBe('a/b/note.md')
    expect(index.resolve('/c/note.md')).toBe('c/note.md')
    expect(index.resolve('x/note')).toBeNull()
  })

  it('resolves a link by the end of a path to the nearest of many of one name, equal lengths by name order, case not counted', () => {
    const paths = ['deeper/y/pics/cover', 'b/pics/cover', 'B/pics/Cover', 'y/pics/cover', 'longer/pics/cover']
    for (const listed of [paths, [...paths].reverse()]) {
      const index = indexOf(Object.fromEntries(listed.map(path => [`${path}.md`, ''])))
      expect(['pics/cover', 'Y/pics/COVER', 'cover', 'ics/cover'].map(target => index.resolve(target))).toEqual(['B/pics/Cover.md', 'y/pics/cover.md', 'B/pics/Cover.md', null])
    }
    // A file that is no note is found by the end of its path too
    const index = indexOf({ 'n.md': '[[pics/cover.jpg]] [[ics/cover.jpg]]' })
    index.setFiles(paths.map(path => `${path}.jpg`))
    expect(index.outgoing('n.md').map(link => link.file ?? false)).toEqual([true, false])
  })

  it('lists the notes linking to a note in name order, a self link and a twice-made link counted once', () => {
    const index = indexOf({ 'z.md': '[[target]] [[target]]', 'a.md': '[[Target|t]]', 'target.md': '[[target]]', 'm.md': '[[other]]' })
    expect(index.backlinks('target.md')).toEqual(['a.md', 'z.md'])
    expect(index.backlinks('m.md')).toEqual([])
  })

  it("lists a note's links in the order written, each once, a link to no note kept as written", () => {
    const index = indexOf({ 'n.md': '[[b]] [[Missing]] [[a]] [[B|again]] [[missing]]', 'a.md': '', 'b.md': '' })
    expect(index.outgoing('n.md')).toEqual([
      { target: 'b', path: 'b.md' },
      { target: 'Missing', path: null },
      { target: 'a', path: 'a.md' },
    ])
  })

  it('resolves again once a note comes or goes', () => {
    const index = indexOf({ 'n.md': '[[later]]' })
    expect(index.outgoing('n.md')).toEqual([{ target: 'later', path: null }])
    index.set('later.md', '')
    expect(index.outgoing('n.md')).toEqual([{ target: 'later', path: 'later.md' }])
    expect(index.backlinks('later.md')).toEqual(['n.md'])
    index.remove('n.md')
    expect(index.backlinks('later.md')).toEqual([])
  })
})

describe('Markdown links', () => {
  it('finds inline links, their titles and anchors left off and their <> and escapes read', () => {
    expect(markdownLinks('[a](a.md) [b](<b c.md>) [d](d.md "title") [e](e.md#Part) [f](f%20g.md) [h](h\\(1\\).md) [c](C%23.md)'))
      .toEqual(['a.md', 'b c.md', 'd.md', 'e.md', 'f g.md', 'h(1).md', 'C#.md'])
  })

  it('finds reference links by their definitions, full, collapsed and by the label alone, case and spaces not counted', () => {
    expect(markdownLinks('[text][One] [two][] [Three  x] [none] [no][none]\n\n[one]: a.md\n[two]: <b c.md> "title"\n[three x]: c.md#Part\n[unused]: d.md'))
      .toEqual(['a.md', 'b c.md', 'c.md'])
  })

  it('takes the first of two definitions of a label', () => {
    expect(markdownLinks('[x]\n\n[x]: a.md\n[x]: b.md')).toEqual(['a.md'])
  })

  it('finds an image to a note, an image in a link and a link in a table, a list and a quote', () => {
    expect(markdownLinks('![a](a.md) [![p](p.png)](b.md)\n\n| x |\n| - |\n| [c](c.md) |\n\n- [ ] [d](d.md)\n\n> [e](e.md)'))
      .toEqual(['a.md', 'b.md', 'p.png', 'c.md', 'd.md', 'e.md'])
  })

  it('leaves out a web link, any other scheme, // and a link to the note itself', () => {
    expect(markdownLinks('[a](https://x.test/a.md) [b](mailto:b@x.test) [c](//x.test/c.md) [d](#Part) [e]() [f](<>) <https://x.test/g.md> [h](C:/h.md)\n\n[e]: e.md')).toEqual([])
  })

  it('leaves out links in code of any kind, in HTML and in frontmatter', () => {
    const hidden = ['`[a](a.md)`', '```\n[b](b.md)\n```', '~~~md\n[c](c.md)\n~~~', 'x\n\n    [d](d.md)', '<!-- [e](e.md) -->']
    expect(markdownLinks(`---\nup: "[f](f.md)"\n[r]: g.md\n---\n[r]\n\n${hidden.join('\n\n')}\n\n[z](z.md)`)).toEqual(['z.md'])
    expect(markdownLinks('---\nno end [a](a.md)')).toEqual(['a.md'])
  })

  it('reads a note with Windows line ends the same', () => {
    expect(markdownLinks('---\r\nup: "[f](f.md)"\r\n---\r\n```\r\n[b](b.md)\r\n```\r\n[a](a.md) [r]\r\n\r\n[r]: r.md\r\n')).toEqual(['a.md', 'r.md'])
  })

  it('reads no footnote and no wikilink as a link', () => {
    expect(markdownLinks('a[^1] [[w]] [[w]](x.md)\n\n[^1]: word\n[w]: w.md')).toEqual([])
  })

  it('leaves out a link to a folder', () => {
    expect(markdownLinks('[a](sub/) [b](.) [c](..) [d](../)')).toEqual([])
  })

  it('keeps a target whose escapes do not decode as written', () => {
    expect(markdownLinks('[a](100%.md)')).toEqual(['100%.md'])
  })

  it(`reads ${MAX_BRACKETS} brackets of a paragraph as links at most`, () => {
    expect(markdownLinks('[x](x.md) '.repeat(MAX_BRACKETS + 5))).toHaveLength(MAX_BRACKETS)
  })

  it('reads a link inside emphasis, between brackets that close nothing and in a list in quotes', () => {
    expect(markdownLinks('**[a](a.md)** *x [b](b.md)* ] ]] [c](c.md)]\n\n> - > 1. [d](d.md)')).toEqual(['a.md', 'b.md', 'c.md', 'd.md'])
  })

  it('reads the link after what looks like many addresses, marks or comments, none of which it reads', () => {
    for (const text of ['{"u":"https://a.example/b"},'.repeat(20_000), 'MY_VAR = v\n'.repeat(20_000), `x ${'<!-- c -->\n'.repeat(1500)}`]) {
      expect(markdownLinks(`${text} [a](a.md)`)).toEqual(['a.md'])
    }
  })

  // Each took Lezer alone from 0.6 s to over 12 s, as its time grows with the square of the brackets, markers or depth
  const hostile: Record<string, string> = {
    'emphasis and ]': '*]'.repeat(100_000), 'mixed emphasis': '*_'.repeat(100_000), 'emphasis in brackets': '[*]'.repeat(66_000),
    'quotes in quotes': '>'.repeat(200_000), 'lists in lists': '1. '.repeat(66_000), 'lists of + in lists': '+ '.repeat(100_000),
    'brackets in brackets': '['.repeat(100_000) + ']'.repeat(100_000), 'bare brackets': '[a]'.repeat(100_000),
    'unclosed links': '[a]('.repeat(50_000), 'unclosed images': '![a]('.repeat(40_000), 'unclosed titles': '[a](b ('.repeat(28_000),
    'escapes and ]': '\\*]'.repeat(66_000), 'entities and ]': '&amp;]'.repeat(33_000), 'code and ]': '`a`]'.repeat(50_000),
    'wikilinks and ]': '[[a]]]'.repeat(33_000), 'links in a row': '[a](b) '.repeat(28_000), 'paragraphs of links': `${'[a]('.repeat(1000)}\n\n`.repeat(40),
    'spaces': `a${' '.repeat(100_000)}`, 'comments never closed, in paragraphs': `a ${'<!--'.repeat(5000)}\n\n`.repeat(20),
    'addresses run together, in paragraphs': `${'https://a,'.repeat(4000)}\n\n`.repeat(5), 'a title never closed': `[a]: b "${'a\n'.repeat(50_000)}`,
  }
  for (const [name, text] of Object.entries(hostile)) {
    // Under 0.5 s on a PC of 2026, with room for a slow runner
    it(`bounds the time of ${text.length} characters of ${name} and reads the link after them`, () => {
      const at = performance.now()
      const found = markdownLinks(`${text}\n\n[z](z.md)`)
      expect(performance.now() - at).toBeLessThan(2500)
      expect(found).toContain('z.md')
    }, 60_000)
  }
})

describe('the inline links of a note parsed again after changes', () => {
  // Pieces that open, close or cut short what a later block is read as
  const pieces = ['[a](a.md) ', '[b](<b c.md>)', '\n', '\n\n', '```\n', '---\n', '> ', '- ', '    ', '<!--', '-->', '`', '[', ']', '](', '!', '[[w]]', '| x |\n| - |\n', '[r]: a.md\n', 'words ', '\\']

  it('are those of the whole text parsed anew, whatever changed', () => {
    let seed = 7
    const random = (below: number) => Math.floor((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 * below)
    for (let run = 0; run < 60; run++) {
      let text = Text.of((run % 2 === 0 ? '---\na: 1\n---\n' : '').concat(Array.from({ length: 200 }, () => pieces[random(pieces.length)]).join('')).split('\n'))
      let parsed = parseNote(text.toString())
      for (let step = 0; step < 25; step++) {
        const edits = Array.from({ length: 1 + random(3) }, () => ({ from: random(text.length), insert: pieces[random(pieces.length)]! }))
        const from = random(text.length)
        const since = ChangeSet.of([...edits, { from, to: Math.min(text.length, from + random(6)) }], text.length)
        text = since.apply(text)
        parsed = parseNote(text.toString(), { parsed, since })
        expect(inlineLinks(parsed, 0, text.length)).toEqual(inlineLinks(parseNote(text.toString()), 0, text.length))
      }
    }
  })

  // About 1 ms against 18 ms on a PC of 2026
  it('cost a keystroke in a note of 2000 links a fraction of the whole parse', () => {
    let text = Text.of(Array.from({ length: 2000 }, (_, at) => [`Some words of a paragraph that go on for a bit and then a [link ${at}](a.md) and an end to it of words.`, '']).flat())
    const times: { whole: number[], kept: number[] } = { whole: [], kept: [] }
    let parsed = parseNote(text.toString())
    for (let key = 0; key < 30; key++) {
      const since = ChangeSet.of({ from: text.length >> 1, insert: 'w' }, text.length)
      text = since.apply(text)
      const now = text.toString()
      for (const [name, before] of [['whole', undefined], ['kept', { parsed, since }]] as const) {
        const at = performance.now()
        parsed = parseNote(now, before)
        times[name].push(performance.now() - at)
      }
      expect(inlineLinks(parsed, 0, text.length)).toHaveLength(2000)
    }
    const median = (of: number[]) => of.sort((a, b) => a - b)[of.length >> 1]!
    expect(median(times.kept)).toBeLessThan(median(times.whole) / 2)
  })
})

describe('Markdown links in the index', () => {
  it("resolves a link from the note's folder, then from the notes root, with or without .md and case not counted", () => {
    const index = indexOf({
      'a/n.md': '[1](note) [2](./NOTE.md) [3](../top.md) [4](only.md) [5](a/sub/deep) [6](sub/../sub/deep.md) [7](/note.md)',
      'a/note.md': '', 'note.md': '', 'top.md': '', 'only.md': '', 'a/sub/deep.md': '',
    })
    expect(index.outgoing('a/n.md').map(link => link.path)).toEqual(['a/note.md', 'top.md', 'only.md', 'a/sub/deep.md', 'note.md'])
    expect(index.backlinks('only.md')).toEqual(['a/n.md'])
  })

  it('finds no note by its name alone in another folder and none above the notes root', () => {
    const index = indexOf({ 'n.md': '[a](far.md) [b](../n.md) [c](../../n.md)', 'x/far.md': '' })
    expect(index.outgoing('n.md').map(link => link.path)).toEqual([null, null, null])
    expect(index.backlinks('x/far.md')).toEqual([])
  })

  it('counts a wikilink and Markdown links to one note once, in the order written', () => {
    const index = indexOf({ 'n.md': '[m](b.md) [[b]] [[a]] [m](a.md) [r]\n\n[r]: ./b.md', 'a.md': '', 'b.md': '' })
    expect(index.outgoing('n.md')).toEqual([{ target: 'b.md', path: 'b.md' }, { target: 'a', path: 'a.md' }])
    expect(index.backlinks('b.md')).toEqual(['n.md'])
    expect(index.backlinks('a.md')).toEqual(['n.md'])
  })

  it('lists a link to no note and leaves out one to a file that is no note', () => {
    const index = indexOf({ 'n.md': '[a](later) [b](later2.md) ![c](pic.png) [d](paper.PDF) [e](v1.2)' })
    expect(index.outgoing('n.md').map(link => link.target)).toEqual(['later', 'later2.md', 'v1.2'])
  })

  it('tells a link to a file that is there from one to nothing, by its path, its end or its name, case not counted', () => {
    const index = indexOf({ 'a/n.md': '![[pic.png]] ![[Media/PIC.png]] [[media/paper.pdf]] ![[gone.png]] [[Missing]] [[LICENSE]] [l](../LICENSE) [[LICENSE.md]]' })
    index.setFiles(['a/x.md', 'media/pic.png', 'media/paper.pdf', 'LICENSE'])
    expect(index.outgoing('a/n.md')).toEqual([
      { target: 'pic.png', path: null, file: true }, { target: 'media/paper.pdf', path: null, file: true }, { target: 'gone.png', path: null },
      { target: 'Missing', path: null }, { target: 'LICENSE', path: null, file: true }, { target: 'LICENSE.md', path: null },
    ])
    index.setFiles([])
    expect(index.outgoing('a/n.md').some(link => link.file === true)).toBe(false)
  })

  it('names the note where a note and a file share a name', () => {
    const index = indexOf({ 'n.md': '[[plan]]', 'plan.md': '' })
    index.setFiles(['plan'])
    expect(index.outgoing('n.md')).toEqual([{ target: 'plan', path: 'plan.md' }])
  })

  it(`keeps at most ${MAX_LINKS} links of one note, of both kinds`, () => {
    const index = indexOf({ 'n.md': Array.from({ length: MAX_LINKS }, (_, at) => `[[w${at}]] [m](m${at}.md)\n\n`).join('') })
    expect(index.outgoing('n.md')).toHaveLength(MAX_LINKS)
    expect(index.outgoing('n.md').at(-1)!.target).toBe(`m${MAX_LINKS / 2 - 1}.md`)
  })

  it('leaves wikilinks as they were', () => {
    const index = indexOf({ 'a/n.md': '---\nup: "[[top]]"\n---\n[[deep]] [[a/deep|x]] [[pic.png]]', 'a/b/deep.md': '', 'top.md': '', 'a/top.md': '' })
    expect(index.outgoing('a/n.md')).toEqual([
      { target: 'top', path: 'top.md' }, { target: 'deep', path: 'a/b/deep.md' }, { target: 'a/deep', path: null }, { target: 'pic.png', path: null },
    ])
  })

  it('resolves a target composed, decomposed or percent-encoded to a note whose name is stored in the other form', () => {
    const [composed, decomposed] = ['R\u00e9sum\u00e9', 'Re\u0301sume\u0301']
    const index = indexOf({
      [`in/${decomposed}.md`]: '', [`in/${composed} two.md`]: '',
      'in/n.md': `[a](${composed}.md) [b](<${decomposed} two.md>)`, 'm.md': `[a](in/${encodeURIComponent(composed)}.md) [b](in/${encodeURIComponent(`${decomposed} two`)})`,
    })
    for (const path of ['in/n.md', 'm.md']) {
      expect(index.outgoing(path).map(link => link.path)).toEqual([`in/${decomposed}.md`, `in/${composed} two.md`])
    }
    expect(index.backlinks(`in/${composed}.md`)).toEqual(['in/n.md', 'm.md'])
  })

  it('holds one entry for a path stored composed and decomposed, under the spelling heard last', () => {
    const [composed, decomposed] = ['\u00e9.md', 'e\u0301.md']
    const index = indexOf({ [composed]: '[[a]]', 'a.md': '[[\u00e9]]' })
    index.set(decomposed, '[[a]]')
    expect(index.paths().sort()).toEqual(['a.md', decomposed])
    expect(index.backlinks('a.md')).toEqual([decomposed])
    expect(index.outgoing('a.md')).toEqual([{ target: '\u00e9', path: decomposed }])
    expect(index.backlinks(composed)).toEqual(['a.md'])
    expect(index.outgoing(composed)).toEqual([{ target: 'a', path: 'a.md' }])
    index.remove(composed)
    expect(index.paths()).toEqual(['a.md'])
  })

  it('keeps two notes apart whose paths differ in case alone', () => {
    const index = indexOf({ 'A.md': '[[t]]', 'a.md': '[[t]]', 't.md': '' })
    expect(index.backlinks('t.md')).toEqual(['A.md', 'a.md'])
  })

  it('counts a decomposed letter once when it picks the note nearest the top', () => {
    const index = indexOf({ 'e\u0301e\u0301/n.md': '', 'abc/n.md': '' })
    expect(index.resolve('n')).toBe('e\u0301e\u0301/n.md')
  })
})

describe('a note whose parse throws', () => {
  afterEach(() => void vi.restoreAllMocks())

  it('has no links, leaves every other note whole and is logged by its length alone', () => {
    const real = MarkdownParser.prototype.createParse
    vi.spyOn(MarkdownParser.prototype, 'createParse').mockImplementation(function (this: MarkdownParser, input, ...rest) {
      if (input.read(0, 4) === 'deep') throw new RangeError('Maximum call stack size exceeded in secret')
      return real.call(this, input, ...rest)
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const index = indexOf({ 'n.md': '[a](a.md)', 'a.md': '[n](n.md)', 'hostile.md': 'deep [a](a.md) [[a]]' })
    expect(index.outgoing('hostile.md')).toEqual([])
    expect(index.backlinks('a.md')).toEqual(['n.md'])
    expect(index.backlinks('n.md')).toEqual(['a.md'])
    expect(index.paths()).toContain('hostile.md')
    expect(logged.mock.calls).toEqual([['links: the links of a note of 20 characters could not be read, RangeError']])
  })

  // Emphasis nested 20,000 deep overflowed the stack as Lezer wrote its tree
  it('is none of emphasis nested deep', () => {
    expect(markdownLinks(`${'*a '.repeat(20_000)}${'a* '.repeat(20_000)}\n\n[z](z.md)`)).toEqual(['z.md'])
  })
})

describe('notes naming the old name of a moved note', () => {
  // The index as the worker moves a note in it: gone from its old path, then read at the new one, then told of the move
  function move(index: LinkIndex, from: string, to: string, text = ''): void {
    index.remove(from)
    index.set(to, text)
    index.moved(from, to)
  }

  it('lists the notes whose wikilink or Markdown link names it, until they name it no more', () => {
    const index = indexOf({ 'a.md': '', 'x/w.md': '[[A]]', 'x/m.md': '[a](../a.md)', 'x/r.md': '[r]\n\n[r]: /a', 'o.md': '[[other]]' })
    move(index, 'a.md', 'b.md')
    expect(index.oldNames('b.md')).toEqual({ names: ['a.md'], notes: ['x/m.md', 'x/r.md', 'x/w.md'] })
    expect(index.backlinks('b.md')).toEqual([])
    index.set('x/w.md', '[[b]]')
    expect(index.oldNames('b.md').notes).toEqual(['x/m.md', 'x/r.md'])
    expect(index.oldNames('o.md')).toEqual({ names: [], notes: [] })
  })

  it('leaves out a link that still leads to the note after the move', () => {
    const index = indexOf({ 'a/n.md': '', 'bare.md': '[[n]]', 'path.md': '[[a/n]]', 'b/near.md': '[n](n.md)' })
    move(index, 'a/n.md', 'b/n.md')
    expect(index.backlinks('b/n.md')).toEqual(['b/near.md', 'bare.md'])
    expect(index.oldNames('b/n.md').notes).toEqual(['path.md'])
  })

  it('leaves out every link after a change of case alone', () => {
    const index = indexOf({ 'a.md': '', 'n.md': '[[a]] [a](a.md)' })
    move(index, 'a.md', 'A.md')
    expect(index.oldNames('A.md').notes).toEqual([])
  })

  it('lists a link that leads to another note since the move', () => {
    const index = indexOf({ 'a.md': '', 'deep/a.md': '', 'n.md': '[[a]]' })
    move(index, 'a.md', 'b.md')
    expect(index.outgoing('n.md')).toEqual([{ target: 'a', path: 'deep/a.md' }])
    expect(index.oldNames('b.md').notes).toEqual(['n.md'])
  })

  it("lists the moved note's own link to itself, read from its old folder too", () => {
    const text = '[[a]] [self](a.md)'
    const index = indexOf({ 'x/a.md': text })
    move(index, 'x/a.md', 'y/b.md', text)
    expect(index.oldNames('y/b.md').notes).toEqual(['y/b.md'])
    index.set('y/b.md', '[self](a.md)')
    expect(index.oldNames('y/b.md').notes).toEqual(['y/b.md'])
  })

  it('follows a note moved again and drops the names of one moved back', () => {
    const index = indexOf({ 'a.md': '', 'n.md': '[[a]]', 'm.md': '[[b]]' })
    move(index, 'a.md', 'b.md')
    move(index, 'b.md', 'c.md')
    expect(index.oldNames('c.md')).toEqual({ names: ['a.md', 'b.md'], notes: ['m.md', 'n.md'] })
    expect(index.oldNames('b.md').notes).toEqual([])
    move(index, 'c.md', 'a.md')
    expect(index.oldNames('a.md')).toEqual({ names: ['b.md'], notes: ['m.md'] })
  })

  it(`keeps the last ${MAX_OLD} old names in all`, () => {
    const index = indexOf({ '0.md': '', 'n.md': Array.from({ length: 5 }, (_, at) => `[[${at}]]`).join(' '), 'x.md': '', 'm.md': '[[x]]' })
    move(index, 'x.md', 'y.md')
    for (let at = 0; at < MAX_OLD; at++) move(index, `${at}.md`, `${at + 1}.md`)
    expect(index.oldNames(`${MAX_OLD}.md`).names).toEqual(['0.md', '1.md', '2.md', '3.md', '4.md'])
    expect(index.oldNames('y.md').names).toEqual([])
    move(index, `${MAX_OLD}.md`, 'end.md')
    expect(index.oldNames('end.md').names).toEqual(['1.md', '2.md', '3.md', '4.md'])
  })

  it('knows no old name of a note removed', () => {
    const index = indexOf({ 'a.md': '', 'n.md': '[[a]]' })
    move(index, 'a.md', 'b.md')
    index.remove('b.md')
    expect(index.oldNames('b.md')).toEqual({ names: [], notes: [] })
  })

  it('lists a link by the end of the old path and one by a name nearer the top than the note it leads to now', () => {
    const index = indexOf({ 'x/y/a.md': '', 'deep/deep/deep/y/a.md': '', 'w.md': '[[y/a]]', 'o.md': '[[z/a]]' })
    move(index, 'x/y/a.md', 'b.md')
    expect(index.outgoing('w.md')[0]!.path).toBe('deep/deep/deep/y/a.md')
    expect(index.oldNames('b.md').notes).toEqual(['w.md'])
  })

  // 25 moves of one note among 2000 took a draw to 0.56 s, as each old path built a resolver of its own
  it('answers for a note moved many times among 2000 in the time of a draw', () => {
    const index = new LinkIndex()
    for (let at = 0; at < 2000; at++) index.set(`f${at % 40}/n${at}.md`, `${Array.from({ length: 20 }, (_, link) => `[[n${at * 7 + link}]]`).join(' ')} [[f0/hub]]`)
    index.set('f0/hub.md', '')
    let from = 'f0/hub.md'
    for (let at = 0; at < 25; at++) {
      move(index, from, `f${at % 40}/hub${at}.md`)
      from = `f${at % 40}/hub${at}.md`
    }
    index.backlinks(from)
    const at = performance.now()
    expect(index.oldNames(from).notes).toHaveLength(2000)
    expect(performance.now() - at).toBeLessThan(250)
  })

  it('keeps the notes that named it once another note is at the old path and takes no later one', () => {
    const index = indexOf({ 'a.md': '', 'n.md': '[[a]]' })
    move(index, 'a.md', 'b.md')
    index.set('a.md', 'another')
    index.set('later.md', '[[a]]')
    expect(index.oldNames('b.md').notes).toEqual(['n.md'])
    expect(index.backlinks('a.md')).toEqual(['later.md', 'n.md'])
    index.set('n.md', '')
    expect(index.oldNames('b.md').notes).toEqual([])
  })

  it('keeps the notes that named it when another note is at the old path before the move is told', () => {
    const index = indexOf({ 'a.md': 'another', 'n.md': '[[a]]', 'b.md': '' })
    index.moved('a.md', 'b.md')
    index.set('later.md', '[[a]]')
    expect(index.oldNames('b.md').notes).toEqual(['n.md'])
  })

  it('keeps no old name for another note made where the moved one was', () => {
    const index = indexOf({ 'a.md': '', 'n.md': '[[a]]' })
    move(index, 'a.md', 'b.md')
    index.remove('b.md')
    index.set('b.md', 'another')
    expect(index.oldNames('b.md')).toEqual({ names: [], notes: [] })
  })

  it('lists nothing for a note gone and another come with no move told', () => {
    const index = indexOf({ 'a.md': 'same', 'n.md': '[[a]]' })
    index.remove('a.md')
    index.set('b.md', 'same')
    expect(index.oldNames('b.md')).toEqual({ names: [], notes: [] })
  })
})
