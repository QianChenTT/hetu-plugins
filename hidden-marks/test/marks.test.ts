import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { noteParser, taskAt } from '../../hetu/core/frontend/editor/markdown.ts'
import { MAX_TABLE_CELLS, tablesOf } from '../../hetu/core/frontend/editor/table.ts'
import { type ElementKind, hiddenMarks, keepNearest, markdownSupport, type Mark } from '../src/marks.ts'

// Each element's group named by its node and where it starts, as these notes keep them apart
const byStart = (element: { name: string, from: number }) => `g${element.from}${element.name}`

function stateOf(text: string): EditorState {
  return EditorState.create({ doc: text, extensions: [markdownSupport()] })
}

function marksOf(text: string): Mark[] {
  const state = stateOf(text)
  const marks = hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart).flatMap(element => element.marks)
  expect(state.doc.toString()).toBe(text)
  return marks
}

const sorted = (marks: Mark[]) => [...marks].sort((a, b) => a.from - b.from || a.kind.localeCompare(b.kind))
const hides = (marks: Mark[]) => marks.filter(mark => mark.kind === 'hide')

describe('hidden marks', () => {
  it('makes bold text strong and hides its markers', () => {
    expect(sorted(marksOf('**bold**'))).toEqual([
      { kind: 'hide', from: 0, to: 2, group: 'g0StrongEmphasis', edge: 'open' },
      { kind: 'mark', from: 0, to: 8, style: 'strong' },
      { kind: 'hide', from: 6, to: 8, group: 'g0StrongEmphasis', edge: 'close' },
    ])
  })

  it('styles a heading line and hides its marker with the space after it', () => {
    expect(sorted(marksOf('# Title'))).toEqual([
      { kind: 'hide', from: 0, to: 2, group: 'g0ATXHeading1', edge: 'open' },
      { kind: 'line', from: 0, style: 'h1', group: 'g0ATXHeading1' },
    ])
  })

  it('draws a bullet in place of a list marker', () => {
    expect(marksOf('- item')).toEqual([{ kind: 'widget', from: 0, to: 1, text: '•', group: 'g0ListItem' }])
  })

  it('draws a rule as a line style and hides its dashes', () => {
    expect(sorted(marksOf('---'))).toEqual([
      { kind: 'hide', from: 0, to: 3, group: 'g0HorizontalRule' },
      { kind: 'line', from: 0, style: 'rule', group: 'g0HorizontalRule' },
    ])
  })

  it('highlights ==text== and hides its markers', () => {
    expect(sorted(marksOf('==hi=='))).toEqual([
      { kind: 'hide', from: 0, to: 2, group: 'g0Highlight', edge: 'open' },
      { kind: 'mark', from: 0, to: 6, style: 'highlight' },
      { kind: 'hide', from: 4, to: 6, group: 'g0Highlight', edge: 'close' },
    ])
  })

  it('leaves a single = as text', () => {
    expect(marksOf('a = b')).toEqual([])
  })

  it('hides only the backslash of an escape', () => {
    expect(marksOf('\\*x')).toEqual([{ kind: 'hide', from: 0, to: 1, group: 'g0Escape', edge: 'open' }])
  })

  it('hides a quote marker and styles the line', () => {
    expect(sorted(marksOf('> said'))).toEqual([
      { kind: 'hide', from: 0, to: 2, group: 'g0Blockquote', edge: 'open' },
      { kind: 'line', from: 0, style: 'quote', group: 'g0Blockquote' },
    ])
  })

  it('styles each line of a fenced block and hides the fences', () => {
    const marks = marksOf('```\ncode\n```')
    expect(marks.filter(m => m.kind === 'line').map(m => m.from)).toEqual([0, 4, 9])
    expect(hides(marks)).toEqual([
      { kind: 'hide', from: 0, to: 3, group: 'g0FencedCode', edge: 'open' },
      { kind: 'hide', from: 9, to: 12, group: 'g0FencedCode', edge: 'close' },
    ])
  })

  it('hides a link target and styles its text', () => {
    const marks = marksOf('[a](https://x.example)')
    expect(marks).toContainEqual({ kind: 'mark', from: 0, to: 22, style: 'link' })
    expect(marks).toContainEqual({ kind: 'hide', from: 4, to: 21, group: 'g0Link', edge: 'close' })
  })

  it('looks only inside the ranges it is given', () => {
    const state = stateOf('**a**\n\n**b**')
    const marks = hiddenMarks(state, [{ from: 7, to: 12 }], byStart).flatMap(element => element.marks)
    expect(marks.every(m => m.from >= 7)).toBe(true)
    expect(marks).toContainEqual({ kind: 'mark', from: 7, to: 12, style: 'strong' })
  })
})

describe("an element's markers", () => {
  it('share one group per element, each run apart from the next', () => {
    const groups = hides(marksOf('**a** and *b*')).map(mark => mark.kind === 'hide' && mark.group)
    expect(groups).toEqual(['g0StrongEmphasis', 'g0StrongEmphasis', 'g10Emphasis', 'g10Emphasis'])
  })

  it("open with a link's bracket and close with the rest of it, its URL included", () => {
    expect(hides(marksOf('[a](u)'))).toEqual([
      { kind: 'hide', from: 0, to: 1, group: 'g0Link', edge: 'open' },
      { kind: 'hide', from: 2, to: 3, group: 'g0Link', edge: 'close' },
      { kind: 'hide', from: 3, to: 4, group: 'g0Link', edge: 'close' },
      { kind: 'hide', from: 4, to: 5, group: 'g0Link', edge: 'close' },
      { kind: 'hide', from: 5, to: 6, group: 'g0Link', edge: 'close' },
    ])
  })

  it("open a heading with its #'s and close it with the #'s that end it", () => {
    expect(hides(marksOf('## T ##'))).toEqual([
      { kind: 'hide', from: 0, to: 3, group: 'g0ATXHeading2', edge: 'open' },
      { kind: 'hide', from: 4, to: 7, group: 'g0ATXHeading2', edge: 'close' },
    ])
  })

  it("open a fenced block with its fence and its language's name", () => {
    expect(hides(marksOf('```js\ncode\n```'))).toEqual([
      { kind: 'hide', from: 0, to: 3, group: 'g0FencedCode', edge: 'open' },
      { kind: 'hide', from: 3, to: 5, group: 'g0FencedCode', edge: 'open' },
      { kind: 'hide', from: 11, to: 14, group: 'g0FencedCode', edge: 'close' },
    ])
  })

  it("open each line of a quote in the quote's one group, a quote inside it in its own", () => {
    expect(hides(marksOf('> a\n> b\n> > c'))).toEqual([
      { kind: 'hide', from: 0, to: 2, group: 'g0Blockquote', edge: 'open' },
      { kind: 'hide', from: 4, to: 6, group: 'g0Blockquote', edge: 'open' },
      { kind: 'hide', from: 8, to: 10, group: 'g0Blockquote', edge: 'open' },
      { kind: 'hide', from: 10, to: 12, group: 'g10Blockquote', edge: 'open' },
    ])
  })

  it("share their group with the element's line styles, so an Alt+click on a heading's or a block's text shows them", () => {
    const groups = (text: string) => new Set(marksOf(text).map(mark => mark.kind !== 'task' && mark.kind !== 'table' && mark.kind !== 'image' && mark.group))
    expect(groups('## T ##')).toEqual(new Set(['g0ATXHeading2']))
    expect(groups('T\n=')).toEqual(new Set(['g0SetextHeading1']))
    expect(groups('```\ncode\n```')).toEqual(new Set(['g0FencedCode']))
  })

  it('are named once per element, with the node it is and where it starts', () => {
    const seen: { name: string, from: number }[] = []
    hiddenMarks(stateOf('**a** [b](c)'), [{ from: 0, to: 12 }], element => {
      seen.push({ name: element.name, from: element.from })
      return byStart(element)
    })
    expect(seen).toEqual([{ name: 'StrongEmphasis', from: 0 }, { name: 'Link', from: 6 }])
  })
})

describe('a line its opening markers alone would hide whole', () => {
  type Asked = { name: string, from: number, to: number, end: number, ownLine: boolean }
  // The marks with the elements and lines named waiting, each one asked about kept in asked
  const waitingOf = (text: string, waiting: (asked: Asked) => boolean) => {
    const state = stateOf(text)
    const asked: Asked[] = []
    const marks = hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart, new Set(), (element, end, ownLine) => {
      asked.push({ ...element, end, ownLine })
      return waiting({ ...element, end, ownLine })
    }).flatMap(element => element.marks)
    return { marks, asked }
  }
  const spans = (marks: Mark[]) => hides(marks).map(mark => [mark.from, mark.to])

  it.each([
    ['an empty quote', '> ', 'quote'],
    ['an empty quote inside a quote', '> > ', 'quote'],
  ])('shows them while the line waits and hides them whole once it no longer does, its line styles kept: %s', (_case, text, style) => {
    const { marks, asked } = waitingOf(text, () => true)
    expect(hides(marks)).toEqual([])
    expect(marks.some(mark => mark.kind === 'line' && mark.style === style)).toBe(true)
    expect(asked).toEqual([{ name: 'LoneOpeners', from: 0, to: text.length, end: text.length, ownLine: true }])
    const left = marksOf(text)
    expect(spans(left).at(-1)?.[1]).toBe(text.length)
    expect(left.some(mark => mark.kind === 'line' && mark.style === style)).toBe(true)
  })

  it.each([
    ['an empty heading', '## '],
    ['an empty heading with no space', '##'],
    ['a level 1 heading', '# '],
    ['a level 6 heading', '###### '],
    ['an empty heading with a closer', '## ##'],
    ['an empty heading with a longer closer', '# ###'],
    ['an empty heading with an anchor', '## {#id}'],
    ['an empty heading with an anchor and more spaces', '##   {#id}'],
  ])('shows a line holding only the markers of %s whether or not it waits, asking nothing, its line style kept', (_case, text) => {
    for (const waiting of [true, false]) {
      const { marks, asked } = waitingOf(`abc\n\n${text}\n\ndef`, () => waiting)
      expect([hides(marks), asked]).toEqual([[], []])
      expect(marks.some(mark => mark.kind === 'line')).toBe(true)
    }
  })

  it("shows an empty heading in a quote: the quote's marker too while it waits, the heading's alone once it no longer does", () => {
    expect(spans(waitingOf('> ## ', () => true).marks)).toEqual([])
    expect(spans(waitingOf('> ## ', () => false).marks)).toEqual([[0, 2]])
    expect(spans(waitingOf('> ## ##', () => false).marks)).toEqual([[0, 2]])
  })

  it('hides them once text follows them, asking nothing', () => {
    expect(spans(marksOf('## x ##')).flat()).toEqual([0, 3, 4, 7])
    for (const text of ['## x', '> > x', '> ## x']) expect(waitingOf(text, () => true).asked).toEqual([])
    expect(hides(marksOf('## x'))).toEqual([{ kind: 'hide', from: 0, to: 3, group: 'g0ATXHeading2', edge: 'open' }])
    expect(spans(marksOf('> > x'))).toEqual([[0, 2], [2, 4]])
    expect(hides(marksOf('> ## x')).map(mark => [mark.from, mark.to, mark.kind === 'hide' && mark.edge])).toEqual([[0, 2, 'open'], [2, 5, 'open']])
  })

  // D-301, answer 3: syntax hidden again when the cursor leaves
  it("shows only that line's marker while it waits, the quote's other lines hidden, and hides it when it doesn't", () => {
    const text = '> a\n>\n> b'
    const { marks, asked } = waitingOf(text, () => true)
    expect(spans(marks)).toEqual([[0, 2], [6, 8]])
    expect(asked).toEqual([{ name: 'LoneOpeners', from: 4, to: 5, end: 5, ownLine: true }])
    expect(spans(marksOf(text))).toEqual([[0, 2], [4, 5], [6, 8]])
  })

  it('shows a rule while it waits and hides it whole when it does not', () => {
    const { marks, asked } = waitingOf('abc\n\n***', one => one.name === 'HorizontalRule')
    // Asked once for its marker and once for its line style
    expect(new Set(asked.map(one => JSON.stringify(one)))).toEqual(new Set([JSON.stringify({ name: 'HorizontalRule', from: 5, to: 8, end: 8, ownLine: false })]))
    expect(marks.filter(mark => mark.kind === 'hide' || mark.kind === 'line')).toEqual([])
    expect(sorted(marksOf('abc\n\n***')).filter(mark => mark.kind !== 'mark')).toEqual([
      { kind: 'hide', from: 5, to: 8, group: 'g5HorizontalRule' },
      { kind: 'line', from: 5, style: 'rule', group: 'g5HorizontalRule' },
    ])
  })

  it('leaves the lines markers stand for hidden: a rule, a fence and a setext underline', () => {
    expect(spans(marksOf('---'))).toEqual([[0, 3]])
    expect(spans(marksOf('```\ncode\n```'))).toEqual([[0, 3], [9, 12]])
    expect(spans(marksOf('T\n='))).toEqual([[2, 3]])
    expect(spans(marksOf('> ---'))).toEqual([[0, 2], [2, 5]])
  })
})

describe('a fenced block reaching past the ranges', () => {
  it('styles only its lines inside them', () => {
    const text = `\`\`\`\n${Array.from({ length: 100 }, (_, n) => `line ${n}`).join('\n')}\n\`\`\``
    const state = stateOf(text)
    const at = state.doc.line(50)
    const marks = hiddenMarks(state, [{ from: at.from, to: at.to }], byStart).flatMap(element => element.marks)
    expect(marks.filter(m => m.kind === 'line').map(m => m.from)).toEqual([at.from])
  })
})

describe('a task', () => {
  const tasks = (text: string) => marksOf(text).flatMap(mark => (mark.kind === 'task' ? [text.slice(mark.from, mark.to)] : []))
  // The tasks hetu's own parse finds at any place in the text
  function hetus(text: string): string[] {
    const { doc } = stateOf(text)
    const tree = noteParser.parse(text)
    return Array.from({ length: text.length }, (_, from) => taskAt(tree, doc, from)).flatMap(task => (task === null ? [] : [text.slice(task.from, task.to)]))
  }

  it('is marked from its list marker through the space after its box and loses its bullet', () => {
    expect(marksOf('- [ ] a')).toEqual([{ kind: 'task', from: 0, to: 6 }])
    expect(marksOf('1. [X] a')).toEqual([{ kind: 'task', from: 0, to: 7 }])
  })

  it.each<[string, string, string[]]>([
    ['each bullet and number', '- [ ] a\n* [x] b\n+ [X] c\n\n1. [ ] d\n\n2) [x] e', ['- [ ] ', '* [x] ', '+ [X] ', '1. [ ] ', '2) [x] ']],
    ['a tab after the box and another before it', '-\t[ ]\ta', ['-\t[ ]\t']],
    ['two spaces on either side, the second after it left out', '-  [ ]  a', ['-  [ ] ']],
    ['one in a list, a number and a quote', '- a\n  - [ ] b\n1. - [x] c\n\n> - [ ] d', ['- [ ] ', '- [x] ', '- [ ] ']],
    ['one with nothing after it', '- [ ] ', ['- [ ] ']],
    ['one before formatted text, a link and a code run', '- [ ] **b**\n- [x] [l](u)\n- [ ] `c`', ['- [ ] ', '- [x] ', '- [ ] ']],
    ['one after frontmatter', '---\n- [ ] a\n---\n- [x] b', ['- [x] ']],
    ['a box with no space after it', '- [ ]a\n- [x]\n- [ ](u)', []],
    ['a box of more or another character', '- [] a\n- [  ] b\n- [y] c\n- [-] d', []],
    ['a box on the line after its bullet', '-\n  [ ] a', []],
    ['a box in a later paragraph of its item', '- a\n\n  [ ] b', []],
    ['a box with no list', '[ ] a\n\ntext - [ ] b', []],
    ['one in a fence, indented code, inline code and a comment', '```\n- [ ] a\n```\n\n    - [ ] b\n\n`- [ ] c`\n\n<!--\n- [ ] d\n-->', []],
    ['one escaped', '\\- [ ] a\n\n- \\[ ] b', []],
    ['one at a number too long', '1234567890. [ ] a', []],
    ['one made a heading', '- [ ] a\n  ---', []],
  ])('is marked exactly where hetu finds one: %s', (_, text, wanted) => {
    expect(hetus(text)).toEqual(wanted)
    expect(tasks(text)).toEqual(wanted)
  })

  it('is marked where the editor counts it in a note with CRLF line ends', () => {
    const state = stateOf('a\r\n\r\n- [ ] b')
    expect(hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart).flatMap(element => element.marks)).toEqual([{ kind: 'task', from: 3, to: 9 }])
  })

  it('has nothing hidden and no widget over its marker and box, the rest of its line marked as before', () => {
    expect(marksOf('> - [ ] **b**')).toEqual([
      { kind: 'hide', from: 0, to: 2, group: 'g0Blockquote', edge: 'open' },
      { kind: 'line', from: 0, style: 'quote', group: 'g0Blockquote' },
      { kind: 'task', from: 2, to: 8 },
      { kind: 'mark', from: 8, to: 13, style: 'strong' },
      { kind: 'hide', from: 8, to: 10, group: 'g8StrongEmphasis', edge: 'open' },
      { kind: 'hide', from: 11, to: 13, group: 'g8StrongEmphasis', edge: 'close' },
    ])
  })

  it('leaves the bullet of an item around it and of one whose box hetu takes for none', () => {
    expect(marksOf('-\n  [ ] a')).toEqual([{ kind: 'widget', from: 0, to: 1, text: '•', group: 'g0ListItem' }])
    expect(marksOf('- - [ ] b')).toEqual([{ kind: 'widget', from: 0, to: 1, text: '•', group: 'g0ListItem' }, { kind: 'task', from: 2, to: 8 }])
  })

  it('shows its markdown while bullets are unticked', () => {
    const state = stateOf('- [ ] a\n1. [x] b')
    expect(hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart, new Set(['bullet']))).toEqual([])
  })
})

describe('a table', () => {
  const tables = (marks: readonly Mark[]) => marks.flatMap(mark => (mark.kind === 'table' ? [{ from: mark.from, to: mark.to }] : []))
  // The tables hetu draws for the marks given
  const drawn = (text: string, marks: readonly Mark[]) => tablesOf(marks, stateOf(text).doc, noteParser.parse(text)).map(({ from, to }) => ({ from, to }))
  // The tables hetu's own parse finds and draws
  function hetus(text: string): { from: number, to: number }[] {
    const every: Mark[] = []
    noteParser.parse(text).iterate({ enter: ({ name, from, to }) => void (name === 'Table' && every.push({ kind: 'table', from, to })) })
    return drawn(text, every)
  }
  const TABLE = '| a | b |\n| - | - |\n| 1 | 2 |'
  const inside = (before: string, table = TABLE) => table.replaceAll('\n', `\n${before}`)
  const marksShowing = (text: string, shown: ElementKind[]) => {
    const state = stateOf(text)
    return hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart, new Set(shown)).flatMap(element => element.marks)
  }
  const RICH = '| **a** | *b* `c` |\n| - | - |\n| [[d\\|e]] ==f== ~~g~~ [^1] | [h](u) ![i](j) <https://k.example> \\* [l] |'

  it('is marked from its first row to its last', () => {
    expect(marksOf(`x\n\n${TABLE}\n\ny`)).toEqual([{ kind: 'table', from: 3, to: 3 + TABLE.length }])
  })

  it.each<[string, string, string[]]>([
    ['two with text between', `${TABLE}\n\ntext\n\n| c |\n|:-:|`, [TABLE, '| c |\n|:-:|']],
    ['one with no pipes at its edges', 'a | b\n-|-\n1 | 2', ['a | b\n-|-\n1 | 2']],
    ['one right after a paragraph and one indented', `text\n${TABLE}\n\n  ${TABLE}`, [TABLE, TABLE]],
    ['rows short and long, escaped pipes and empty cells', '| a | b |\n| - | - |\n| 1\n| 1 | 2 | 3 |\n|\\||  |', ['| a | b |\n| - | - |\n| 1\n| 1 | 2 | 3 |\n|\\||  |']],
    ['one in a quote', `> ${inside('> ')}`, [inside('> ')]],
    ['one in a quote in a quote', `> > ${inside('> > ')}`, [inside('> > ')]],
    ['one in a quote whose last row has no marker', '> | a |\n> | - |\n| 1 |', ['| a |\n> | - |\n| 1 |']],
    ['one in a callout', `> [!tip] Title\n>\n> ${inside('> ')}`, [inside('> ')]],
    ["one right after an alert's marker", `> [!NOTE]\n> ${inside('> ')}`, [inside('> ')]],
    ["one whose first row reads as a callout's", '> [!tip] a | b\n> |-|-|\n> 1 | 2', ['[!tip] a | b\n> |-|-|\n> 1 | 2']],
    ['one in a list and one in a number', `- ${inside('  ')}\n\n1. x\n\n   ${inside('   ')}`, [inside('  '), inside('   ')]],
    ['one in a quote in a list', `- > ${inside('  > ')}`, [inside('  > ')]],
    ['one in a list in a quote', `> - ${inside('>   ')}`, [inside('>   ')]],
    ['one after frontmatter and none in it', `---\n${TABLE}\n---\n${TABLE}`, [TABLE]],
    ['one of every run, wikilinks and footnotes', RICH, [RICH]],
    ['a header with no delimiter row or one of other columns', '| a | b |\n\n| a | b |\n| - |', []],
    ['one in a fence, indented code and a comment', `\`\`\`\n${TABLE}\n\`\`\`\n\n    ${inside('    ')}\n\n<!--\n${TABLE}\n-->`, []],
  ])('is marked exactly where hetu finds one: %s', (_, text, wanted) => {
    const found = hetus(text)
    expect(found.map(({ from, to }) => text.slice(from, to))).toEqual(wanted)
    expect(tables(marksOf(text))).toEqual(found)
    expect(drawn(text, marksOf(text))).toEqual(found)
  })

  it('is marked where the editor counts it in a note with CRLF line ends', () => {
    const state = stateOf(`x\r\n\r\n${TABLE.replaceAll('\n', '\r\n')}`)
    expect(hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart).flatMap(element => element.marks)).toEqual([{ kind: 'table', from: 3, to: 3 + TABLE.length }])
  })

  it('has nothing hidden and nothing styled in it, the text around it marked as before', () => {
    const marks = marksOf(`**m**\n\n${RICH}\n\n[l]: u`)
    expect(marks.filter(mark => mark.kind === 'table')).toEqual([{ kind: 'table', from: 7, to: 7 + RICH.length }])
    expect(marks.filter(mark => mark.kind !== 'table' && mark.from >= 7 && mark.from < 7 + RICH.length)).toEqual([])
    expect(marks).toContainEqual({ kind: 'mark', from: 0, to: 5, style: 'strong' })
  })

  it.each([
    ['a quote', '> ', [0, 12, 24], TABLE],
    ['a quote whose first row reads as a callout', '> ', [0, 17, 25], '[!tip] a | b |\n|-|-|\n| 1 |'],
  ])("keeps %s's markers hidden and the style of its lines on each row", (_, before, starts, table) => {
    expect(marksOf(before + inside(before, table)).filter(mark => mark.kind !== 'table')).toEqual(starts.flatMap((from): Mark[] => [
      { kind: 'hide', from, to: from + 2, group: 'g0Blockquote', edge: 'open' },
      { kind: 'line', from, style: 'quote', group: 'g0Blockquote' },
    ]))
  })

  it('is not marked in a quote while quotes are unticked, its runs drawn as before', () => {
    const text = '> | **a** |\n> | - |'
    expect(marksShowing(text, ['quote'])).toContainEqual({ kind: 'mark', from: 4, to: 9, style: 'strong' })
    expect(tables(marksShowing(text, ['quote']))).toEqual([])
    expect(tables(marksShowing(`> - ${inside('>   ')}`, ['quote']))).toEqual([])
  })

  it('is marked while any other kind is unticked', () => {
    const text = '> | **a** |\n> | - |'
    expect(tables(marksShowing(text, ['bold', 'bullet', 'link']))).toEqual([{ from: 2, to: text.length }])
    expect(tables(marksShowing(`- ${inside('  ')}`, ['bullet', 'quote']))).toHaveLength(1)
  })

  it('is marked once and whole from any part of it in the ranges', () => {
    const text = `x\n\n${TABLE}\n${'| 3 | 4 |\n'.repeat(50)}\ny`
    const state = stateOf(text)
    const from = text.indexOf('| 3')
    const marks = hiddenMarks(state, [{ from, to: from + 20 }], byStart).flatMap(element => element.marks)
    expect(marks).toEqual([{ kind: 'table', from: 3, to: text.length - 3 }])
  })

  it("is marked past hetu's caps, where hetu keeps the Markdown", () => {
    const text = `x\n\n| a |\n| - |\n${'| **b** |\n'.repeat(MAX_TABLE_CELLS)}`
    expect(marksOf(text)).toEqual([{ kind: 'table', from: 3, to: text.length - 1 }])
    expect(drawn(text, marksOf(text))).toEqual([])
  })

  it.each([
    ['5,000 cells', `x\n\n| a | b | c | d | e |\n|---|---|---|---|---|\n${'| **f** | g | `h` | i | j |\n'.repeat(999)}`, 1],
    ['three rows, ten of them', `x\n\n${`${TABLE}\n\ntext\n\n`.repeat(10)}`, 10],
  ])('costs little on each key with one of %s', (_, text, count) => {
    let state = stateOf(text)
    const took: number[] = []
    for (let n = 0; n < 15; n++) {
      state = state.update({ changes: { from: 1, insert: 'x' } }).state
      ensureSyntaxTree(state, state.doc.length, 1000)
      const from = performance.now()
      const marks = hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart).flatMap(element => element.marks)
      took.push(performance.now() - from)
      expect(marks.map(mark => mark.kind)).toEqual(Array.from({ length: count }, () => 'table'))
    }
    expect(took.sort((a, b) => a - b)[7]).toBeLessThan(10)
  })
})

describe('the marks kept under a cap', () => {
  // A line of bold for each of count lines: three marks a line
  const bold = (count: number) => stateOf(Array.from({ length: count }, () => '**b**').join('\n'))

  it('keeps every mark under the cap', () => {
    const state = bold(10)
    const elements = hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart)
    expect(keepNearest(elements, { from: 0, to: 5 }, 100)).toHaveLength(30)
  })

  it('drops the elements farthest from the viewport whole and keeps those nearest it', () => {
    const state = bold(1000)
    const middle = state.doc.line(500)
    const elements = hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart)
    const kept = keepNearest(elements, { from: middle.from, to: middle.to }, 100)
    expect(kept.length).toBeLessThanOrEqual(100)
    expect(kept.length).toBeGreaterThan(90)
    expect(kept).toContainEqual({ kind: 'mark', from: middle.from, to: middle.to, style: 'strong' })
    const lines = kept.map(mark => state.doc.lineAt(mark.from).number)
    expect(Math.max(...lines) - Math.min(...lines)).toBeLessThan(40)
    // Each line's bold whole: its style and both its markers
    const perLine = new Map<number, number>()
    for (const line of lines) perLine.set(line, (perLine.get(line) ?? 0) + 1)
    expect([...perLine.values()].every(count => count === 3)).toBe(true)
  })

  it('passes over an element too big for the cap and keeps the smaller ones past it', () => {
    // A quote whose markers and line styles pass the cap alone, a bold on each of its lines
    const state = stateOf(Array.from({ length: 60 }, () => '> **b**').join('\n'))
    const middle = state.doc.line(30)
    const elements = hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart)
    const kept = keepNearest(elements, { from: middle.from, to: middle.to }, 100)
    expect(kept.length).toBeGreaterThan(90)
    expect(kept).toContainEqual({ kind: 'mark', from: middle.from + 2, to: middle.to, style: 'strong' })
    expect(kept.some(mark => mark.kind === 'line')).toBe(false)
  })
})

describe('an element the human chose to show', () => {
  function shownOf(text: string, kind: ElementKind): Mark[] {
    const state = stateOf(text)
    return hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart, new Set([kind])).flatMap(element => element.marks)
  }

  it('keeps its style and hides none of its markdown, other elements hidden as before', () => {
    expect(sorted(shownOf('**a** *b*', 'bold'))).toEqual([
      { kind: 'mark', from: 0, to: 5, style: 'strong' },
      { kind: 'hide', from: 6, to: 7, group: 'g6Emphasis', edge: 'open' },
      { kind: 'mark', from: 6, to: 9, style: 'em' },
      { kind: 'hide', from: 8, to: 9, group: 'g6Emphasis', edge: 'close' },
    ])
    expect(shownOf('# T', 'heading')).toEqual([{ kind: 'line', from: 0, style: 'h1', group: 'g0ATXHeading1' }])
    expect(shownOf('- item', 'bullet')).toEqual([])
    expect(hides(shownOf('[a](u) ![b](v)', 'link'))).toEqual([])
    expect(hides(shownOf('```\ncode\n```', 'fence'))).toEqual([])
  })
})

describe('a callout', () => {
  it("hides [!type] with the quote marker and the space before the title, the title kept and the line a quote", () => {
    expect(sorted(marksOf('> [!note] Title\n> body'))).toEqual([
      { kind: 'hide', from: 0, to: 10, group: 'g0Blockquote', edge: 'open' },
      { kind: 'line', from: 0, style: 'quote', group: 'g0Blockquote' },
      { kind: 'hide', from: 16, to: 18, group: 'g0Blockquote', edge: 'open' },
      { kind: 'line', from: 16, style: 'quote', group: 'g0Blockquote' },
    ])
  })

  it.each([
    ['a fold sign -', '> [!tip]- Folded', 10],
    ['a fold sign +', '> [!tip]+ Open', 10],
    ['no space after the quote marker', '>[!info] T', 9],
    ['a type with a dash', '> [!my-type] T', 13],
  ])('hides the marker whole with %s', (_case, text, to) => {
    expect(hides(marksOf(text))).toEqual([{ kind: 'hide', from: 0, to, group: 'g0Blockquote', edge: 'open' }])
  })

  it('hides only the first line\'s marker, a later [!type] left text', () => {
    const marks = hides(marksOf('> a\n> [!note] b'))
    expect(marks).toContainEqual({ kind: 'hide', from: 4, to: 6, group: 'g0Blockquote', edge: 'open' })
    expect(marks).toHaveLength(2)
  })

  it('hides the marker of a callout inside a quote in the inner quote\'s range', () => {
    expect(hides(marksOf('> > [!note] T'))).toEqual([
      { kind: 'hide', from: 0, to: 2, group: 'g0Blockquote', edge: 'open' },
      { kind: 'hide', from: 2, to: 12, group: 'g2Blockquote', edge: 'open' },
    ])
  })

  it.each([
    ['an empty type', '> [!] T'],
    ['a space in the type', '> [!a b] T'],
    ['no bang', '> [note] T'],
    ['text before it', '> x [!note] T'],
    ['a link after it', '> [!note](u) T'],
  ])('leaves a line with %s a plain quote', (_case, text) => {
    const marks = hides(marksOf(text))
    expect(marks.filter(mark => mark.group === 'g0Blockquote')).toEqual([{ kind: 'hide', from: 0, to: 2, group: 'g0Blockquote', edge: 'open' }])
  })

  it('shows its markdown while quotes are unticked, the lines still drawn as a quote', () => {
    const state = stateOf('> [!note] T')
    const marks = hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart, new Set(['quote'])).flatMap(element => element.marks)
    expect(marks).toEqual([{ kind: 'line', from: 0, style: 'quote', group: 'g0Blockquote' }])
  })
})

describe("a callout's title", () => {
  const widgets = (marks: Mark[]) => marks.filter(mark => mark.kind === 'widget')

  it('shows the type as the title in a widget over [!type] when none is written, the quote marker hidden apart', () => {
    expect(sorted(marksOf('> [!warning]\n> body')).filter(mark => mark.from < 12)).toEqual([
      { kind: 'hide', from: 0, to: 2, group: 'g0Blockquote', edge: 'open' },
      { kind: 'line', from: 0, style: 'quote', group: 'g0Blockquote' },
      { kind: 'widget', from: 2, to: 12, text: 'Warning', group: 'g0Blockquote' },
    ])
    expect(widgets(marksOf('> [!tip]- '))).toEqual([{ kind: 'widget', from: 2, to: 10, text: 'Tip', group: 'g0Blockquote' }])
  })

  it('draws no widget for a callout with a title', () => {
    expect(widgets(marksOf('> [!note] Title'))).toEqual([])
  })

  it('draws no widget for a type a widget would not draw', () => {
    expect(widgets(marksOf('> [!a​b]'))).toEqual([])
  })

  it('cuts a long type', () => {
    expect((widgets(marksOf(`> [!${'x'.repeat(100)}]`))[0] as { text: string }).text).toBe(`X${'x'.repeat(63)}`)
  })

  it('draws no widget while quotes are unticked, the marker shown', () => {
    const state = stateOf('> [!note]')
    expect(widgets(hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart, new Set(['quote'])).flatMap(element => element.marks))).toEqual([])
  })
})

// The text with every hidden range taken out, as the editor draws it, and each stretch styled as a link
function drawn(text: string): { visible: string, links: string[] } {
  const marks = marksOf(text)
  let visible = ''
  for (let at = 0; at < text.length; at++) if (!hides(marks).some(mark => mark.from <= at && at < (mark as { to: number }).to)) visible += text[at]
  return { visible, links: marks.flatMap(mark => (mark.kind === 'mark' && mark.style === 'link' ? [text.slice(mark.from, mark.to)] : [])) }
}

describe('a wikilink', () => {
  it('hides both brackets at each end as one marker and styles the whole as a link', () => {
    expect(sorted(marksOf('[[note]]'))).toEqual([
      { kind: 'hide', from: 0, to: 2, group: 'g0WikiLink', edge: 'open' },
      { kind: 'mark', from: 0, to: 8, style: 'link' },
      { kind: 'hide', from: 6, to: 8, group: 'g0WikiLink', edge: 'close' },
    ])
  })

  it('shows an alias alone, the target and its | hidden with the brackets that open it', () => {
    expect(sorted(marksOf('[[dir/note|the note]]'))).toEqual([
      { kind: 'hide', from: 0, to: 11, group: 'g0WikiLink', edge: 'open' },
      { kind: 'mark', from: 0, to: 21, style: 'link' },
      { kind: 'hide', from: 19, to: 21, group: 'g0WikiLink', edge: 'close' },
    ])
  })

  it.each([
    ['a heading', 'see [[note#part one]] now', 'see note#part one now', ['[[note#part one]]']],
    ['a second | in the alias', '[[a|b|c]]', 'b|c', ['[[a|b|c]]']],
    ['two on a line', '[[a_b]] and [[c_d|e]]', 'a_b and e', ['[[a_b]]', '[[c_d|e]]']],
    ['bold in its alias', '[[a|b **c**]]', 'b c', ['[[a|b **c**]]']],
    ['an empty alias, which would leave nothing to see', '[[a|]]', 'a|', ['[[a|]]']],
    ['an alias of spaces', '[[a| ]]', 'a| ', ['[[a| ]]']],
    ['parentheses after it', '[[a]](u)', 'a(u)', ['[[a]]']],
    ['brackets around it, which stay text', '[ask [[a|b]] about it]', '[ask b about it]', ['[[a|b]]']],
    ['bold around it inside brackets', '[x **[[a]]**]', '[x a]', ['[[a]]']],
    ['stars in its name, which show as written', '[[2026*plan*]]', '2026*plan*', ['[[2026*plan*]]']],
    ['runs in its name before an alias of spaces', '[[**a** ~~b~~| ]]', '**a** ~~b~~| ', ['[[**a** ~~b~~| ]]']],
    ['stars in its name and an alias in italic', '[[2026*plan*|the *plan*]]', 'the plan', ['[[2026*plan*|the *plan*]]']],
  ])('is drawn with %s', (_, text, visible, links) => {
    expect(drawn(text)).toEqual({ visible, links })
  })

  it('hides the | written escaped with the target and nothing of one in a table', () => {
    expect(drawn('[[a\\|b]]').visible).toBe('b')
    const table = '| t |\n|---|\n| [[a\\|b]] |'
    expect(drawn(table)).toEqual({ visible: table, links: [] })
  })

  it.each([
    ['in inline code', '`[[a|b]]`', '[[a|b]]'],
    ['with its first bracket escaped', '\\[[a]]', '[[a]]'],
    ['of spaces', '[[ ]]', '[[ ]]'],
    ['across lines', '[[a\nb]]', '[[a\nb]]'],
  ])('is none %s', (_, text, visible) => {
    expect(marksOf(text).some(mark => mark.kind !== 'task' && mark.kind !== 'table' && mark.kind !== 'image' && mark.group?.endsWith('WikiLink'))).toBe(false)
    expect(drawn(text).visible).toBe(visible)
  })

  it('shows its markdown while links are unticked', () => {
    const state = stateOf('[[a|b]]')
    const marks = hiddenMarks(state, [{ from: 0, to: 7 }], byStart, new Set(['link'])).flatMap(element => element.marks)
    expect(marks).toEqual([{ kind: 'mark', from: 0, to: 7, style: 'link' }])
  })

  it('leaves a link of brackets and a target as it was', () => {
    expect(drawn('[a](u) [b]\n\n[b]: u')).toEqual({ visible: 'a b\n\n[b] u', links: ['[a](u)', '[b]'] })
  })
})

describe('text in brackets alone', () => {
  it.each([
    ['in a line', 'x [one] y'],
    ['alone', '[one]'],
    ['before a target not yet closed', '[one](to.md'],
    ['before a space and a target', '[one] (to.md)'],
    ['holding an address', '[ab https://x.example]'],
    ['that reads as a task outside a list', '[x] done'],
    ['after a list marker with no space after it', '- [x]'],
    ['with a definition of another name', '[one]\n\n[two]: u'],
  ])('is text with no definition: %s', (_, text) => {
    expect(drawn(text).links).toEqual([])
    expect(drawn(text).visible).toBe(text.replace(']: u', '] u'))
  })

  it('has what stands in it drawn all the same', () => {
    expect(drawn('[one **two** `x`]')).toEqual({ visible: '[one two x]', links: [] })
  })

  it.each([
    ['after it', '[one]\n\n[one]: u'],
    ['before it', '[one]: u\n\n[one]'],
    ['in another case, its spaces run together', '[one]\n\n[ ONE  ]: u'],
    ['of two words', '[one two]\n\n[One\ttwo]: u'],
    ['with its target on the next line', '[one]\n\n[one]:\n  u'],
    ['under another', '[one]\n\n[two]: u\n[one]: u'],
    ['in a quote', '[one]\n\n> [one]: u'],
    ['in a list in a quote', '[one]\n\n> 1. [one]: u'],
    ['holding an escape', '[o\\*ne]\n\n[o\\*ne]: u'],
  ])('is a link with a definition %s', (_, text) => {
    expect(drawn(text).links).toHaveLength(1)
    expect(hides(marksOf(text)).filter(mark => mark.kind === 'hide' && mark.group?.endsWith('Link'))).toHaveLength(2)
  })

  it.each([
    ['in a fence', '[one]\n\n```\n[one]: u\n```'],
    ['in indented code', '[one]\n\n    [one]: u'],
    ['in a paragraph', '[one]\n\ntext\n[one]: u'],
    ['with no target', '[one]\n\n[one]:'],
    ['with text after its target', '[one]\n\n[one]: u v'],
    ['in frontmatter', '---\n\n[one]: u\n---\n[one]'],
  ])('is text with what only looks like a definition %s', (_, text) => {
    expect(drawn(text).links).toEqual([])
  })

  // The marks of a note's start once nothing more is parsed for them
  function startOf(text: string): { marks: Mark[], calls: number } {
    const state = stateOf(text)
    let calls = 0
    for (let late = true; late; calls++) {
      late = false
      const marks = hiddenMarks(state, [{ from: 0, to: 100 }], byStart, new Set(), () => false, () => {
        late = true
      }).flatMap(element => element.marks)
      if (!late) return { marks, calls }
    }
    return { marks: [], calls }
  }
  const FAR = 'Some **words** to read\n\n'.repeat(40_000)

  it('is a link by a definition far past the range, parsed over some calls', () => {
    const { marks } = startOf(`[one]\n\n${FAR}[one]: u`)
    expect(marks).toContainEqual({ kind: 'mark', from: 0, to: 5, style: 'link' })
  }, 20_000)

  it.each([
    ['in a fence', '```\n[one]: u\n```'],
    ['in a fence in a list', '- a\n  ```\n  [one]: u\n  ```'],
    ['in indented code', '    [one]: u'],
    ['in an HTML block', '<div>\n[one]: u\n</div>'],
    ['in a paragraph', 'text\n[one]: u'],
    ['on more lines of a fence than are read', `${'```'}\n${'[one]: u\n'.repeat(1000)}${'```'}`],
  ])('is text with what only looks like a definition %s far past the range, a true one after it found', (_, end) => {
    expect(startOf(`[one]\n\n${FAR}${end}`).marks.some(mark => mark.from < 5)).toBe(false)
    expect(startOf(`[one]\n\n${FAR}${end}\n\n[one]: u`).marks).toContainEqual({ kind: 'mark', from: 0, to: 5, style: 'link' })
  }, 20_000)

  it('parses no further than the range with no line that looks like one', () => {
    const state = stateOf(`[one]\n\n${FAR}`)
    const { length } = syntaxTree(state)
    hiddenMarks(state, [{ from: 0, to: 100 }], byStart)
    expect(syntaxTree(state).length).toBe(length)
  })

  // Held to half of what the same machine takes at that moment to read 40,000 definitions it never saw, so a slow one
  // passes. That is about 10 ms on a Mac of 2026, where a key takes 0.1 to 2 ms, and 9 to 16 in the last
  // two once the places found are not kept
  const definitions = Array.from({ length: 40_000 }, (_, n) => `[label ${n}]: u`).join('\n')
  it.each([
    ['a fence of them', '```\n' + '[a]: x\n'.repeat(150_000) + '```\n'],
    ['as many fences', '```\n[a]: x\n```\n\n'.repeat(60_000)],
    ['as many other definitions', definitions],
  ])('costs little on each key with %s below', (_, below) => {
    const took: { key: number[], unseen: number[] } = { key: [], unseen: [] }
    const timed = (name: keyof typeof took, state: EditorState) => {
      ensureSyntaxTree(state, 100, 1000)
      const from = performance.now()
      const elements = hiddenMarks(state, [{ from: 0, to: 100 }], byStart)
      took[name].push(performance.now() - from)
      expect(elements.filter(({ marks }) => marks.some(mark => mark.kind === 'mark' && mark.style === 'link' && mark.from < 30))).toEqual([])
    }
    let state = stateOf(`x [a] y\n\n${below}`)
    for (let n = 0; n < 15; n++) {
      state = state.update({ changes: { from: 1, insert: 'x' } }).state
      timed('key', state)
      timed('unseen', stateOf(`x [a] y\n\n${definitions}`))
    }
    const median = (of: number[]) => of.sort((a, b) => a - b)[7]!
    expect(median(took.key)).toBeLessThan(median(took.unseen) / 2)
  }, 20_000)

  it.each([
    ['a target of nothing', '[one]()', 'one', ['[one]()']],
    ['a reference with no definition', '[one][two]', 'one[two]', ['[one][two]']],
    ['an empty reference', '[one][]', 'one[]', ['[one][]']],
    ['an image', '![one](u)', 'one', []],
    ['an image with no target', '![one]', 'one', []],
    ['a wikilink', '[[one]]', 'one', ['[[one]]']],
    ['an embed', '![[one.png]]', 'one.png', ['[one.png]']],
    ['a footnote', 'x[^1]', 'x[^1]', []],
  ])('leaves every other drawn as before: %s', (_, text, visible, links) => {
    expect(drawn(text)).toEqual({ visible, links })
  })

  it('leaves a task as before', () => {
    expect(marksOf('- [ ] a [b](u)').slice(0, 1)).toEqual([{ kind: 'task', from: 0, to: 6 }])
  })
})

describe('a footnote', () => {
  it.each([
    ['a reference', 'x[^1]'],
    ['a named one', 'x[^my-note] y'],
    ['two side by side', 'x[^1][^2]'],
    ['two with a comma between', 'x[^1],[^2]'],
    ['one after a !', 'wow![^1]'],
    ['a definition', '[^1]: some text'],
    ['a definition of one word', '[^1]: word'],
    ['a definition of one URL', '[^1]: https://x.example'],
    ['a reference in brackets', '[see [^1] there]'],
  ])('is drawn as no link and hides nothing: %s', (_, text) => {
    expect(drawn(text)).toEqual({ visible: text, links: [] })
  })

  it('keeps an image whose words start with ^ an image and other links links', () => {
    expect(drawn('![^a](u)').visible).toBe('^a')
    expect(drawn('[^a b](u)').links).toEqual(['[^a b](u)'])
    expect(drawn('[a]: u').visible).toBe('[a] u')
  })
})

describe('frontmatter', () => {
  const NOTE = '---\ntitle: Plan\ntags: [a, b]\n---\n# Plan\n\n**text**\n\n---'
  // Its lines drawn as code, each --- muted and nothing hidden
  const frontmatter = (lines: number[], close: number): Mark[] => [
    ...lines.map((from): Mark => ({ kind: 'line', from, style: 'codeblock' })),
    { kind: 'mark', from: 0, to: 3, style: 'muted' },
    { kind: 'mark', from: close, to: close + 3, style: 'muted' },
  ]
  const same = (marks: Mark[], wanted: Mark[]) => expect(sorted(marks)).toEqual(sorted(wanted))

  it('is drawn as code with each --- muted, nothing in it hidden and the body after it as before', () => {
    same(marksOf(NOTE), [
      ...frontmatter([0, 4, 16, 29], 29),
      { kind: 'hide', from: 33, to: 35, group: 'g33ATXHeading1', edge: 'open' },
      { kind: 'line', from: 33, style: 'h1', group: 'g33ATXHeading1' },
      { kind: 'hide', from: 41, to: 43, group: 'g41StrongEmphasis', edge: 'open' },
      { kind: 'mark', from: 41, to: 49, style: 'strong' },
      { kind: 'hide', from: 47, to: 49, group: 'g41StrongEmphasis', edge: 'close' },
      { kind: 'hide', from: 51, to: 54, group: 'g51HorizontalRule' },
      { kind: 'line', from: 51, style: 'rule', group: 'g51HorizontalRule' },
    ])
  })

  it('draws no markdown in it, whatever the block', () => {
    const yaml = ['# note', '- [[a|b]]', '> q', '**b** ==h== `c`', '[x]: y', 'a | b', '\\*', '', '    code']
    const text = `---\n${yaml.join('\n')}\n---\nbody`
    const lines = ['', ...yaml, ''].map((_, at) => stateOf(text).doc.line(at + 1).from)
    same(marksOf(text), frontmatter(lines, text.lastIndexOf('---')))
  })

  it('is the whole of a note with nothing after it', () => {
    same(marksOf('---\na: b\n---'), frontmatter([0, 4, 9], 9))
    same(marksOf('---\na: b\n---\n'), frontmatter([0, 4, 9], 9))
  })

  it('may be empty, with a blank line or none', () => {
    same(marksOf('---\n---\nbody'), frontmatter([0, 4], 4))
    same(marksOf('---\n\n---\nbody'), frontmatter([0, 4, 5], 5))
  })

  it('reads the same with CRLF line ends', () => {
    const state = stateOf(NOTE.replaceAll('\n', '\r\n'))
    expect(hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart).flatMap(element => element.marks)).toEqual(marksOf(NOTE))
  })

  it('may have spaces or tabs after either ---', () => {
    const text = '--- \na: b\n---\t\nbody'
    const marks = marksOf(text)
    expect(hides(marks)).toEqual([])
    expect(marks.filter(mark => mark.kind === 'line').map(mark => mark.from)).toEqual([0, 5, 10])
    expect(marks.flatMap(mark => (mark.kind === 'mark' ? [text.slice(mark.from, mark.to)] : []))).toEqual(['--- ', '---\t'])
  })

  const lines = (text: string) => marksOf(text).flatMap(mark => (mark.kind === 'line' ? [[mark.from, mark.style]] : []))

  it.each<[string, string, unknown]>([
    ['with no --- to close it, its first line a rule', '---\ntitle: Plan\n# Plan', [[0, 'rule'], [16, 'h1']]],
    ['closed by ---- alone', '---\na: b\n\n----', [[0, 'rule'], [10, 'rule']]],
    ['closed by an indented --- alone', '---\na: b\n\n ---', [[0, 'rule'], [10, 'rule']]],
    ['opened by ----', '----\na: b\n---', [[0, 'rule'], [5, 'h2']]],
    ['opened by ***', '***\na: b\n---', [[0, 'rule'], [4, 'h2']]],
    ['opened by an indented ---', ' ---\na: b\n---', [[0, 'rule'], [5, 'h2']]],
    ['opened on line 2', '\n---\na: b\n---', [[1, 'rule'], [5, 'h2']]],
    ['opened on line 2 under text', 'Title\n---\na: b\n---', [[0, 'h2'], [10, 'h2']]],
    ['for a rule in the middle', 'text\n\n---\n\nmore', [[6, 'rule']]],
    ['of one ---', '---', [[0, 'rule']]],
  ])('is none %s', (_, text, wanted) => {
    expect(lines(text)).toEqual(wanted)
    expect(marksOf(text).some(mark => mark.kind === 'mark' && mark.style === 'muted')).toBe(false)
  })

  it('ends at the first --- after it, a later one a rule or a heading as before', () => {
    expect(lines('---\na: b\n---\n\n---\n\nT\n---')).toEqual([[0, 'codeblock'], [4, 'codeblock'], [9, 'codeblock'], [14, 'rule'], [19, 'h2']])
  })

  it('is drawn the same whatever the human chose to show', () => {
    const state = stateOf('---\n# a\n---')
    const marks = hiddenMarks(state, [{ from: 0, to: state.doc.length }], byStart, new Set(['fence', 'rule', 'heading'])).flatMap(element => element.marks)
    same(marks, frontmatter([0, 4, 8], 8))
  })

  // The parser takes the closing --- into a fence or an HTML block left open above it, so the body is marked only past
  // that block's end
  it.each([['a fence', '```'], ['an HTML comment', '<!--']])('still ends at its --- with %s left open in it', (_, open) => {
    const text = `---\n${open}\n---\nbody **b**`
    const close = 5 + open.length
    same(marksOf(text), frontmatter([0, 4, close], close))
  })

  it('hides no fence in the body that closes one left open in it', () => {
    expect(hides(marksOf('---\n```\n---\nbody\n```'))).toEqual([])
  })

  // More lines than the 5000 marks the bridge takes for a note
  const LONG = `---\n${Array.from({ length: 6000 }, (_, n) => `k${n}: **v**`).join('\n')}\n---\n**b**`

  it('longer than the marks a note may have is drawn only where asked, each --- only where its line is', () => {
    const state = stateOf(LONG)
    const [middle, next, end] = [state.doc.line(3000), state.doc.line(3001), state.doc.line(6002)]
    const marks = hiddenMarks(state, [{ from: middle.from + 2, to: next.to }], byStart).flatMap(element => element.marks)
    expect(marks).toEqual([middle.from, next.from].map(from => ({ kind: 'line', from, style: 'codeblock' })))
    const kept = keepNearest(hiddenMarks(state, [{ from: end.from, to: state.doc.length }], byStart), { from: end.from, to: end.to }, 5)
    same(kept, [
      { kind: 'line', from: end.from, style: 'codeblock' },
      { kind: 'mark', from: end.from, to: end.to, style: 'muted' },
      { kind: 'hide', from: end.to + 1, to: end.to + 3, group: `g${end.to + 1}StrongEmphasis`, edge: 'open' },
      { kind: 'mark', from: end.to + 1, to: end.to + 6, style: 'strong' },
      { kind: 'hide', from: end.to + 4, to: end.to + 6, group: `g${end.to + 1}StrongEmphasis`, edge: 'close' },
    ])
  })

  it('is none in a long note that never closes it', () => {
    const state = stateOf(LONG.replace('\n---\n', '\n'))
    const marks = hiddenMarks(state, [{ from: 0, to: 2000 }], byStart).flatMap(element => element.marks)
    expect(marks).toContainEqual({ kind: 'line', from: 0, style: 'rule', group: 'g0HorizontalRule' })
    expect(marks.some(mark => mark.kind === 'line' && mark.style === 'codeblock')).toBe(false)
  })
})
