import { Joiner } from '../../../shared/lines.ts'
import { runName } from '../../../shared/run.ts'
import { lineOf, type ToWorker } from '../protocol.ts'

// What the pane does outside itself: a message to the worker, answering whether it was sent, and a note opened in front
// as the human's
export type Out = { post(data: ToWorker): boolean, open(path: string): void }

// Where the keyboard is: on the result of that path, or in the box with null
export type Place = string | null

// The frame's state with no page under it: the words in the box, the status line and the notes found. The page draws it
// and hands it what the human types and the keys
export class Pane {
  typed = ''
  status: string | null = null
  paths: readonly string[] = []
  private readonly out: Out
  private readonly joiner = new Joiner(lineOf)
  // This frame's queries are numbered under a name of its own, so no other frame's answer reads as one of its own
  private readonly run = runName()
  private asks = 0
  // The number of the query sent last while it isn't answered, so no answer to an older one takes its words out of the
  // box
  private unanswered: string | null = null

  constructor(out: Out) {
    this.out = out
  }

  ready(): void {
    this.out.post({ type: 'ready' })
  }

  // Whether the lines are new ones
  receive(data: unknown): boolean {
    const lines = this.joiner.take(data)
    if (lines === null) return false
    this.status = null
    this.paths = lines.flatMap(line => (line.kind === 'note' ? [line.path] : []))
    for (const line of lines) {
      if (line.kind === 'status') this.status = line.text
      else if (line.kind === 'typed') this.answered(line.text, line.ask)
    }
    return true
  }

  // The words the lines answer, which are this box's own, or another view's or an earlier frame's once none of its own
  // wait
  private answered(text: string, ask: string | null): void {
    if (this.unanswered !== null && this.unanswered !== ask) return
    this.unanswered = null
    this.typed = text
  }

  // Whether the words were sent, which the status line says when they weren't
  type(text: string): boolean {
    const ask = `${this.run}-${++this.asks}`
    this.typed = text
    this.unanswered = ask
    const sent = this.out.post({ type: 'query', text, ask })
    if (!sent) this.status = 'Too long to search for'
    return sent
  }

  // A click on a result or Enter on it. A note in no row opens nothing
  activate(path: string): void {
    if (this.paths.includes(path)) this.out.open(path)
  }

  // Where a key goes from a place, null for a key left to the browser: the arrows through the results and back to the
  // box, Home and End to the ends of the results
  move(from: Place, key: string): { to: Place } | null {
    const at = from === null ? -1 : this.paths.indexOf(from)
    if (from !== null && at === -1) return null
    const last = this.paths.length - 1
    if (key === 'ArrowDown' && last >= 0) return { to: this.paths[Math.min(at + 1, last)]! }
    if (from === null) return null
    if (key === 'ArrowUp') return { to: at === 0 ? null : this.paths[at - 1]! }
    if (key === 'Home') return { to: this.paths[0]! }
    return key === 'End' ? { to: this.paths[last]! } : null
  }

  // Where the keyboard stands after new lines: on its result, else on the one now in its place among those drawn before,
  // else on the last, else in the box
  placeAfter(path: string, before: readonly string[]): Place {
    if (this.paths.includes(path)) return path
    return this.paths[Math.min(before.indexOf(path), this.paths.length - 1)] ?? null
  }
}
