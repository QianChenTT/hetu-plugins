import type { UiNode } from '@hetu/sdk'
import type { Outgoing } from './links.ts'

// The most rows drawn in each list. A path is at most 512 characters, so both lists stay far under the nodes and bytes
// one draw may carry
export const MAX_ROWS = 200
// The most a tip may hold, the row's whole path cut to it
const MAX_TIP = 200

// The looks of search's view, in the properties and tokens the drawer takes
const ROOT = { display: 'flex', 'flex-direction': 'column', height: '100%', padding: '8px 4px', 'box-sizing': 'border-box', 'overflow-y': 'auto' }
const HEADER = { padding: '6px 8px 2px', color: 'var(--hetu-color-muted)', 'font-size': '12px', 'font-weight': '600' }
const NOTE = { padding: '4px 8px', color: 'var(--hetu-color-muted)', 'font-size': '12px' }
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
  'flex-shrink': '0',
}
const HOVER = { 'background-color': 'var(--hetu-color-surface)' }
const MISSING = { ...NOTE, 'font-style': 'italic', 'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis' }

// Node ids that stay with a row across draws, so a click names the note of the row it was made on and not the one
// drawn there since. Keyed by list and path, as one note may be in both lists
export class Ids {
  private readonly byKey = new Map<string, string>()
  private readonly byId = new Map<string, string>()
  private n = 0

  id(list: 'in' | 'out', path: string): string {
    const key = `${list} ${path}`
    let id = this.byKey.get(key)
    if (id === undefined) {
      id = `r${++this.n}`
      this.byKey.set(key, id)
      this.byId.set(id, path)
    }
    return id
  }

  path(id: string): string | undefined {
    return this.byId.get(id)
  }

  // Drops the ids of rows no longer drawn
  keep(ids: ReadonlySet<string>): void {
    for (const [key, id] of this.byKey) {
      if (ids.has(id)) continue
      this.byKey.delete(key)
      this.byId.delete(id)
    }
  }
}

// Control characters and the marks that set the direction of text, which could reorder or hide the text around a path,
// each drawn as U+FFFD
const HIDING = /[\p{Cc}\p{Bidi_Control}]/gu

export function shown(text: string): string {
  return text.replace(HIDING, '�')
}

// A note's path as a row shows it: the folder after the name, the .md left out
export function label(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  return shown(folder === '' ? name : `${name} · ${folder}`)
}

// What the view shows: the open note's path, or null with none, the notes linking to it and what it links to
export type Look = {
  readonly note: string | null
  readonly backlinks: readonly string[]
  readonly outgoing: readonly Outgoing[]
  readonly status: string | null
  readonly ids: Ids
}

function counted(title: string, total: number): string {
  return total > MAX_ROWS ? `${title} (first ${MAX_ROWS} of ${total})` : `${title} (${total})`
}

// A header and a button for each note in the list, a link to no note drawn as text that opens nothing
function section(id: string, title: string, rows: readonly { path: string | null, text: string, list: 'in' | 'out' }[], ids: Ids, drawn: Set<string>): UiNode[] {
  const nodes: UiNode[] = [{ id, kind: 'text', text: counted(title, rows.length), style: { ...HEADER } }]
  if (rows.length === 0) nodes.push({ id: `${id}-none`, kind: 'text', text: 'None', style: { ...NOTE } })
  rows.slice(0, MAX_ROWS).forEach((row, at) => {
    if (row.path === null) {
      nodes.push({ id: `${id}-missing-${at}`, kind: 'text', text: shown(`${row.text} (no note)`), style: { ...MISSING } })
      return
    }
    const rowId = ids.id(row.list, row.path)
    drawn.add(rowId)
    nodes.push({ id: rowId, kind: 'button', text: row.text, tip: shown(row.path).slice(0, MAX_TIP), style: { ...ROW }, hover: { ...HOVER } })
  })
  return nodes
}

export function viewOf(look: Look): UiNode {
  const drawn = new Set<string>()
  const children: UiNode[] = []
  if (look.status !== null) children.push({ id: 'status', kind: 'text', text: shown(look.status), style: { ...NOTE } })
  if (look.note === null) {
    children.push({ id: 'empty', kind: 'text', text: 'Open a note to see its links', style: { ...NOTE } })
  } else {
    const backlinks = look.backlinks.map(path => ({ path, text: label(path), list: 'in' as const }))
    const outgoing = look.outgoing.map(link => ({ path: link.path, text: link.path === null ? link.target : label(link.path), list: 'out' as const }))
    children.push(...section('backlinks', 'Linked from', backlinks, look.ids, drawn), ...section('outgoing', 'Links', outgoing, look.ids, drawn))
  }
  look.ids.keep(drawn)
  return { id: 'root', kind: 'box', style: { ...ROOT }, children }
}
