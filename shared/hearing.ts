import type { PluginContext, Subscription } from '@hetu/sdk'

// The one subscription by which a plugin hears of the notes' changes, another notes folder among them. Once hetu ends it
// for good nothing is heard until it is made again
export class Hearing {
  // Whether nothing is heard
  blind = false
  private readonly ctx: Pick<PluginContext, 'try'>
  // Subscribes with resync as its onResync and ended as its onEnded
  private readonly subscribe: (resync: () => void, ended: () => void) => Promise<Subscription>
  // Changes were missed or the notes folder is another one, never which
  private readonly heard: () => void
  // Nothing is heard from here on, so none of those comes
  private readonly lost: () => void
  private subscription: Subscription | null = null
  private listening = false

  constructor(ctx: Pick<PluginContext, 'try'>, subscribe: (resync: () => void, ended: () => void) => Promise<Subscription>, heard: () => void, lost: () => void) {
    this.ctx = ctx
    this.subscribe = subscribe
    this.heard = heard
    this.lost = lost
  }

  // A subscribe refused is one that ended. Whether changes are heard from here on, which one that stands until the gate
  // allows it doesn't
  async start(): Promise<boolean> {
    const made = await this.ctx.try(this.make())
    if (made.ok) this.subscription = made.value
    else this.ended()
    return made.ok && made.value.standing.length === 0
  }

  readonly resync = (): void => {
    this.blind = false
    this.heard()
  }

  readonly ended = (): void => {
    this.blind = true
    this.lost()
  }

  // Subscribes again, the one before taken off first. Only for something the human asked, since hetu may ask the human
  // each time. One that stands until the gate allows it starts with a resync of its own
  async again(): Promise<void> {
    if (this.listening) return
    this.listening = true
    try {
      const { subscription } = this
      this.subscription = null
      if (subscription !== null) await this.ctx.try(subscription.off())
      const made = await this.ctx.try(this.make())
      if (!made.ok) return
      this.subscription = made.value
      if (made.value.standing.length === 0) this.resync()
    } finally {
      this.listening = false
    }
  }

  private make(): Promise<Subscription> {
    return this.subscribe(this.resync, this.ended)
  }
}
