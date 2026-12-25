import type { PluginContext } from '@hetu/sdk'
import { piecesOf, RESYNC } from './lines.ts'

// A frame not loaded yet, or gone, refuses a post with these and says ready once it loads. Any other refusal, as the
// port's rate or bytes give, sends that frame the lines again RESEND_MS later, at most RESENDS times, unless newer ones
// went to it meanwhile. Given up on, they go again when the same lines are shown again or the view shows
const NOT_LOADED = new Set(['not-found', 'unavailable'])
const RESEND_MS = 500
const RESENDS = 3

// The worker's side of a view drawn as lines in a frame: each frame of the view gets the lines last shown, once it says
// ready and on each change
export class FrameLines<Line> {
  private readonly ctx: Pick<PluginContext, 'ui' | 'try'>
  // Every other message of a frame
  private readonly heard: (data: unknown) => void
  // A throw that is no refusal, since nothing waits on most sends
  private readonly threw: (err: unknown) => void
  // Each instance of the view and the seq of the lines last sent to it
  private readonly instances = new Map<string, number>()
  // Those whose lines were given up on
  private readonly missed = new Set<string>()
  private lines: readonly Line[] | null = null
  private seq = 0

  constructor(ctx: Pick<PluginContext, 'ui' | 'try'>, heard: (data: unknown) => void, threw: (err: unknown) => void) {
    this.ctx = ctx
    this.heard = heard
    this.threw = threw
  }

  start(): void {
    this.ctx.ui.on('view.opened', event => {
      // A frame still open from a run before takes this run's lines, one not loaded refuses them
      void this.send(event.instance)
    })
    this.ctx.ui.on('view.closed', event => {
      this.instances.delete(event.instance)
      this.missed.delete(event.instance)
    })
    this.ctx.ui.on('view.shown', event => {
      if (this.missed.has(event.instance)) void this.send(event.instance)
    })
    this.ctx.ui.on('view.message', event => {
      if (!this.instances.has(event.instance)) return
      if ((event.data as { type?: unknown } | null)?.type === 'ready') void this.send(event.instance)
      else this.heard(event.data)
    })
  }

  // Tells each frame of a resync, ahead of any lines shown after it
  resync(): void {
    for (const instance of this.instances.keys()) void this.ctx.try(this.ctx.ui.views.post(instance, RESYNC)).catch(this.threw)
  }

  // Lines that are those already shown are sent again only where they were given up on. Done once hetu answered every
  // post, so a caller that waits sends no faster than hetu takes them
  async show(lines: readonly Line[]): Promise<void> {
    const same = this.lines !== null && JSON.stringify(lines) === JSON.stringify(this.lines)
    this.lines = lines
    await Promise.all([...(same ? this.missed : this.instances.keys())].map(instance => this.send(instance)))
  }

  private send(instance: string, resends = 0): Promise<void> {
    return this.deliver(instance, resends).catch(this.threw)
  }

  private async deliver(instance: string, resends: number): Promise<void> {
    const seq = ++this.seq
    this.instances.set(instance, seq)
    this.missed.delete(instance)
    if (this.lines === null) return
    // Every post of one send goes out before any of the next, so a frame gets the pieces in order
    const posted = await Promise.all(piecesOf(this.lines, seq).map(piece => this.ctx.try(this.ctx.ui.views.post(instance, piece))))
    const refused = posted.find(result => !result.ok)
    if (refused === undefined || refused.ok || NOT_LOADED.has(refused.refused.code)) return
    if (resends >= RESENDS) {
      if (this.instances.get(instance) === seq) this.missed.add(instance)
      return
    }
    setTimeout(() => {
      if (this.instances.get(instance) === seq) void this.send(instance, resends + 1)
    }, RESEND_MS)
  }
}
