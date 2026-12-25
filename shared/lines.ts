import { MAX_MESSAGE_BYTES, sizeOf, slot } from './size.ts'

// A view's lines as a worker sends them to its frame: whole each time, in pieces numbered from 0 under one seq, which
// the frame shows once the last piece came

export type Piece<Line> = { type: 'lines', seq: number, part: number, last: boolean, lines: Line[] }

// What a worker sends beside the lines at a resync, so its frame drops the drag tokens it holds
export const RESYNC = { type: 'resync' } as const
export const isResync = (data: unknown) => (data as { type?: unknown } | null)?.type === RESYNC.type

// The lines in as few pieces as hold them, each within max as hetu measures it. A line must fit in a piece by itself
export function piecesOf<Line>(lines: readonly Line[], seq: number, max = MAX_MESSAGE_BYTES): Piece<Line>[] {
  const pieces: Piece<Line>[] = []
  let piece!: Piece<Line>
  let bytes = 0
  const next = () => {
    piece = { type: 'lines', seq, part: pieces.length, last: false, lines: [] }
    pieces.push(piece)
    bytes = sizeOf(piece)
  }
  next()
  for (const line of lines) {
    if (piece.lines.length > 0 && bytes + slot(piece.lines.length, line) > max) next()
    bytes += slot(piece.lines.length, line)
    piece.lines.push(line)
  }
  piece.last = true
  return pieces
}

// The frame's side: pieces put together. A piece refused on its way leaves lines missing, so the rest of that send is
// dropped, and the worker sends it again. Every send comes in order, so a first piece always starts a new one
export class Joiner<Line> {
  private readonly line: (data: unknown) => Line | null
  private held: { seq: number, parts: number, lines: Line[] } | null = null

  // line reads one line from plain data, null for anything else
  constructor(line: (data: unknown) => Line | null) {
    this.line = line
  }

  // The whole lines once their last piece came, null until then and for anything that is no piece
  take(data: unknown): Line[] | null {
    const { type, seq, part, last, lines } = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
    if (type !== 'lines' || !Number.isSafeInteger(seq) || !Number.isSafeInteger(part) || typeof last !== 'boolean' || !Array.isArray(lines)) return null
    const read = lines.map(this.line)
    if (!read.every(line => line !== null)) return null
    if (part === 0) this.held = { seq: seq as number, parts: 0, lines: [] }
    const { held } = this
    if (held === null || seq !== held.seq || part !== held.parts) {
      this.held = null
      return null
    }
    held.parts++
    held.lines.push(...read as Line[])
    if (!last) return null
    this.held = null
    return held.lines
  }
}
