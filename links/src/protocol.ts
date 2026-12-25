// What the worker sends its frame over the view's port, plain data, in pieces, and a resync (shared/lines.ts). The frame
// says ready, and listen as the human presses the line that says links can't see the notes' changes

// A line of the view in the order drawn: words about the view, a list's header, a link to no note, whether to a file or
// to nothing, the words that links hears of no change, which a press asks again, or a note's row in the list of notes linking in, of links out or of notes that use an old name
export type Line =
  | { readonly kind: 'words' | 'header' | 'missing' | 'blind', readonly text: string }
  | { readonly kind: 'note', readonly list: 'in' | 'out' | 'old', readonly path: string, readonly text: string }

export type ToWorker = { type: 'ready' } | { type: 'listen' }

// A line as the frame takes it, null for anything else
export function lineOf(data: unknown): Line | null {
  const { kind, list, path, text } = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
  if (typeof text !== 'string') return null
  if (kind === 'words' || kind === 'header' || kind === 'missing' || kind === 'blind') return { kind, text }
  return kind === 'note' && (list === 'in' || list === 'out' || list === 'old') && typeof path === 'string' ? { kind, list, path, text } : null
}
