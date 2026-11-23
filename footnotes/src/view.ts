import type { UiNode } from '@hetu/sdk'
import type { Footnote } from './footnotes.ts'

// The most text a node may draw. A definition longer than this is drawn cut and can't be changed from the view, so an
// edit never cuts it
export const MAX_TEXT = 4000

const ROOT = { display: 'flex', 'flex-direction': 'column', height: '100%', padding: '8px 4px', 'box-sizing': 'border-box', 'overflow-y': 'auto' }
const NOTE = { padding: '4px 8px', color: 'var(--hetu-color-muted)', 'font-size': '12px' }
const ROW = {
  display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: '6px', padding: '2px 4px',
  'border-radius': 'var(--hetu-radius)', 'flex-shrink': '0', border: '1px solid transparent',
}
const SHOWN = { ...ROW, 'background-color': 'var(--hetu-color-surface)', border: '1px solid var(--hetu-color-accent)' }
const LABEL = { color: 'var(--hetu-color-muted)', 'font-family': 'var(--hetu-font-mono)', 'white-space': 'nowrap', 'flex-shrink': '0' }
const INPUT = {
  flex: '1 1 0', 'min-width': '0', padding: '2px 6px', border: '1px solid var(--hetu-color-border)', 'border-radius': 'var(--hetu-radius)',
}

// Node ids that stay with a footnote across draws, so an edit names the footnote of the row it was made in. A
// footnote's id may hold any character but ] and spaces, which no node id takes
export class Ids {
  private readonly byFootnote = new Map<string, string>()
  private readonly byNode = new Map<string, string>()
  private n = 0

  id(footnote: string): string {
    let id = this.byFootnote.get(footnote)
    if (id === undefined) {
      id = `f${++this.n}`
      this.byFootnote.set(footnote, id)
      this.byNode.set(id, footnote)
    }
    return id
  }

  // The footnote of a row's node, its label, row or input
  footnote(node: string): string | undefined {
    const found = /^(?:def|row|label)-(f[0-9]+)$/.exec(node)
    return found === null ? undefined : this.byNode.get(found[1]!)
  }

  // Forgets every id, for another note
  clear(): void {
    this.byFootnote.clear()
    this.byNode.clear()
  }
}

// Control characters and the marks that set the direction of text, each drawn as U+FFFD
const HIDING = /[\p{Cc}\p{Bidi_Control}]/gu

export function shown(text: string): string {
  return text.replace(HIDING, '�')
}

export type Look = {
  // The open note, null with none
  readonly note: string | null
  readonly footnotes: readonly Footnote[]
  // Text typed in a row's input and not yet put in the note, by footnote
  readonly drafts: ReadonlyMap<string, string>
  // The footnote whose row is shown, null for none
  readonly highlighted: string | null
  readonly status: string | null
  readonly ids: Ids
}

function row(footnote: Footnote, look: Look): UiNode {
  const id = look.ids.id(footnote.id)
  const text = look.drafts.get(footnote.id) ?? footnote.text ?? ''
  const label = shown(`[^${footnote.id}]${footnote.references === 0 ? ' not in the text' : ''}`)
  return {
    id: `row-${id}`,
    kind: 'box',
    style: { ...(look.highlighted === footnote.id ? SHOWN : ROW) },
    children: [
      { id: `label-${id}`, kind: 'text', text: label.slice(0, MAX_TEXT), style: { ...LABEL } },
      {
        id: `def-${id}`,
        kind: 'input',
        value: text.slice(0, MAX_TEXT),
        placeholder: 'No definition',
        ...(text.length > MAX_TEXT ? { disabled: true, tip: 'Too long to change here' } : {}),
        style: { ...INPUT },
      },
    ],
  }
}

// A row for each footnote of the open note: its id and its definition, which the human changes in place
export function viewOf(look: Look): UiNode {
  const children: UiNode[] = []
  if (look.status !== null) children.push({ id: 'status', kind: 'text', text: shown(look.status).slice(0, MAX_TEXT), style: { ...NOTE } })
  if (look.note === null) children.push({ id: 'empty', kind: 'text', text: 'Open a note to see its footnotes', style: { ...NOTE } })
  else if (look.footnotes.length === 0) children.push({ id: 'empty', kind: 'text', text: 'No footnotes in this note', style: { ...NOTE } })
  else children.push(...look.footnotes.map(footnote => row(footnote, look)))
  return { id: 'root', kind: 'box', style: { ...ROOT }, children }
}
