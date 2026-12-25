import { ChangeSet, EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { emptied, type Format, formatKeys, toggle } from '../src/format.ts'
import { markdownSupport } from '../src/marks.ts'

// The text after the format's key at the selection from anchor to head, or null when the key changes nothing
function pressed(text: string, format: Format, anchor: number, head = anchor): string | null {
  const state = EditorState.create({ doc: text, extensions: [markdownSupport()] })
  const made = toggle(state, format, { anchor, head })
  return made === null ? null : made.changes.apply(state.doc).toString()
}

// Where the key puts the cursor, undefined when it leaves it to the drawer
function placedBy(text: string, format: Format, at: number) {
  const state = EditorState.create({ doc: text, extensions: [markdownSupport()] })
  return toggle(state, format, { anchor: at, head: at })?.selection
}

describe('a format key on a selection', () => {
  it("wraps it in the format's markers, spaces at its ends left outside", () => {
    expect(pressed('a word here', 'bold', 2, 6)).toBe('a **word** here')
    expect(pressed('a word here', 'bold', 7, 1)).toBe('a **word** here')
  })

  it('unwraps a run it holds whole, with its markers or without them', () => {
    expect(pressed('a **word** here', 'bold', 4, 8)).toBe('a word here')
    expect(pressed('a **word** here', 'bold', 2, 10)).toBe('a word here')
  })

  it('turns off only the part of a run it holds, splitting the run', () => {
    expect(pressed('**abcdef**', 'bold', 4, 6)).toBe('**ab**cd**ef**')
    expect(pressed('**abcdef**', 'bold', 2, 4)).toBe('ab**cdef**')
    expect(pressed('**abcdef**', 'bold', 6, 8)).toBe('**abcd**ef')
  })

  it('joins the runs it crosses and the text between them into one run', () => {
    expect(pressed('**ab** x **cd**', 'bold', 3, 12)).toBe('**ab x cd**')
    expect(pressed('**ab** cd', 'bold', 3, 9)).toBe('**ab cd**')
  })

  it('does nothing across lines', () => {
    expect(pressed('ab\ncd', 'bold', 1, 4)).toBe(null)
  })

  it("puts each format's own markers and takes them off again, a run's own markers kept", () => {
    const markers: [Format, string][] = [['bold', '**x**'], ['italic', '*x*'], ['strike', '~~x~~'], ['code', '`x`'], ['highlight', '==x==']]
    for (const [format, made] of markers) {
      expect(pressed('x', format, 0, 1)).toBe(made)
      expect(pressed(made, format, 0, made.length)).toBe('x')
    }
    expect(pressed('_ab_', 'italic', 1, 3)).toBe('ab')
    expect(pressed('_abc_', 'italic', 1, 2)).toBe('a_bc_')
  })
})

describe('a format key at the cursor', () => {
  it('turns off the run the cursor is inside, at its start too', () => {
    expect(pressed('a **word** here', 'bold', 5)).toBe('a word here')
    expect(pressed('a **word** here', 'bold', 4)).toBe('a word here')
    expect(placedBy('a **word** here', 'bold', 5)).toBeUndefined()
  })

  it('steps out of the run at its end, its closing marker put back with the cursor after it, so typing goes on plain', () => {
    expect(pressed('**important**', 'bold', 11)).toBe('**important**')
    expect(placedBy('**important**', 'bold', 11)).toEqual({ anchor: 13, head: 13 })
    expect(placedBy('a *word* here', 'italic', 7)).toEqual({ anchor: 8, head: 8 })
    // The same key past the closing marker steps back in
    expect(placedBy('**important**', 'bold', 13)).toEqual({ anchor: 11, head: 11 })
  })

  it('wraps the word the cursor is inside', () => {
    expect(pressed('a word here', 'bold', 4)).toBe('a **word** here')
  })

  it('does nothing at the edge of a word or between words', () => {
    expect(pressed('a word here', 'bold', 6)).toBe(null)
    expect(pressed('a  b', 'bold', 2)).toBe(null)
  })

  it('takes only the run of its own format', () => {
    expect(pressed('a *word* here', 'bold', 5)).toBe('a ***word*** here')
  })
})

describe('the format keys', () => {
  it('are the keys Docs and Notion use, none the editor or the core takes', () => {
    expect(formatKeys).toEqual({ bold: 'Mod-b', italic: 'Mod-i', strike: 'Mod-Shift-s', code: 'Mod-e', highlight: 'Mod-Shift-h' })
  })
})

describe('a format key beside block markers, code and other runs', () => {
  it("never wraps a line's block marker, taking the line's text after it", () => {
    expect(pressed('# Title', 'bold', 0, 7)).toBe('# **Title**')
    expect(pressed('- item', 'bold', 0, 6)).toBe('- **item**')
    expect(pressed('> quote', 'bold', 0, 7)).toBe('> **quote**')
    expect(pressed('12. item', 'bold', 0, 8)).toBe('12. **item**')
    expect(pressed('> - a b', 'italic', 0, 7)).toBe('> - *a b*')
    expect(pressed('12. item', 'bold', 1)).toBe(null)
    expect(pressed('# Title', 'bold', 0, 1)).toBe(null)
  })

  it('does nothing inside inline code or a code block, code itself still taken off', () => {
    expect(pressed('x `a b` y', 'bold', 4)).toBe(null)
    expect(pressed('x `a b` y', 'bold', 4, 9)).toBe(null)
    expect(pressed('```\nab\n```', 'bold', 5)).toBe(null)
    expect(pressed('```\nab\n```', 'bold', 4, 6)).toBe(null)
    expect(pressed('x `a b` y', 'code', 4)).toBe('x a b y')
  })

  it('takes whole a run of another format it partly holds, so the runs nest', () => {
    expect(pressed('a *b c* d', 'bold', 5, 9)).toBe('a ***b c* d**')
    expect(pressed('a *b c* d', 'bold', 0, 4)).toBe('**a *b c*** d')
  })
})

describe('a format key over much text', () => {
  it('keeps the selection on the same text over 600 runs', () => {
    const text = `x **aaaa** ${'**a** '.repeat(600)}**bbbb** y`
    const state = EditorState.create({ doc: text, extensions: [markdownSupport()], selection: { anchor: 6, head: text.length - 6 } })
    const after = state.update({ changes: toggle(state, 'bold', { anchor: 6, head: text.length - 6 })!.changes }).state
    const { from, to } = after.selection.main
    expect(after.sliceDoc(from, to)).toBe(`aa ${'a '.repeat(600)}bb`)
  })

  it('changes nothing after a letter whose joiners reach past where the word is looked for', () => {
    expect(pressed(`ab${'\u200c'.repeat(1500)}cd`, 'bold', 1503)).toBeNull()
  })

  it('wraps a word of 900 letters and changes nothing in one of 3000', () => {
    expect(pressed(`a ${'b'.repeat(900)} c`, 'bold', 400)).toBe(`a **${'b'.repeat(900)}** c`)
    expect(pressed(`a ${'b'.repeat(3000)} c`, 'bold', 1500)).toBeNull()
  })
})

describe("a format key in a wikilink's name or its embed's", () => {
  const keys = Object.keys(formatKeys) as Format[]
  const NAMES = ['[[plan]]', '![[plan]]', '[[plan|goal]]', '![[plan|goal]]', '[[plan|]]', '![[plan|]]']

  // Every selection with from and to at the places given, a cursor when they are one
  function none(text: string, spans: readonly (readonly [number, number])[]) {
    for (const [anchor, head] of spans) {
      for (const format of keys) expect(pressed(text, format, anchor, head), `${text} ${format} ${anchor} ${head}`).toBeNull()
    }
  }

  it('changes nothing at a cursor or on a selection inside the name, before a | too', () => {
    for (const link of NAMES) {
      const text = `see ${link} now`
      const at = text.indexOf('plan')
      none(text, [[at, at], [at + 2, at + 2], [at, at + 4], [at + 1, at + 3], [at - 1, at - 1]])
    }
  })

  it('changes nothing on a selection reaching partly into the name from either side', () => {
    for (const link of NAMES) {
      const text = `see ${link} now`
      const at = text.indexOf('plan')
      none(text, [[0, at + 2], [at + 2, text.length], [0, at + 4]])
    }
  })

  it('changes nothing in the name of an embed with a footnote or brackets right after it', () => {
    for (const after of ['[^1]', '[1]', '[b]', '(x)']) none(`![[plan]]${after}`, [[3, 3], [5, 5], [3, 7], [0, 5]])
    expect(pressed('![[plan|goal]][^1]', 'bold', 8, 12)).toBe('![[plan|**goal**]][^1]')
  })

  it('takes no run off a part of the name and no stars out of it', () => {
    none('**see [[plan]] now**', [[8, 12], [10, 10], [2, 10]])
    none('![[**plan**]]', [[5, 9], [7, 7]])
    expect(pressed('a ![[**plan**]] b', 'bold', 0, 17)).toBe('**a ![[**plan**]] b**')
  })

  it('still puts a run around the whole link on and off', () => {
    for (const link of NAMES) {
      const text = `see ${link} now`
      const [from, to] = [4, 4 + link.length]
      for (const format of keys) {
        const made = pressed(text, format, from, to)!
        const marker = (made.length - text.length) / 2
        expect(made.slice(from + marker, to + marker), `${link} ${format}`).toBe(link)
        expect(pressed(made, format, from, to + 2 * marker), `${link} ${format}`).toBe(text)
      }
    }
    expect(pressed('see [[plan]] now', 'bold', 0, 16)).toBe('**see [[plan]] now**')
  })

  it('toggles the text after the | as before', () => {
    for (const bang of ['', '!']) {
      const text = `${bang}[[plan|goal]]`
      const at = text.indexOf('goal')
      const bold = `${bang}[[plan|**goal**]]`
      expect(pressed(text, 'bold', at, at + 4)).toBe(bold)
      expect(pressed(text, 'bold', at + 2)).toBe(bold)
      expect(pressed(bold, 'bold', at + 2, at + 6)).toBe(text)
      expect(pressed(bold, 'bold', at + 4)).toBe(text)
    }
    expect(pressed('| [[a\\|word]] |\n| - |', 'bold', 9)).toBe('| [[a\\|**word**]] |\n| - |')
  })

  it('takes code off a link written as code', () => {
    for (const link of ['[[plan]]', '![[plan]]']) expect(pressed(`\`${link}\``, 'code', 5)).toBe(link)
  })
})

describe('a format key in frontmatter', () => {
  const NOTE = ['---', 'title: a word', 'tags: **b**', '---', 'body word'].join(String.fromCharCode(10))

  it('changes nothing on a selection, at a cursor or beside its ---', () => {
    for (const [anchor, head] of [[13, 17], [15, 15], [26, 26], [24, 29], [0, 3], [30, 33], [33, 33]] as const) {
      for (const format of Object.keys(formatKeys) as Format[]) expect(pressed(NOTE, format, anchor, head), `${format} ${anchor} ${head}`).toBeNull()
    }
  })

  it('still formats the body after it and a note whose --- is never closed', () => {
    expect(pressed(NOTE, 'bold', 39, 43)).toBe(NOTE.replace('body word', 'body **word**'))
    const open = NOTE.replace(/---(?=.body)/s, 'x')
    expect(pressed(open, 'bold', 13, 17)).toBe(open.replace('a word', 'a **word**'))
  })

  it('takes no markers away when a run in it is emptied', () => {
    const state = EditorState.create({ doc: NOTE, extensions: [markdownSupport()] })
    const at = NOTE.indexOf('**b**') + 2
    expect(emptied(state, ChangeSet.of({ from: at, to: at + 1 }, state.doc.length))).toBeNull()
    const body = EditorState.create({ doc: '**b**', extensions: [markdownSupport()] })
    expect(emptied(body, ChangeSet.of({ from: 2, to: 3 }, 5))).not.toBeNull()
  })
})
