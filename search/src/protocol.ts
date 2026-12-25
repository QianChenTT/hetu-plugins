// What the worker and its frame send each other over the view's port, plain data each way. The worker sends the view's
// lines in pieces and tells it of a resync (shared/lines.ts)

// The words typed in a frame and the number it gave them, no two queries of any frame with the same one
export type Query = { readonly text: string, readonly ask: string }

// What the view shows: the words the lines answer with their number, null while none were typed in this run of the
// worker, the status line while there is one and a row for each note found
export type Line =
  | { readonly kind: 'typed', readonly text: string, readonly ask: string | null }
  | { readonly kind: 'status', readonly text: string }
  | { readonly kind: 'note', readonly path: string }

// ready asks for the lines, as a frame does once it loads. query is the words typed
export type ToWorker = { type: 'ready' } | ({ type: 'query' } & Query)

const record = (data: unknown) => (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>

// A line as the frame takes it, null for anything else
export function lineOf(data: unknown): Line | null {
  const { kind, text, ask, path } = record(data)
  if (kind === 'note') return typeof path === 'string' ? { kind, path } : null
  if (typeof text !== 'string') return null
  if (kind === 'typed') return typeof ask === 'string' || ask === null ? { kind, text, ask } : null
  return kind === 'status' ? { kind, text } : null
}

// The words the frame sends as the worker takes them, null for anything else
export function queryOf(data: unknown): Query | null {
  const { type, text, ask } = record(data)
  return type === 'query' && typeof text === 'string' && typeof ask === 'string' ? { text, ask } : null
}
