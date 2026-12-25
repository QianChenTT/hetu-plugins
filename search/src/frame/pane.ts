import { isResync, Joiner } from '../../../shared/lines.ts'
import { neighbour } from '../../../shared/page.ts'
import { runName }from '../../../shared/run.ts'
import { lineOf, type ToWorker } from '../protocol.ts'

// What the pane does outside itself: a message to the worker, answering whether it was sent, and a note opened in front
// as the human's, and the drag tokens dropped
export type Out = { post(data: ToWorker): boolean, open(path: string): void, dropTokens(): void }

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
  // The number of the words in the box, null with none yet, and whether they wait for their answer, so no answer to an
  // older one takes them out of the box
  private ask: string | null = null
  private waiting = false

  constructor(out: Out) {
    this.out = out
  }

  ready(): void {
    this.out.post({ type: 'ready' })
  }

  // Whether there is something new to draw. Lines of a worker that was sent no words are those of one started again when
  // this frame has some, so it is sent them and the lines shown stay until it answers
  receive(data: unknown): boolean {
    if (isResync(data)) {
      this.out.dropTokens()
      return false
    }
    const lines = this.joiner.take(data)
    if (lines === null) return false
    if (this.ask !== null && lines.some(line => line.kind === 'typed' && line.ask === null)) return !this.send(this.ask)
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
    if (this.waiting && this.ask !== ask) return
    this.waiting = false
    this.ask = ask
    this.typed = text
  }

  // Whether the words were sent
  type(text: string): boolean {
    this.typed = text
    return this.send(`${this.run}-${++this.asks}`)
  }

  // Sends the words in the box under that number, the status line saying so when they weren't sent
  private send(ask: string): boolean {
    this.ask = ask
    this.waiting = true
    const sent = this.out.post({ type: 'query', text: this.typed, ask })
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
    return neighbour(path, before, this.paths)
  }
}
