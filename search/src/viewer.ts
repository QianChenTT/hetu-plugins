import type { PluginContext } from '@hetu/sdk'
import { FrameLines } from '../../shared/frame-lines.ts'
import { type Line, queryOf } from './protocol.ts'
import { threw } from './threw.ts'
import { linesOf, MAX_TEXT } from './view.ts'

// The human's own view: the words typed, the notes holding them and the frames that show them. It lists what search
// finds with no filterReadable, since the human may read every note and search's own read on ** would drop nothing. A
// row's note is opened by its frame through hetu, as the human's only while search may read that note
export class Viewer {
  private readonly ctx: PluginContext
  private readonly search: (text: string) => string[]
  // Whether search hears of no change to the notes and what is told of words typed
  private readonly blind: () => boolean
  private readonly asked: () => void
  private readonly frames: FrameLines<Line>
  private typed = ''
  private ask: string | null = null
  private drawing = false
  private drawAgain = false

  constructor(ctx: PluginContext, search: (text: string) => string[], blind: () => boolean, asked: () => void) {
    this.ctx = ctx
    this.search = search
    this.blind = blind
    this.asked = asked
    this.frames = new FrameLines(ctx, data => this.queried(data), threw)
  }

  start(): void {
    this.frames.start()
    this.ctx.ui.on('view.opened', () => this.draw())
  }

  resync(): void {
    this.frames.resync()
  }

  // Sends every frame what the index holds now
  draw(): void {
    void this.paint().catch(threw)
  }

  private queried(data: unknown): void {
    const query = queryOf(data)
    if (query === null) return
    this.typed = query.text.slice(0, MAX_TEXT)
    this.ask = query.ask
    this.asked()
    this.draw()
  }

  // One draw at a time and one more after it when anything changed meanwhile
  private async paint(): Promise<void> {
    if (this.drawing) {
      this.drawAgain = true
      return
    }
    this.drawing = true
    try {
      do {
        this.drawAgain = false
        await this.frames.show(linesOf(this.typed, this.ask, this.search(this.typed), this.blind()))
      } while (this.drawAgain)
    } finally {
      this.drawing = false
    }
  }
}
