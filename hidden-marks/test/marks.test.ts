import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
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
    const groups = (text: string) => new Set(marksOf(text).map(mark => mark.group))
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

describe('a fenced block reaching past the ranges', () => {
  it('styles only its lines inside them', () => {
    const text = `\`\`\`\n${Array.from({ length: 100 }, (_, n) => `line ${n}`).join('\n')}\n\`\`\``
    const state = stateOf(text)
    const at = state.doc.line(50)
    const marks = hiddenMarks(state, [{ from: at.from, to: at.to }], byStart).flatMap(element => element.marks)
    expect(marks.filter(m => m.kind === 'line').map(m => m.from)).toEqual([at.from])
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

  // A [!type] that is no callout's is the link the parser reads it as, its brackets hidden as before
  it('hides only the first line\'s marker, a later [!type] left a link', () => {
    const marks = hides(marksOf('> a\n> [!note] b'))
    expect(marks).toContainEqual({ kind: 'hide', from: 4, to: 6, group: 'g0Blockquote', edge: 'open' })
    expect(marks).toContainEqual({ kind: 'hide', from: 6, to: 7, group: 'g6Link', edge: 'open' })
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
  ])('is drawn with %s', (_, text, visible, links) => {
    expect(drawn(text)).toEqual({ visible, links })
  })

  it('hides the | a table writes escaped with the target', () => {
    expect(drawn('| t |\n|---|\n| [[a\\|b]] |').visible).toBe('| t |\n|---|\n| b |')
  })

  it.each([
    ['in inline code', '`[[a|b]]`', '[[a|b]]'],
    ['with its first bracket escaped', '\\[[a]]', '[a]'],
    ['of spaces', '[[ ]]', '[ ]'],
    ['across lines', '[[a\nb]]', '[a\nb]'],
  ])('is none %s', (_, text, visible) => {
    expect(marksOf(text).some(mark => mark.group?.endsWith('WikiLink'))).toBe(false)
    expect(drawn(text).visible).toBe(visible)
  })

  it('shows its markdown while links are unticked', () => {
    const state = stateOf('[[a|b]]')
    const marks = hiddenMarks(state, [{ from: 0, to: 7 }], byStart, new Set(['link'])).flatMap(element => element.marks)
    expect(marks).toEqual([{ kind: 'mark', from: 0, to: 7, style: 'link' }])
  })

  it('leaves a link of brackets and a target as it was', () => {
    expect(drawn('[a](u) [b]')).toEqual({ visible: 'a b', links: ['[a](u)', '[b]'] })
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
    expect(drawn('[^a b]').links).toEqual(['[^a b]'])
    expect(drawn('[a]: u').visible).toBe('[a] u')
  })
})
