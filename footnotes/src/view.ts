import { runName } from '../../shared/run.ts'
import { shown } from '../../shared/shown.ts'
import type { Footnote } from './footnotes.ts'
import type { Line } from './protocol.ts'

// The most text a label or an input draws. A definition longer than this is drawn cut and can't be changed from the
// view, so an edit never cuts it
export const MAX_TEXT = 4000

// Keys that stay with a footnote's row across draws, so an edit names the note and the footnote of the row it was made
// in. A key carries the run it was made in, so a frame still open from a run before names no row of this one
export class Keys {
  // The note the keys belong to, null with none
  note: string | null = null
  private readonly run = runName()
  private readonly byFootnote = new Map<string, string>()
  private readonly byKey = new Map<string, string>()
  private n = 0

  key(footnote: string): string {
    let key = this.byFootnote.get(footnote)
    if (key === undefined) {
      key = `${this.run}-${++this.n}`
      this.byFootnote.set(footnote, key)
      this.byKey.set(key, footnote)
    }
    return key
  }

  footnote(key: string): string | undefined {
    return this.byKey.get(key)
  }

  // Forgets every key, for another note's
  startNote(note: string | null): void {
    this.note = note
    this.byFootnote.clear()
    this.byKey.clear()
  }
}

export type Look = {
  // The open note, null with none
  readonly note: string | null
  readonly footnotes: readonly Footnote[]
  // The footnote whose row is marked, null for none
  readonly highlighted: string | null
  readonly status: string | null
  readonly keys: Keys
}

function row(footnote: Footnote, look: Look): Line {
  const label = shown(`[^${footnote.id}]${footnote.references === 0 ? ' not in the text' : ''}`)
  const text = footnote.text ?? ''
  return {
    kind: 'footnote',
    key: look.keys.key(footnote.id),
    label: label.slice(0, MAX_TEXT),
    text: text.slice(0, MAX_TEXT),
    marked: look.highlighted === footnote.id,
    long: text.length > MAX_TEXT,
  }
}

// A row for each footnote of the open note: its id and its definition, which the human changes in place
export function linesOf(look: Look): Line[] {
  const lines: Line[] = []
  if (look.status !== null) lines.push({ kind: 'words', text: shown(look.status).slice(0, MAX_TEXT) })
  if (look.note === null) lines.push({ kind: 'words', text: 'Open a note to see its footnotes' })
  else if (look.footnotes.length === 0) lines.push({ kind: 'words', text: 'No footnotes in this note' })
  else lines.push(...look.footnotes.map(footnote => row(footnote, look)))
  return lines
}
