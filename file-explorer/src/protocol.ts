import type { Folder } from './tree.ts'

// What the worker and its frame send each other over the view's port, plain data each way

// hetu's cap on one message either way (MAX_FRAME_MESSAGE in core/api/ui-limits.ts). A test holds it to hetu's
export const MAX_MESSAGE_BYTES = 64 * 1024

// One folder's own folders and notes, each by its name in the folder, a note's with .md, in the tree's order
export type Listed = { readonly path: string, readonly folders: string[], readonly notes: string[] }

// The frame shows the root and each folder a tree message lists, a folder listed being an open one. A tree goes in
// pieces, numbered from 0 under one seq, a big folder's names split across pieces in order, and the frame shows it once
// the last piece came. run names the worker's run, whose seq starts again at 1
export type ToFrame =
  | { type: 'tree', run: string, seq: number, part: number, last: boolean, folders: Listed[] }
  | { type: 'status', text: string | null }
  | { type: 'answer', ask: number, ok: true, path: string | null }
  | { type: 'answer', ask: number, ok: false, text: string }

// ready asks for the whole tree, as a frame does once it loads, on a piece missing or on a new run. fold opens or
// closes a folder, the rest are the frame's asks, each answered by its number
export type ToWorker =
  | { type: 'ready' }
  | { type: 'fold', path: string, open: boolean }
  | { type: 'create', ask: number, path: string }
  | { type: 'rename', ask: number, from: string, to: string }
  | { type: 'delete', ask: number, path: string }

// The size hetu holds a message to (core/api/measure.ts): the UTF-8 bytes of every key and string, a surrogate counted
// 2, an array's indexes counted as keys and 8 for every value and every array slot
export function sizeOf(value: unknown): number {
  let bytes = 8
  if (typeof value === 'string') {
    for (let at = 0; at < value.length; at++) {
      const unit = value.charCodeAt(at)
      bytes += unit < 0x80 ? 1 : unit < 0x800 || (unit >= 0xd800 && unit <= 0xdfff) ? 2 : 3
    }
  } else if (Array.isArray(value)) {
    for (const [at, item] of value.entries()) bytes += 8 + String(at).length + sizeOf(item)
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) bytes += sizeOf(key) - 8 + sizeOf(item)
  }
  return bytes
}

// What an item adds to an array at its index
const slot = (at: number, item: unknown) => 8 + String(at).length + sizeOf(item)

// The folders shown: the root, then each open folder whose folders above are open, depth first
function shownFolders(root: Folder, open: ReadonlySet<string>): Folder[] {
  const shown: Folder[] = []
  const walk = (folder: Folder) => {
    shown.push(folder)
    for (const child of folder.folders) if (open.has(child.path)) walk(child)
  }
  walk(root)
  return shown
}

// The tree as the frame shows it with open, in as few pieces as hold it with each within max as hetu measures it. A
// piece is filled name by name, so a folder too big for what is left of one goes on in the next
export function piecesOf(root: Folder, open: ReadonlySet<string>, run: string, seq: number, max = MAX_MESSAGE_BYTES): ToFrame[] {
  const pieces: Extract<ToFrame, { type: 'tree' }>[] = []
  let piece!: Extract<ToFrame, { type: 'tree' }>
  let bytes = 0
  const next = () => {
    piece = { type: 'tree', run, seq, part: pieces.length, last: false, folders: [] }
    pieces.push(piece)
    bytes = sizeOf(piece)
  }
  // The folder's entry in the piece, a new one in a new piece when none fits
  const entry = (path: string): Listed => {
    const held = piece.folders.at(-1)
    if (held?.path === path) return held
    const made: Listed = { path, folders: [], notes: [] }
    if (bytes + slot(piece.folders.length, made) > max) next()
    bytes += slot(piece.folders.length, made)
    piece.folders.push(made)
    return made
  }
  const add = (path: string, list: 'folders' | 'notes', name: string) => {
    let into = entry(path)
    if (bytes + slot(into[list].length, name) > max) {
      next()
      into = entry(path)
    }
    bytes += slot(into[list].length, name)
    into[list].push(name)
  }
  next()
  for (const folder of shownFolders(root, open)) {
    entry(folder.path)
    for (const child of folder.folders) add(folder.path, 'folders', child.name)
    for (const note of folder.notes) add(folder.path, 'notes', note.path.slice(note.path.lastIndexOf('/') + 1))
  }
  piece.last = true
  return pieces
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isAsk = (value: unknown): value is number => Number.isSafeInteger(value)
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText)
const record = (data: unknown): Record<string, unknown> | null => (typeof data === 'object' && data !== null && !Array.isArray(data) ? data as Record<string, unknown> : null)

// A message from the frame as the worker takes it, null for anything else
export function toWorker(data: unknown): ToWorker | null {
  const message = record(data)
  switch (message?.type) {
    case 'ready': return { type: 'ready' }
    case 'fold': return isText(message.path) && typeof message.open === 'boolean' ? { type: 'fold', path: message.path, open: message.open } : null
    case 'create': return isAsk(message.ask) && isText(message.path) ? { type: 'create', ask: message.ask, path: message.path } : null
    case 'rename': return isAsk(message.ask) && isText(message.from) && isText(message.to) ? { type: 'rename', ask: message.ask, from: message.from, to: message.to } : null
    case 'delete': return isAsk(message.ask) && isText(message.path) ? { type: 'delete', ask: message.ask, path: message.path } : null
    default: return null
  }
}

function listed(data: unknown): Listed | null {
  const folder = record(data)
  return folder !== null && isText(folder.path) && texts(folder.folders) && texts(folder.notes) ? { path: folder.path, folders: folder.folders, notes: folder.notes } : null
}

// A message from the worker as the frame takes it, null for anything else
export function toFrame(data: unknown): ToFrame | null {
  const message = record(data)
  switch (message?.type) {
    case 'tree': {
      if (!isText(message.run) || !isAsk(message.seq) || !isAsk(message.part) || typeof message.last !== 'boolean' || !Array.isArray(message.folders)) return null
      const folders = message.folders.map(listed)
      return folders.every(folder => folder !== null) ? { type: 'tree', run: message.run, seq: message.seq, part: message.part, last: message.last, folders } : null
    }
    case 'status': return message.text === null || isText(message.text) ? { type: 'status', text: message.text } : null
    case 'answer': {
      if (!isAsk(message.ask)) return null
      if (message.ok === true) return message.path === null || isText(message.path) ? { type: 'answer', ask: message.ask, ok: true, path: message.path } : null
      return message.ok === false && isText(message.text) ? { type: 'answer', ask: message.ask, ok: false, text: message.text } : null
    }
    default: return null
  }
}
