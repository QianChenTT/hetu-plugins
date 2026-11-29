import { Joiner } from '../../../shared/lines.ts'
import { type Line, lineOf, type ToWorker } from '../protocol.ts'

// The frame's state with no page under it: the lines the worker sent last and the text typed in a row's input and not
// yet sent, by the row's key. The page draws it and hands it what the human types
export class Pane {
  lines: readonly Line[] = []
  private readonly post: (data: ToWorker) => void
  private readonly joiner = new Joiner(lineOf)
  private readonly drafts = new Map<string, string>()

  constructor(post: (data: ToWorker) => void) {
    this.post = post
  }

  ready(): void {
    this.post({ type: 'ready' })
  }

  // Whether the lines are new ones. Text typed in a row gone goes with it
  receive(data: unknown): boolean {
    const lines = this.joiner.take(data)
    if (lines === null) return false
    this.lines = lines
    const keys = new Set(lines.flatMap(line => (line.kind === 'footnote' ? [line.key] : [])))
    for (const key of this.drafts.keys()) if (!keys.has(key)) this.drafts.delete(key)
    return true
  }

  // Whether the row holds text not yet sent, which no new lines take away
  drafting(key: string): boolean {
    return this.drafts.has(key)
  }

  typed(key: string, value: string): void {
    this.drafts.set(key, value)
  }

  // Enter sends what the row holds, typed or not, so an empty one gets its definition
  entered(key: string, value: string): void {
    this.drafts.delete(key)
    this.post({ type: 'define', key, value })
  }

  // The input left sends what was typed since
  left(key: string): void {
    const value = this.drafts.get(key)
    if (value !== undefined) this.entered(key, value)
  }
}
