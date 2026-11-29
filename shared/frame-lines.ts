import type { PluginContext } from '@hetu/sdk'
import { piecesOf } from './lines.ts'

// A frame not loaded yet, or gone, refuses a post with these and says ready once it loads. Any other refusal, as the
// port's rate or bytes give, sends that frame the lines again RESEND_MS later, at most RESENDS times, unless newer ones
// went to it meanwhile
const NOT_LOADED = new Set(['not-found', 'unavailable'])
const RESEND_MS = 500
const RESENDS = 3

// The worker's side of a view drawn as lines in a frame: each frame of the view gets the lines last shown, once it says
// ready and on each change
export class FrameLines<Line> {
  private readonly ctx: Pick<PluginContext, 'ui' | 'try'>
  // Every other message of a frame
  private readonly heard: (data: unknown) => void
  // Each instance of the view and the seq of the lines last sent to it
  private readonly instances = new Map<string, number>()
  private lines: readonly Line[] | null = null
  private seq = 0

  constructor(ctx: Pick<PluginContext, 'ui' | 'try'>, heard: (data: unknown) => void) {
    this.ctx = ctx
    this.heard = heard
  }

  start(): void {
    this.ctx.ui.on('view.opened', event => {
      // A frame still open from a run before takes this run's lines, one not loaded refuses them
      this.send(event.instance)
    })
    this.ctx.ui.on('view.closed', event => {
      this.instances.delete(event.instance)
    })
    this.ctx.ui.on('view.message', event => {
      if (!this.instances.has(event.instance)) return
      if ((event.data as { type?: unknown } | null)?.type === 'ready') this.send(event.instance)
      else this.heard(event.data)
    })
  }

  // Lines that are those already shown are not sent again
  show(lines: readonly Line[]): void {
    if (this.lines !== null && JSON.stringify(lines) === JSON.stringify(this.lines)) return
    this.lines = lines
    for (const instance of this.instances.keys()) this.send(instance)
  }

  private send(instance: string, resends = 0): void {
    const seq = ++this.seq
    this.instances.set(instance, seq)
    // Every post of one send goes out before any of the next, so a frame gets the pieces in order
    if (this.lines !== null) void this.deliver(instance, piecesOf(this.lines, seq), seq, resends)
  }

  private async deliver(instance: string, pieces: readonly unknown[], seq: number, resends: number): Promise<void> {
    const posted = await Promise.all(pieces.map(piece => this.ctx.try(this.ctx.ui.views.post(instance, piece))))
    const refused = posted.find(result => !result.ok)
    if (refused === undefined || refused.ok || NOT_LOADED.has(refused.refused.code) || resends >= RESENDS) return
    await new Promise(resolve => setTimeout(resolve, RESEND_MS))
    if (this.instances.get(instance) === seq) this.send(instance, resends + 1)
  }
}
