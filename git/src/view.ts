import type { PluginContext, UiNode } from '@hetu/sdk'

export type LogEntry = Awaited<ReturnType<PluginContext['history']['log']>>['commits'][number]
// A commit picked in the list, its text and the open note's text when it was picked
export type Picked = { readonly commit: string, readonly old: string, readonly now: string }

export type Look = {
  // The open notes the plugin reads, by instance, and the one the view shows
  readonly notes: ReadonlyMap<string, string>
  readonly note: string | null
  readonly commits: readonly LogEntry[]
  readonly picked: Picked | null
  // Why history never took the note (D-659), null when it holds its last change or is yet to try
  readonly parked: string | null
  readonly status: string | null
}

// What one side of the texts shows past this is left out, so both fit in the 1 MiB one draw call takes
export const MAX_SHOWN = 128 * 1024
// A text node holds at most MAX_NODE_TEXT
const CHUNK = 4000
const ROW_HEIGHT = 28

const ROOT = { display: 'flex', 'flex-direction': 'column', gap: '6px', height: '100%', padding: '8px', 'box-sizing': 'border-box' }
const MUTED = { color: 'var(--hetu-color-muted)', 'font-size': '12px' }
const ROW = { width: '100%', 'text-align': 'left', border: '0', 'background-color': 'transparent', color: 'var(--hetu-color-fg)', cursor: 'pointer' }
const CHOSEN = { 'background-color': 'var(--hetu-color-selection)' }
const PLAIN = { 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', 'font-family': 'monospace', 'font-size': '12px' }

// The time as history gives it, to the second
export function rowText(entry: LogEntry): string {
  return `${entry.date.slice(0, 19).replace('T', ' ')} · ${entry.author} · committed by ${entry.committer}`
}

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff

// The UTF-16 units of the character at at: 2 for a pair, 1 for anything else, half a pair alone included
function unitsAt(text: string, at: number): number {
  return isHigh(text.charCodeAt(at)) && isLow(text.charCodeAt(at + 1)) ? 2 : 1
}

// The characters the human sees from at on, a pair counted once
function charactersFrom(text: string, at: number): number {
  let count = 0
  for (let i = at; i < text.length; i += unitsAt(text, i)) count++
  return count
}

// The text in nodes of at most CHUNK units, cut at MAX_SHOWN with a last line saying so. A cut never falls inside a
// pair, so no node holds half of one
function plain(id: string, title: string, text: string): UiNode {
  const parts: string[] = []
  let from = 0
  let at = 0
  while (at < text.length) {
    const units = unitsAt(text, at)
    if (at + units > MAX_SHOWN) break
    if (at + units - from > CHUNK) {
      parts.push(text.slice(from, at))
      from = at
    }
    at += units
  }
  if (at > from) parts.push(text.slice(from, at))
  const children: UiNode[] = [{ id: `${id}-title`, kind: 'text', text: title, style: { ...MUTED } }]
  parts.forEach((part, n) => children.push({ id: `${id}${n}`, kind: 'text', text: part, style: { ...PLAIN } }))
  if (at < text.length) children.push({ id: `${id}-cut`, kind: 'text', text: `${charactersFrom(text, at)} more characters left out`, style: { ...MUTED } })
  return { id, kind: 'scroll', children }
}

// The view: a pick of the open notes, the parked line, the note's commits newest first and the picked commit's text
// beside the note's text as it is, with Restore
export function viewOf(look: Look): UiNode {
  if (look.note === null) return { id: 'root', kind: 'box', style: { ...ROOT }, children: [{ id: 'empty', kind: 'text', text: 'Open a note to see its history', style: { ...MUTED } }] }
  const options = [...look.notes].map(([value, text]) => ({ value, text }))
  const children: UiNode[] = [{ id: 'note', kind: 'select', value: look.note, options }]
  if (look.parked !== null) children.push({ id: 'parked', kind: 'text', text: `Not in history: ${look.parked}` })
  if (look.status !== null) children.push({ id: 'status', kind: 'text', text: look.status, style: { ...MUTED } })
  const rows = look.commits.map((entry): UiNode => ({
    id: `c${entry.commit}`, kind: 'button', text: rowText(entry), style: { ...ROW, ...(entry.commit === look.picked?.commit ? CHOSEN : {}) },
  }))
  children.push({ id: 'log', kind: 'list', rowHeight: ROW_HEIGHT, rows, style: { flex: '1 1 0', 'min-height': '0' } })
  if (look.picked !== null) {
    children.push({ id: 'texts', kind: 'split', direction: 'row', children: [plain('old', 'At this commit', look.picked.old), plain('now', 'Now', look.picked.now)] })
    children.push({ id: 'restore', kind: 'button', text: 'Restore in the editor' })
  }
  return { id: 'root', kind: 'box', style: { ...ROOT }, children }
}
