import { definePlugin, type PluginContext } from '@hetu/sdk'
import { Refresher } from '../../shared/refresh.ts'
import { type Listed, listPaths, rankPaths } from './notes.ts'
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
  private listed: Listed = { paths: [], refused: null }
  private listing = false
  // One listing at a time, however many ask while it runs
  private readonly refresher = new Refresher(() => this.list().catch(threw))
  // The view Mod-p asked a listing for before hetu told it opened, so that telling asks for no second one
  private asked: string | null = null
  // One Mod-p at a time, so a second can't drop the view the first opened
  private showing: Promise<void> = Promise.resolve()

  constructor(ctx: PluginContext) {
    this.ctx = ctx
  }

  start(): void {
    this.ctx.ui.on('view.opened', event => {
      const asked = event.instance === this.asked
      this.asked = null
      this.opened(event.instance, !asked)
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

  // A view is drawn at once with what is listed, and the notes are listed again unless that was asked for it already
  private opened(instance: string, list: boolean): void {
    this.instances.add(instance)
    // A new view's input is empty
    this.typed = ''
    // Asked first, so a listing that starts now is what the draw says
    if (list) this.refresher.request()
    void this.draw().catch(threw)
  }

  private async close(instance: string): Promise<void> {
    const closed = await this.ctx.try(this.ctx.ui.views.close(instance))
    if (closed.ok) this.instances.delete(instance)
  }

  // A fresh view the layout shows, in place of the ones open, with the notes listed again. Nothing here waits for the
  // listing, so the next Mod-p never does
  private async show(): Promise<void> {
    for (const instance of [...this.instances]) await this.ctx.try(this.ctx.ui.views.close(instance))
    this.instances.clear()
    this.typed = ''
    const opened = await this.ctx.try(this.ctx.ui.views.open('open'))
    if (!opened.ok) return
    // hetu tells view.opened of this view too, before or after this answer
    if (this.instances.has(opened.value)) return
    this.asked = opened.value
    this.opened(opened.value, true)
  }

  // The notes listed again while a view is open. The rows of the listing before stay until the new one is whole, and
  // when it is cut short. With none before, each page's rows show as it comes
  private async list(): Promise<void> {
    if (this.instances.size === 0) return
    const before = this.listed.paths
    this.listing = true
    try {
      await this.draw()
      const listed = await listPaths(args => this.ctx.luoshu.list(args), undefined, paths => {
        if (before.length > 0) return
        this.listed = { paths: [...paths], refused: null }
        void this.draw().catch(threw)
      })
      this.listed = listed.refused !== null && before.length > 0 ? { paths: before, refused: listed.refused } : listed
    } finally {
      this.listing = false
    }
    await this.draw()
  }

  private async draw(): Promise<void> {
    const matches = rankPaths(this.listed.paths, this.typed, MAX_ROWS)
    const tree = viewOf({ matches, ids: this.ids, status: statusOf(this.typed, matches.length, this.listed.refused, this.listing) })
    for (const instance of this.instances) await this.ctx.try(this.ctx.ui.views.draw(instance, tree))
  }
}

export default definePlugin({
  start(ctx) {
    new QuickOpen(ctx).start()
  },
})
