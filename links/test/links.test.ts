import { describe, expect, it } from 'vitest'
import { LinkIndex, MAX_LINKS, wikilinks } from '../src/links.ts'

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
