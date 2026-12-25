import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { emptied, toggle } from '../src/format.ts'
import { hiddenMarks, markdownSupport, type Mark } from '../src/marks.ts'

// The most a crafted note may take to parse and mark. Far over what each takes, up to 2 s here, and under what the parser took
// before the limits, so a slow runner passes and a limit taken out fails
const CRAFTED_MS = 10_000
const LENGTH = 200_000
// The most a format key may take over one line of LENGTH, far over what it takes and under the 20 s and more it took
const KEY_MS = 5_000
// Long enough that a limit taken out fails on the time it took and not on vitest's own
const CASE_MS = 300_000

const filled = (unit: string) => unit.repeat(LENGTH / unit.length)

function marksOf(text: string): Mark[] {
  const state = EditorState.create({ doc: text, extensions: [markdownSupport()] })
  expect(ensureSyntaxTree(state, text.length, CRAFTED_MS)?.length).toBe(text.length)
  return hiddenMarks(state, [{ from: 0, to: text.length }], ({ name, from }) => `${name}${from}`).flatMap(({ marks }) => marks)
}

const links = (text: string) => marksOf(text).filter(mark => mark.kind === 'mark' && mark.style === 'link').length

describe('the limits on what a note may cost', () => {
  it.each([
    ['lists nested on a line', `${filled('- ')}a`],
    ['links never closed', filled('[a](')],
    ['brackets that close nothing', filled('*]')],
    ['spaces ending a paragraph', `a${filled(' ')}`],
    ['a definition whose title never closes', `[a]: b "${filled('a\n')}`],
    ['stars nested deep', `${filled('*')}a${filled('*')}`],
    ['spaces inside a heading', `# a${filled(' ')}b`],
    ['images nested deep', `${'!['.repeat(20_000)}a${'](b)'.repeat(20_000)}`],
  ])('mark a crafted note of %s in time', (_name, text) => {
    const start = performance.now()
    marksOf(text)
    expect(performance.now() - start).toBeLessThan(CRAFTED_MS)
  }, CASE_MS)

  it.each([
    ['one alias of code runs', `[[b|${filled('`a')}]]`],
    ['more code runs than one call takes', '`a` '.repeat(250_000)],
    ['code runs in nested images', `${'!['.repeat(1000)}${filled('`a` ')}${'](b)'.repeat(1000)}`],
  ])('leave a format key over a crafted line of %s quick', (_name, text) => {
    const state = EditorState.create({ doc: text, extensions: [markdownSupport()] })
    expect(ensureSyntaxTree(state, text.length, CRAFTED_MS)?.length).toBe(text.length)
    const start = performance.now()
    const made = toggle(state, 'code', { anchor: 0, head: text.length })
    // The key's own edit comes back as a change to look for emptied runs in
    expect(emptied(state, made!.changes)).toBeNull()
    expect(performance.now() - start).toBeLessThan(KEY_MS)
  }, CASE_MS)

  it('leave a change that empties every run of a long line quick', () => {
    const text = filled('`a` ')
    const state = EditorState.create({ doc: text, extensions: [markdownSupport()] })
    expect(ensureSyntaxTree(state, text.length, CRAFTED_MS)?.length).toBe(text.length)
    const changes = state.changes(Array.from({ length: text.length / 4 }, (_, i) => ({ from: i * 4 + 1, to: i * 4 + 2 })))
    const start = performance.now()
    expect(emptied(state, changes)?.newLength).toBe(text.length / 4)
    expect(performance.now() - start).toBeLessThan(KEY_MS)
  }, CASE_MS)

  it('leave every wikilink, footnote and link of a long paragraph read', () => {
    const many = 1500
    expect(links('[[a]] '.repeat(many))).toBe(many)
    expect(links(`${'[^a] '.repeat(many)}[b](c)`)).toBe(1)
    expect(links(`${'[[a|*b*]] '.repeat(many)}[b](c)`)).toBe(many + 1)
  })

  it('hide an anchor with the spaces around it at a heading\'s end alone', () => {
    const hidden = (text: string) => marksOf(text).filter(mark => mark.kind === 'hide').map(({ from, to }) => text.slice(from, to)).sort()
    expect(hidden('# a  {#b-1}')).toEqual(['  {#b-1}', '# '])
    expect(hidden('# a {#b} c')).toEqual(['# '])
    expect(hidden('# a {{#b}')).toEqual(['# ', '{#b}'])
  })
})
