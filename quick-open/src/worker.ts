import { definePlugin, type PluginContext } from '@hetu/sdk'
import { filterNames, type Listed, listNames } from './notes.ts'
import { Ids, MAX_ROWS, MAX_TEXT, statusOf, viewOf } from './view.ts'

// Quick open: a view listing the notes by name as the human types, each row carrying its note, so a click on it, or Enter
// or Space on its name, is the human opening it. It holds luoshu.list alone: it never reads a note and never opens one
// itself. Ctrl+P, Cmd+P on macOS, asks the layout to show the view

export const OPEN_KEY = 'Mod-p'
// The command the key is bound to
const SHOW = 'show'
// Esc in a view, from the input or a row, closes it
const CLOSE_KEY = 'Escape'
const CLOSE = 'close'

// A throw that is no refusal is a bug here. It is logged, so no task left running ends unhandled
function threw(err: unknown): void {
  console.error('quick-open: a task threw', err)
}

export class QuickOpen {
  private readonly ctx: PluginContext
  private readonly instances = new Set<string>()
  private readonly ids = new Ids()
  private typed = ''
  private listed: Listed = { names: [], cut: false, refused: null }
  private listing: Promise<void> | null = null
  // One Mod-p at a time, so a second can't drop the view the first opened
  private showing: Promise<void> = Promise.resolve()

  constructor(ctx: PluginContext) {
    this.ctx = ctx
  }

  start(): void {
    this.ctx.ui.on('view.opened', event => {
      this.instances.add(event.instance)
      // A new view's input is empty
      this.typed = ''
      void this.list().catch(threw)
    })
    this.ctx.ui.on('view.closed', event => {
      this.instances.delete(event.instance)
    })
    this.ctx.ui.on('view.event', event => {
      if (!this.instances.has(event.instance) || event.node !== 'filter' || typeof event.value !== 'string') return
      this.typed = event.value.slice(0, MAX_TEXT)
      void this.draw().catch(threw)
    })
    this.ctx.ui.on('view.command', event => {
      if (event.command === CLOSE && this.instances.has(event.instance)) void this.close(event.instance).catch(threw)
    })
    this.ctx.editor.on('command', event => {
      if (event.topic === 'editor.command' && event.command === SHOW) this.showing = this.showing.then(() => this.show()).catch(threw)
    })
    void this.ctx.try(this.ctx.editor.bind([{ key: OPEN_KEY, command: SHOW }]))
    void this.ctx.try(this.ctx.ui.views.bind([{ key: CLOSE_KEY, command: CLOSE }]))
  }

  private async close(instance: string): Promise<void> {
    const closed = await this.ctx.try(this.ctx.ui.views.close(instance))
    if (closed.ok) this.instances.delete(instance)
  }

  // A fresh view the layout shows, in place of the ones open, with the names listed again
  private async show(): Promise<void> {
    for (const instance of [...this.instances]) await this.ctx.try(this.ctx.ui.views.close(instance))
    this.instances.clear()
    this.typed = ''
    const opened = await this.ctx.try(this.ctx.ui.views.open('open'))
    if (!opened.ok) return
    this.instances.add(opened.value)
    await this.list()
  }

  // The names listed again, one listing at a time, then every view drawn
  private list(): Promise<void> {
    this.listing ??= (async () => {
      this.listed = { names: [], cut: false, refused: null }
      await this.draw()
      try {
        this.listed = await listNames(args => this.ctx.luoshu.list(args), undefined, names => {
          this.listed = { names: [...names], cut: false, refused: null }
          void this.draw().catch(threw)
        })
      } finally {
        this.listing = null
      }
      await this.draw()
    })()
    return this.listing
  }

  private async draw(): Promise<void> {
    const matches = filterNames(this.listed.names, this.typed, MAX_ROWS)
    const tree = viewOf({ matches, ids: this.ids, status: statusOf(this.typed, matches.length, this.listed, this.listing !== null) })
    for (const instance of this.instances) await this.ctx.try(this.ctx.ui.views.draw(instance, tree))
  }
}

export default definePlugin({
  start(ctx) {
    new QuickOpen(ctx).start()
  },
})
