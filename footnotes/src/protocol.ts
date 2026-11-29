// What the worker and its frame send each other over the view's port, plain data each way. The worker sends the view's
// lines in pieces (shared/lines.ts)

// A line of the view in the order drawn: words about the note, or a footnote's row with its key, its label, the text in
// its input, whether it is marked and whether its definition is too long to change here
export type Line =
  | { readonly kind: 'words', readonly text: string }
  | { readonly kind: 'footnote', readonly key: string, readonly label: string, readonly text: string, readonly marked: boolean, readonly long: boolean }

// ready asks for the lines, as a frame does once it loads. define changes the definition of the row with that key
export type ToWorker = { type: 'ready' } | { type: 'define', key: string, value: string }

const isText = (value: unknown): value is string => typeof value === 'string'
const record = (data: unknown) => (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>

// A line as the frame takes it, null for anything else
export function lineOf(data: unknown): Line | null {
  const { kind, key, label, text, marked, long } = record(data)
  if (!isText(text)) return null
  if (kind === 'words') return { kind, text }
  if (kind !== 'footnote' || !isText(key) || !isText(label) || typeof marked !== 'boolean' || typeof long !== 'boolean') return null
  return { kind, key, label, text, marked, long }
}

// The frame's change of a definition as the worker takes it, null for anything else
export function defineOf(data: unknown): { key: string, value: string } | null {
  const { type, key, value } = record(data)
  return type === 'define' && isText(key) && isText(value) ? { key, value } : null
}
