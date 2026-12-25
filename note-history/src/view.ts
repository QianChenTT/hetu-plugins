import type { PluginContext, UiNode } from '@hetu/sdk'
import { MESSAGES } from './committer.ts'
import { QUIET_MS } from './schedule.ts'
import { MUTED, plain, weight } from './textPane.ts'

export type LogEntry = Awaited<ReturnType<PluginContext['history']['log']>>['commits'][number]
// A commit picked in the list, its text and the open note's text when it was picked
export type Picked = { readonly commit: string, readonly atCommit: string, readonly inEditor: string }

export type Look = {
  // The open notes the plugin reads, by instance, and the one the view shows
  readonly notes: ReadonlyMap<string, string>
  readonly note: string | null
  readonly commits: readonly LogEntry[]
  readonly picked: Picked | null
  // Why history never took the note (D-659), null when it holds its last change or is yet to try
  readonly parked: string | null
  readonly status: string | null
  // Whether no change of the notes is heard, so no version is kept
  readonly blind?: boolean
}

// The button shown meanwhile, which subscribes again
export const BLIND = 'Note history can’t see changes to your notes, so it keeps no new versions. Try again'

// The most commits one history.log call gives (MAX_LOG_PAGE in core/api/exec.ts). It takes no cursor, so the view lists
// that many and a full page says older ones may be left out
export const LOG_LIMIT = 200
// A draw call takes 1 MiB of plain data (argumentBytes in core/api/limits.ts), as the bridge measures it: 8 a value and
// slot and the UTF-8 bytes of each key and string. Its JSON text, six characters a control character, is held to the
// same, as weigh in the SDK counts the larger of the two. The tree is held to DRAW_BYTES, the rest left for the call
// around it and the operations a diff makes
const DRAW_BYTES = 1024 * 1024 - 16 * 1024
const ROW_HEIGHT = 28
// A select takes this many options of this many characters (core/api/ui.ts), and a path may be 512
const MAX_OPTIONS = 200
const MAX_OPTION_TEXT = 200

const ROOT = { display: 'flex', 'flex-direction': 'column', gap: '6px', height: '100%', padding: '8px', 'box-sizing': 'border-box' }
const ROW = { width: '100%', 'text-align': 'left', border: '0', 'background-color': 'transparent', color: 'var(--hetu-color-fg)', cursor: 'pointer' }
// The drawer places each row at ROW_HEIGHT, so a row's words stay on one line and are cut where the pane ends
const ONE_LINE = { 'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis' }
const CHOSEN = { 'background-color': 'var(--hetu-color-selection)' }

// The names history puts on a commit: this plugin's id on its own, and the door's as the committer of a commit made on an
// agent's call, whose author is the agent's client id, # and the session's number
const SELF = 'note-history'
const DOOR = 'mcp-http-handler'
// What a row says of each of this plugin's own commits, by why it was made. A change that went unheard, and one kept as
// hetu closed or started, may have come from outside too, so their rows say neither
const SAID: Record<keyof typeof MESSAGES, string> = {
  quiet: 'Edited in hetu',
  outside: 'Changed outside hetu',
  stop: 'Kept when hetu closed',
  start: 'Kept when hetu started',
  dropped: 'Kept after missed events',
  baseline: 'Kept as on disk',
  reopened: 'Kept as on disk',
}

// Anyone with a commit grant writes its own message and author, so the message counts only on a commit that names this
// plugin as both
function saidOf({ author, committer, message }: LogEntry): string {
  if (committer === DOOR) return `Edited in hetu by ${author.split('#')[0]}`
  // The committer comes first, as the author is free text of any length that a narrow pane may cut
  if (committer !== SELF || author !== SELF) return author === committer ? `Recorded by ${committer}` : `Recorded by ${committer} for ${author}`
  const cause = (Object.keys(MESSAGES) as (keyof typeof MESSAGES)[]).find(one => MESSAGES[one] === message)
  return cause === undefined ? 'Kept by history' : SAID[cause]
}

// The time first, to the second, so what follows it is read before a narrow pane cuts the row
export function rowText(entry: LogEntry): string {
  return `${entry.date.slice(0, 19).replace('T', ' ')} · ${saidOf(entry)}`
}

// The open notes the select offers: the newest opened that fit with the note shown kept among them, each path cut from
// its start so its name stays. A cut never leaves half a pair at the start
function optionsOf(notes: ReadonlyMap<string, string>, note: string): { value: string, text: string }[] {
  let listed = [...notes]
  if (listed.length > MAX_OPTIONS) {
    const shown = listed.find(([value]) => value === note)
    listed = listed.slice(-MAX_OPTIONS)
    if (shown !== undefined && !listed.includes(shown)) listed = [shown, ...listed.slice(1)]
  }
  return listed.map(([value, path]) => {
    if (path.length <= MAX_OPTION_TEXT) return { value, text: path }
    const end = path.slice(-(MAX_OPTION_TEXT - 1))
    const code = end.charCodeAt(0)
    return { value, text: `…${code >= 0xdc00 && code <= 0xdfff ? end.slice(1) : end}` }
  })
}

// The view: the button while no change is heard, a pick of the open notes, the parked line, the note's commits newest
// first with a line when they may not be all and the picked commit's text beside the note's text as it is, with Restore.
// While no change is heard it has no Restore and no parked line, as either may be of another notes folder. The two texts
// share what the rest of the tree leaves of DRAW_BYTES
export function viewOf(look: Look): UiNode {
  const blind: UiNode[] = look.blind === true ? [{ id: 'listen', kind: 'button', text: BLIND, style: { ...ROW } }] : []
  if (look.note === null) return { id: 'root', kind: 'box', style: { ...ROOT }, children: [...blind, { id: 'empty', kind: 'text', text: 'Open a note to see its history', style: { ...MUTED } }] }
  const options = optionsOf(look.notes, look.note)
  const children: UiNode[] = [...blind, { id: 'note', kind: 'select', value: look.note, options }]
  if (look.parked !== null && look.blind !== true) children.push({ id: 'parked', kind: 'text', text: `Not in history: ${look.parked}` })
  if (look.status !== null) children.push({ id: 'status', kind: 'text', text: look.status, style: { ...MUTED } })
  // A note's first commit comes QUIET_MS after its last save, and each save until then starts that wait again
  if (look.commits.length === 0 && look.status === null && look.parked === null && look.blind !== true) {
    children.push({ id: 'no-history', kind: 'text', text: `No history yet, the first version is kept once ${QUIET_MS / 1000} seconds pass with no save`, style: { ...MUTED } })
  }
  const rows = look.commits.map((entry): UiNode => ({
    id: `c${entry.commit}`, kind: 'button', text: rowText(entry), style: { ...ROW, ...ONE_LINE, ...(entry.commit === look.picked?.commit ? CHOSEN : {}) },
  }))
  children.push({ id: 'log', kind: 'list', rowHeight: ROW_HEIGHT, rows, style: { flex: '1 1 0', 'min-height': '0' } })
  if (rows.length >= LOG_LIMIT) children.push({ id: 'more', kind: 'text', text: `Only the newest ${LOG_LIMIT} commits are shown`, style: { ...MUTED } })
  const root = (more: UiNode[]): UiNode => ({ id: 'root', kind: 'box', style: { ...ROOT }, children: [...children, ...more] })
  if (look.picked === null) return root([])
  const texts = (old: string, now: string, room: number): UiNode[] => [
    { id: 'texts', kind: 'split', direction: 'row', children: [plain('old', 'At this commit', old, room), plain('now', 'Now', now, room)] },
    ...(look.blind === true ? [] : [{ id: 'restore', kind: 'button' as const, text: 'Restore in the editor' }]),
  ]
  const room = Math.floor((DRAW_BYTES - weight(root(texts('', '', 0)))) / 2)
  return root(texts(look.picked.atCommit, look.picked.inEditor, room))
}

// What the view shows in place of a tree the drawer refused, which it left as it was
export function refusedView(code: string): UiNode {
  return { id: 'root', kind: 'box', style: { ...ROOT }, children: [{ id: 'status', kind: 'text', text: `Draw refused: ${code}`, style: { ...MUTED } }] }
}
