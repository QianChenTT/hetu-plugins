import { isResync, Joiner } from '../../../shared/lines.ts'
import { type Line, lineOf, type ToWorker } from '../protocol.ts'

// What the pane does outside itself: a message to the worker, a note opened in front as the human's, the drag
// tokens dropped
export type Out = { post(data: ToWorker): void, open(path: string): void, dropTokens(): void }

// The frame's state with no page under it: the lines the worker sent last. The page draws it and hands it the human's
// clicks and keys
export class Pane {
  lines: readonly Line[] = []
  private readonly out: Out
  private readonly joiner = new Joiner(lineOf)

  constructor(out: Out) {
    this.out = out
  }

  ready(): void {
    this.out.post({ type: 'ready' })
  }

  // Whether the lines are new ones
  receive(data: unknown): boolean {
    if (isResync(data)) {
      this.out.dropTokens()
      return false
    }
    const lines = this.joiner.take(data)
    if (lines === null) return false
    this.lines = lines
    return true
  }

  // A press of the line that says links can't see the notes' changes
  retry(): void {
    if (this.lines.some(line => line.kind === 'blind')) this.out.post({ type: 'listen' })
  }

  // A click on a note's row or Enter on it. A note in no row opens nothing
  activate(path: string): void {
    if (this.lines.some(line => line.kind === 'note' && line.path === path)) this.out.open(path)
  }
}
