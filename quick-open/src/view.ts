import type { UiNode } from '@hetu/sdk'

// The view's tree: the input, a status line and a row for each note matching what was typed

// The most rows drawn
export const MAX_ROWS = 50
// The most text the input keeps
export const MAX_TEXT = 1000
const ROW_HEIGHT = 28

const ROOT = { display: 'flex', 'flex-direction': 'column', height: '100%', padding: '8px 4px', 'box-sizing': 'border-box' }
const INPUT = { padding: '2px 6px', margin: '0 4px', border: '1px solid var(--hetu-color-border)', 'border-radius': 'var(--hetu-radius)' }
const LIST = { flex: '1 1 0', 'min-height': '0' }
const ROW = {
  width: '100%',
  'text-align': 'left',
  border: '0',
  'background-color': 'transparent',
  'border-radius': 'var(--hetu-radius)',
  color: 'var(--hetu-color-fg)',
  'white-space': 'nowrap',
  overflow: 'hidden',
  'text-overflow': 'ellipsis',
  cursor: 'pointer',
}
const HOVER = { 'background-color': 'var(--hetu-color-surface)' }
const FOCUS = { outline: '2px solid var(--hetu-color-accent)' }
const STATUS = { padding: '4px 8px', color: 'var(--hetu-color-muted)', 'font-size': '12px' }

// Node ids that stay with a path across draws, so a row the human focused keeps naming the note it named when the list
// is drawn again
export class Ids {
  private readonly byPath = new Map<string, string>()
  private n = 0

  id(path: string): string {
    let id = this.byPath.get(path)
    if (id === undefined) {
      id = `r${++this.n}`
      this.byPath.set(path, id)
    }
    return id
  }

  // Drops the ids of rows no longer drawn
  keep(paths: readonly string[]): void {
    const drawn = new Set(paths)
    for (const path of this.byPath.keys()) if (!drawn.has(path)) this.byPath.delete(path)
  }
}

// Control characters and the marks that set the direction of text, which could reorder or hide the text around a path,
// each drawn as U+FFFD
const HIDING = /[\p{Cc}\p{Bidi_Control}]/gu

export function shown(text: string): string {
  return text.replace(HIDING, '�')
}

export type Look = { readonly matches: readonly string[], readonly ids: Ids, readonly status: string | null }

// Each row carries its note, so a click or Enter on it is the human opening that note, which the drawer does
export function viewOf(look: Look): UiNode {
  const drawn = look.matches.slice(0, MAX_ROWS)
  look.ids.keep(drawn)
  const rows: UiNode[] = drawn.map(path => ({
    id: look.ids.id(path), kind: 'button', text: shown(path), drag: { type: 'note', value: path }, style: { ...ROW }, hover: { ...HOVER }, focus: { ...FOCUS },
  }))
  return {
    id: 'root',
    kind: 'box',
    style: { ...ROOT },
    children: [
      // Never drawn with what was typed, so a draw answering an older keystroke can't put the input back
      { id: 'filter', kind: 'input', value: '', placeholder: 'Note name', style: { ...INPUT } },
      ...(look.status === null ? [] : [{ id: 'status', kind: 'text', text: shown(look.status), style: { ...STATUS } } as UiNode]),
      { id: 'rows', kind: 'list', rowHeight: ROW_HEIGHT, rows, style: { ...LIST } },
    ],
  }
}

// What the status line says, null when the rows say it all
export function statusOf(typed: string, total: number, listed: { cut: boolean, refused: string | null }, listing: boolean): string | null {
  if (listing) return 'Listing notes'
  if (listed.refused !== null) return `Not every note could be listed: ${listed.refused}`
  if (typed.trim() !== '' && total === 0) return 'No note name matches'
  if (listed.cut) return 'Only the first names are listed'
  return null
}
