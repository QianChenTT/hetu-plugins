// A throw that isn't a refusal is a bug in the note history view. It is logged, so no promise left running ends unhandled
export function threw(err: unknown): void {
  console.error('note-history: a task threw', err)
}
