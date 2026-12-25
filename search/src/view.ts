import type { Line } from './protocol.ts'

// The most rows drawn
export const MAX_ROWS = 200
// The most text typed, a longer paste in the input is cut to it
export const MAX_TEXT = 4000

// What the status line says while search hears of no change to the notes, another notes folder among them
export const BLIND = 'Search can’t see changes to your notes. Type to try again'

// What the status line says of a search that found total notes, null before any word is typed
export function counted(typed: string, total: number): string | null {
  if (typed.trim() === '') return null
  if (total === 0) return 'No note holds every word'
  if (total > MAX_ROWS) return `First ${MAX_ROWS} of ${total} notes`
  return total === 1 ? '1 note' : `${total} notes`
}

// The words typed with their number, the status line and each note found, up to MAX_ROWS
export function linesOf(typed: string, ask: string | null, hits: readonly string[], blind = false): Line[] {
  const status = blind ? BLIND : counted(typed, hits.length)
  return [
    { kind: 'typed', text: typed, ask },
    ...(status === null ? [] : [{ kind: 'status' as const, text: status }]),
    ...hits.slice(0, MAX_ROWS).map(path => ({ kind: 'note' as const, path })),
  ]
}
