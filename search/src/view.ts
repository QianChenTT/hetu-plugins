import type { Line } from './protocol.ts'

// The most rows drawn
export const MAX_ROWS = 200
// The most text typed, a longer paste in the input is cut to it
export const MAX_TEXT = 4000

// What the status line says of a search that found total notes, null before any word is typed
export function counted(typed: string, total: number): string | null {
  if (typed.trim() === '') return null
  if (total === 0) return 'No note holds every word'
  if (total > MAX_ROWS) return `First ${MAX_ROWS} of ${total} notes`
  return total === 1 ? '1 note' : `${total} notes`
}

// The words typed, the status line and each note found, up to MAX_ROWS
export function linesOf(typed: string, hits: readonly string[]): Line[] {
  const status = counted(typed, hits.length)
  return [
    { kind: 'typed', text: typed },
    ...(status === null ? [] : [{ kind: 'status' as const, text: status }]),
    ...hits.slice(0, MAX_ROWS).map(path => ({ kind: 'note' as const, path })),
  ]
}
