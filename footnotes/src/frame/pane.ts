import { Joiner } from '../../../shared/lines.ts'
import { neighbour } from '../../../shared/page.ts'
import { type Line, lineOf, type ToWorker } from '../protocol.ts'

// The input the keyboard stands in after a draw, the neighbour of one gone. A key is its note's own, so with none left
// the rows are another note's, where what the human types on must not land, and it is null
export function placeAfter(key: string, before: readonly string[], after: readonly string[]): string | null {
  return after.some(each => before.includes(each)) ? neighbour(key, before, after) : null
}

// The frame's state with no page under it: the lines the worker sent last and the text typed in a row's input and not
// yet sent, by the row's key. The page draws it and hands it what the human types
export class Pane {
  lines: readonly Line[] = []
  // Answers whether the message was sent
  private readonly post: (data: ToWorker) => boolean
  private readonly joiner = new Joiner(lineOf)
  private readonly drafts = new Map<string, string>()
  // The rows whose text was too long to send
  private readonly tooLong = new Set<string>()

  constructor(post: (data: ToWorker) => boolean) {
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

  // Enter sends what the row holds, typed or not, so an empty one gets its definition. Text too long to send stays the
  // row's draft
  entered(key: string, value: string): void {
    if (this.post({ type: 'define', key, value })) {
      this.drafts.delete(key)
      this.tooLong.delete(key)
    } else {
      this.drafts.set(key, value)
      this.tooLong.add(key)
    }
  }

  // What the view says of text too long to send while its row is there, the first row's of them, null with none
  get status(): string | null {
    for (const line of this.lines) if (line.kind === 'footnote' && this.tooLong.has(line.key)) return `Can’t send ${line.label}: too long`
    return null
  }

  // The input left sends what was typed since
  left(key: string): void {
    const value = this.drafts.get(key)
    if (value !== undefined) this.entered(key, value)
  }
}
