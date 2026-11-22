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

// The text in nodes of CHUNK characters, cut at MAX_SHOWN with a last line saying so
function plain(id: string, title: string, text: string): UiNode {
  const shown = text.slice(0, MAX_SHOWN)
  const children: UiNode[] = [{ id: `${id}-title`, kind: 'text', text: title, style: { ...MUTED } }]
  for (let at = 0; at < shown.length; at += CHUNK) children.push({ id: `${id}${at / CHUNK}`, kind: 'text', text: shown.slice(at, at + CHUNK), style: { ...PLAIN } })
  if (text.length > MAX_SHOWN) children.push({ id: `${id}-cut`, kind: 'text', text: `${text.length - MAX_SHOWN} more characters left out`, style: { ...MUTED } })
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
