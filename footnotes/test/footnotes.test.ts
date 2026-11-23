import { ChangeSet, Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { applyChanges, definitionsBlock, footnotes, insertFootnote, MAX_FOOTNOTES, nextNumber, setDefinition } from '../src/footnotes.ts'

// A change list applied as CodeMirror applies it, so the lists the plugin makes are the ones the drawer takes
function cmApply(text: string, changes: unknown): string {
  return ChangeSet.fromJSON(changes).apply(Text.of(text.split('\n'))).toString()
}

describe('footnotes', () => {
  it('lists each footnote in the order first referenced, with its definition and its references counted', () => {
    const text = 'b[^b] a[^a] b again[^b]\n\n[^a]: Alpha\n[^b]: Beta'
    expect(footnotes(text).map(({ id, text, references }) => ({ id, text, references }))).toEqual([
      { id: 'b', text: 'Beta', references: 2 },
      { id: 'a', text: 'Alpha', references: 1 },
    ])
  })

  it("says where a definition's text starts and ends", () => {
    const text = 'x[^1]\n\n[^1]: the text'
    const [note] = footnotes(text)
    expect(text.slice(note!.from!, note!.to!)).toBe('the text')
  })

  it('lists a footnote referenced and never defined, and one defined and never referenced after the referenced ones', () => {
    const text = '[^lone]: only defined\nx[^gone]'
    expect(footnotes(text).map(({ id, text, references }) => ({ id, text, references }))).toEqual([
      { id: 'gone', text: null, references: 1 },
      { id: 'lone', text: 'only defined', references: 0 },
    ])
  })

  it('takes the first definition of an id', () => {
    expect(footnotes('[^1]: first\n[^1]: second')[0]!.text).toBe('first')
  })

  it('counts a reference inside a definition', () => {
    expect(footnotes('[^1]: see [^2]\n[^2]: two').map(note => [note.id, note.references])).toEqual([['2', 1], ['1', 0]])
  })

  it('leaves out footnotes in inline code and fenced blocks', () => {
    expect(footnotes('`[^a]` x[^b]\n```\n[^c]\n[^c]: no\n```\n[^b]: yes').map(({ id, text, references }) => ({ id, text, references }))).toEqual([{ id: 'b', text: 'yes', references: 1 }])
  })

  it(`lists at most ${MAX_FOOTNOTES}`, () => {
    expect(footnotes(Array.from({ length: MAX_FOOTNOTES + 3 }, (_, at) => `[^${at}]`).join(' '))).toHaveLength(MAX_FOOTNOTES)
  })

  it('numbers the next footnote past every numbered one, a named one left out', () => {
    expect(nextNumber(footnotes('[^2] [^name] [^10]'))).toBe(11)
    expect(nextNumber([])).toBe(1)
  })
})

describe('a footnote put in', () => {
  it.each([
    ['in a note with none, after a blank line', 'Some text', 4, 'Some[^1] text\n\n[^1]: '],
    ['at the end of a note', 'Text', 4, 'Text[^1]\n\n[^1]: '],
    ['in an empty note', '', 0, '[^1]\n\n[^1]: '],
    ['under the last definition', 'a[^1] b\n\n[^1]: one', 7, 'a[^1] b[^2]\n\n[^1]: one\n[^2]: '],
    ['under the last definition with a line break after it', 'a[^1] b\n\n[^1]: one\n', 7, 'a[^1] b[^2]\n\n[^1]: one\n[^2]: '],
    ['after a blank line when the note ends in text', 'a\n', 1, 'a[^1]\n\n[^1]: '],
  ])('goes %s, the cursor after the reference', (_case, text, pos, after) => {
    const { changes, cursor, id } = insertFootnote(text, pos, footnotes(text))
    expect(cmApply(text, changes)).toBe(after)
    expect(applyChanges(text, changes)).toBe(after)
    expect(cursor).toBe(pos + `[^${id}]`.length)
    expect(after.slice(pos, cursor)).toBe(`[^${id}]`)
  })
})

describe('a definition changed', () => {
  it('replaces the text of the definition and nothing else', () => {
    const text = 'x[^1] y[^2]\n\n[^1]: one\n[^2]: two'
    const changes = setDefinition(text, footnotes(text)[0]!, 'uno')
    expect(cmApply(text, changes)).toBe('x[^1] y[^2]\n\n[^1]: uno\n[^2]: two')
    expect(applyChanges(text, changes)).toBe('x[^1] y[^2]\n\n[^1]: uno\n[^2]: two')
  })

  it('puts a definition at the end of the note for a footnote with none', () => {
    const text = 'x[^a]'
    expect(cmApply(text, setDefinition(text, footnotes(text)[0]!, 'made'))).toBe('x[^a]\n\n[^a]: made')
  })

  it('keeps a definition one line', () => {
    const text = '[^1]: one'
    expect(cmApply(text, setDefinition(text, footnotes(text)[0]!, 'a\nb\r\nc'))).toBe('[^1]: a b c')
  })

  it('empties a definition', () => {
    const text = '[^1]: one'
    expect(cmApply(text, setDefinition(text, footnotes(text)[0]!, ''))).toBe('[^1]: ')
  })
})

describe('a change list applied', () => {
  it('refuses a list made for another length', () => {
    expect(() => applyChanges('abc', [2])).toThrow()
  })
})

describe('the block of definitions ending a note', () => {
  it('runs from the end of the last line holding anything else to the end of the text', () => {
    const text = 'Body[^1]\n\n[^1]: one\n[^2]: two\n'
    expect(definitionsBlock(text)).toEqual({ from: 8, to: text.length })
  })

  it('takes blank lines between definitions into the block', () => {
    const text = 'Body\n\n[^1]: one\n\n[^2]: two'
    expect(definitionsBlock(text)).toEqual({ from: 4, to: text.length })
  })

  it('is none for a note ending in text, a definition above it left visible', () => {
    expect(definitionsBlock('[^1]: one\n\nBody')).toBeNull()
    expect(definitionsBlock('Body\n\n')).toBeNull()
  })

  it('is none for a note holding nothing but definitions, so it never looks empty', () => {
    expect(definitionsBlock('[^1]: one\n[^2]: two')).toBeNull()
    expect(definitionsBlock('')).toBeNull()
  })
})
