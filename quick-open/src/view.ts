import type { UiNode } from '@hetu/sdk'
import { shown } from '../../shared/shown.ts'
import { partsOf } from './notes.ts'

// The view's tree: the input, a status line and a row for each note matching what was typed

// The most rows drawn
export const MAX_ROWS = 50
// The most text the input keeps
export const MAX_TEXT = 1000
const ROW_HEIGHT = 28
// The most text a node's tip may hold
const MAX_TIP = 200

const ROOT = { display: 'flex', 'flex-direction': 'column', height: '100%', padding: '8px 4px', 'box-sizing': 'border-box' }
// The page's own text, which a button and an input don't take from around them
const TEXT = { 'font-family': 'var(--hetu-font-ui)', 'font-size': 'var(--hetu-font-size)', color: 'var(--hetu-color-fg)' }
const INPUT = { ...TEXT, 'background-color': 'var(--hetu-color-bg)', padding: '2px 6px', margin: '0 4px 6px', border: '1px solid var(--hetu-color-border)', 'border-radius': 'var(--hetu-radius)' }
const LIST = { flex: '1 1 0', 'min-height': '0' }
// A row is a box of the name and, in grey, the folder. The name takes its width first and the folder what is left
const ROW = { display: 'flex', 'align-items': 'center', gap: '6px', padding: '0 4px', overflow: 'hidden', 'border-radius': 'var(--hetu-radius)', 'white-space': 'nowrap', cursor: 'pointer' }
const CUT = { 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis' }
// The ring is the row's, so the name draws none
const NAME = { ...CUT, ...TEXT, flex: '0 1 auto', border: '0', padding: '1px 2px', 'background-color': 'transparent', cursor: 'pointer', outline: 'none' }
const FOLDER = { ...CUT, flex: '1 1 0', color: 'var(--hetu-color-muted)', 'font-size': '12px' }
const HOVER = { 'background-color': 'var(--hetu-color-surface)' }
const FOCUS = { outline: '2px solid var(--hetu-color-accent)', 'outline-offset': '-2px' }
// The row Enter in the box opens has the background of a chosen row, apart from the ring of a focused one, which Enter
// opens instead. A resting pointer leaves it that background
const SELECTED = { 'background-color': 'var(--hetu-color-selection)' }
const MARKED = { ...ROW, ...SELECTED }
// Grey is too faint on that background
const MARKED_FOLDER = { ...FOLDER, color: 'var(--hetu-color-fg)' }
// No row's id, so Enter opens nothing
const NO_ROW = 'none'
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

export type Look = {
  readonly matches: readonly string[]
  readonly ids: Ids
  readonly status: string | null
  // What the human typed, which the matches are for
  readonly typed: string
  // The path the arrows marked, null for the first row, which one no longer drawn falls back to
  readonly marked: string | null
  // What the input is drawn with
  readonly inputText: string
  // The list's node id, a new one when the list is to be at its top again
  readonly listId: string
}

// The box and the button each carry the note, so a press anywhere on the row, or Enter or Space on the name, is the human
// opening it, which the drawer does. The box takes no focus, and a press on the button stops there, so one press opens
// once. Both tell the plugin of the click. The tip tells the whole path, so two rows whose folder a long name pushes out can be told apart
function rowOf(path: string, id: string, marked: boolean): UiNode {
  const { name, folder } = partsOf(path)
  const drag = { type: 'note' as const, value: path }
  const children: UiNode[] = [{ id: `${id}-name`, kind: 'button', text: shown(name), drag, style: { ...NAME } }]
  if (folder !== '') children.push({ id: `${id}-folder`, kind: 'text', text: shown(folder), style: { ...(marked ? MARKED_FOLDER : FOLDER) } })
  // A cut through a character of two units leaves no half of it
  const tip = shown(path).slice(0, MAX_TIP).toWellFormed()
  return { id, kind: 'box', tip, drag, click: true, style: { ...(marked ? MARKED : ROW) }, hover: { ...(marked ? SELECTED : HOVER) }, focus: { ...FOCUS }, children }
}

export function viewOf(look: Look): UiNode {
  const drawn = look.matches.slice(0, MAX_ROWS)
  look.ids.keep(drawn)
  const at = Math.max(drawn.indexOf(look.marked ?? ''), 0)
  const rows = drawn.map((path, index) => rowOf(path, look.ids.id(path), index === at))
  // hetu opens the named row's note on an Enter only while the input still holds typed
  const enter = { node: rows[at]?.id ?? NO_ROW, typed: look.typed }
  return {
    id: 'root',
    kind: 'box',
    style: { ...ROOT },
    children: [
      // Drawn with what was typed only to empty it afterwards, since hetu changes an input's text when the value drawn
      // changes. A draw answering a keystroke never is, so an older one can't put the input back
      { id: 'filter', kind: 'input', value: look.inputText, placeholder: 'Note name', enter, style: { ...INPUT } },
      ...(look.status === null ? [] : [{ id: 'status', kind: 'text', text: shown(look.status), style: { ...STATUS } } as UiNode]),
      { id: look.listId, kind: 'list', rowHeight: ROW_HEIGHT, rows, style: { ...LIST } },
    ],
  }
}

// What the status line says, null when the rows say it all
export function statusOf(typed: string, matches: number, refused: string | null, listing: boolean): string | null {
  if (listing) return 'Listing notes'
  if (refused !== null) return `Not every note could be listed: ${refused}`
  if (typed.trim() !== '' && matches === 0) return 'No note name matches'
  return null
}
