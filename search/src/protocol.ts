// What the worker and its frame send each other over the view's port, plain data each way. The worker sends the view's
// lines in pieces (shared/lines.ts)

// What the view shows: the words the lines answer, the status line while there is one and a row for each note found
export type Line =
  | { readonly kind: 'typed' | 'status', readonly text: string }
  | { readonly kind: 'note', readonly path: string }

// ready asks for the lines, as a frame does once it loads. query is the words typed
export type ToWorker = { type: 'ready' } | { type: 'query', text: string }

const record = (data: unknown) => (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>

// A line as the frame takes it, null for anything else
export function lineOf(data: unknown): Line | null {
  const { kind, text, path } = record(data)
  if (kind === 'note') return typeof path === 'string' ? { kind, path } : null
  return (kind === 'typed' || kind === 'status') && typeof text === 'string' ? { kind, text } : null
}

// The words the frame sends as the worker takes them, null for anything else
export function queryOf(data: unknown): string | null {
  const { type, text } = record(data)
  return type === 'query' && typeof text === 'string' ? text : null
}
