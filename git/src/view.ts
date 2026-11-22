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

// The most commits one history.log call gives (MAX_LOG_PAGE in core/api/exec.ts). It takes no cursor, so the view lists
// that many and a full page says older ones may be left out
export const LOG_LIMIT = 200
// What one side of the texts shows past this is left out, and less when the draw call would pass its cap
export const MAX_SHOWN = 128 * 1024
// A draw call takes 1 MiB of plain data (argumentBytes in core/api/limits.ts), as the bridge measures it: 8 a value and
// slot and the UTF-8 bytes of each key and string. Its JSON text, six characters a control character, is held to the
// same, as weigh in the SDK counts the larger of the two. The tree is held to DRAW_BYTES, the rest left for the call
// around it and the operations a diff makes
const DRAW_BYTES = 1024 * 1024 - 16 * 1024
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

// The UTF-8 bytes of the units, as the bridge counts them: half a pair alone is 2, so a pair is the 4 UTF-8 takes
function utf8(unit: number): number {
  if (unit < 0x80) return 1
  return unit < 0x800 || isHigh(unit) || isLow(unit) ? 2 : 3
}

// The bridge's measure of plain data, 8 a value and slot and the UTF-8 bytes of each key and string
function measure(value: unknown): number {
  let bytes = 8
  if (typeof value === 'string') for (let i = 0; i < value.length; i++) bytes += utf8(value.charCodeAt(i))
  else if (Array.isArray(value)) for (const item of value) bytes += 8 + measure(item)
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) bytes += measure(key) - 8 + measure(item)
  }
  return bytes
}

// What a value costs a draw call: the larger of the bridge's measure and its JSON length
function weight(value: unknown): number {
  return Math.max(measure(value), JSON.stringify(value).length)
}

// What the character of units at at adds to a draw call, the larger of its UTF-8 bytes and its JSON length. JSON writes
// a quote, a backslash, backspace, tab, newline, form feed and carriage return in two characters and any other control
// character or half a pair in six
function costOf(text: string, at: number, units: number): number {
  if (units === 2) return 4
  const unit = text.charCodeAt(at)
  if (unit === 0x22 || unit === 0x5c) return 2
  if (unit < 0x20) return unit === 0x08 || unit === 0x09 || unit === 0x0a || unit === 0x0c || unit === 0x0d ? 2 : 6
  if (isHigh(unit) || isLow(unit)) return 6
  return utf8(unit)
}

// What one more node of a side costs a draw call, its slot included, with no text and with the longest cut line
const NODE_COST = weight({ id: 'old99999', kind: 'text', text: '', style: { ...PLAIN } }) + 8
const CUT_COST = weight({ id: 'old-cut', kind: 'text', text: `${Number.MAX_SAFE_INTEGER} more characters left out`, style: { ...MUTED } }) + 8

// The characters the human sees from at on, a pair counted once
function charactersFrom(text: string, at: number): number {
  let count = 0
  for (let i = at; i < text.length; i += unitsAt(text, i)) count++
  return count
}

// The text in nodes of at most CHUNK units, cut at MAX_SHOWN or once it would cost a draw call more than room, with a
// last line saying so. A cut never falls inside a pair, so no node holds half of one
function plain(id: string, title: string, text: string, room: number): UiNode {
  const parts: string[] = []
  let from = 0
  let at = 0
  let spent = CUT_COST
  while (at < text.length) {
    const units = unitsAt(text, at)
    if (at + units > MAX_SHOWN) break
    const over = at + units - from > CHUNK
    const cost = costOf(text, at, units) + (at === from || over ? NODE_COST : 0)
    if (spent + cost > room) break
    if (over) {
      parts.push(text.slice(from, at))
      from = at
    }
    spent += cost
    at += units
  }
  if (at > from) parts.push(text.slice(from, at))
  const children: UiNode[] = [{ id: `${id}-title`, kind: 'text', text: title, style: { ...MUTED } }]
  parts.forEach((part, n) => children.push({ id: `${id}${n}`, kind: 'text', text: part, style: { ...PLAIN } }))
  if (at < text.length) children.push({ id: `${id}-cut`, kind: 'text', text: `${charactersFrom(text, at)} more characters left out`, style: { ...MUTED } })
  return { id, kind: 'scroll', children }
}

// The view: a pick of the open notes, the parked line, the note's commits newest first with a line when they may not be
// all and the picked commit's text beside the note's text as it is, with Restore. The two texts share what the rest of
// the tree leaves of DRAW_BYTES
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
  if (rows.length >= LOG_LIMIT) children.push({ id: 'more', kind: 'text', text: `Only the newest ${LOG_LIMIT} commits are shown`, style: { ...MUTED } })
  const root = (more: UiNode[]): UiNode => ({ id: 'root', kind: 'box', style: { ...ROOT }, children: [...children, ...more] })
  if (look.picked === null) return root([])
  const texts = (old: string, now: string, room: number): UiNode[] => [
    { id: 'texts', kind: 'split', direction: 'row', children: [plain('old', 'At this commit', old, room), plain('now', 'Now', now, room)] },
    { id: 'restore', kind: 'button', text: 'Restore in the editor' },
  ]
  const room = Math.floor((DRAW_BYTES - weight(root(texts('', '', 0)))) / 2)
  return root(texts(look.picked.old, look.picked.now, room))
}

// What the view shows in place of a tree the drawer refused, which it left as it was
export function refusedView(code: string): UiNode {
  return { id: 'root', kind: 'box', style: { ...ROOT }, children: [{ id: 'status', kind: 'text', text: `Draw refused: ${code}`, style: { ...MUTED } }] }
}
