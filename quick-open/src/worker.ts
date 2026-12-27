import { definePlugin, type PluginContext } from '@hetu/sdk'
import { Refresher } from '../../shared/refresh.ts'
import { type Listed, listPaths, rankPaths } from './notes.ts'
import { Ids, MAX_ROWS, MAX_TEXT, statusOf, viewOf } from './view.ts'

// Quick open: a view listing the notes by name as the human types, each row carrying its note, so a click on it, or Enter
// or Space on its name, is the human opening it. It holds luoshu.list alone: it never reads a note and never opens one
// itself. hetu opens the view with the shortcut its manifest declares, puts the cursor in the box, opens the marked
// row's note on Enter there and closes the view on Esc

// The arrows in the view, each moving the marked row by one
const MOVES: Readonly<Record<string, { key: string, by: number }>> = { down: { key: 'ArrowDown', by: 1 }, up: { key: 'ArrowUp', by: -1 } }

// How old the last listing may be before what is typed asks for a new one
export const STALE_MS = 30_000

// Whether text was typed in place of the text before it, as after a Ctrl+P on a view still on screen: hetu selects the
// text then and tells the view nothing. Read from the texts alone, more than one character gone at once or another first
// character, so a word deleted counts too. A character typed or deleted anywhere does not
function typedAnew(before: string, now: string): boolean {
  if (now === '') return false
  return before.length - now.length > 1 || (now[0] !== before[0] && !now.endsWith(before) && !before.endsWith(now))
}

// A throw that is no refusal is a bug here. It is logged, so no task left running ends unhandled
function threw(err: unknown): void {
  console.error('quick-open: a task threw', err)
}

export class QuickOpen {
  private readonly ctx: PluginContext
  private readonly instances = new Set<string>()
  private readonly ids = new Ids()
  private typed = ''
  // The path of the row the arrows marked, null for the first
  private marked: string | null = null
  private listed: Listed = { paths: [], refused: null }
  // The listings asked for, and how many of them a finished one covers. One is owed while they differ
  private wanted = 0
  private covered = 0
  // When the last listing ended, and whether an Enter in the box or a click on a row came since one was asked for.
  // Either leaves the view on screen, which is told nothing at the next Ctrl+P, so what is typed there asks for a listing
  private listedAt = 0
  private relistOnInput = false
  // Whether the human emptied the box since, so the next text there is a new search
  private cleared = false
  // The ranked rows, kept while the text and the listing are the ones they were ranked for
  private ranked: { paths: readonly string[], typed: string, rows: string[] } | null = null
  // How many times the box was emptied, each with a new list, which is at its top
  private emptied = 0
  // One listing at a time, however many ask while it runs
  private readonly refresher = new Refresher(() => this.list().catch(threw))
  // Views off screen again, told by view.hidden, and views the layout opened that were never on screen, which hetu
  // tells nothing about until they are
  private readonly hidden = new Set<string>()
  private readonly unseen = new Set<string>()

  constructor(ctx: PluginContext) {
    this.ctx = ctx
  }

  start(): void {
    this.ctx.ui.on('view.opened', event => this.opened(event.instance))
    this.ctx.ui.on('view.closed', event => {
      this.instances.delete(event.instance)
      this.hidden.delete(event.instance)
      this.unseen.delete(event.instance)
    })
    // hetu keeps the tree of a view it hid, so the box is emptied here for the next time
    this.ctx.ui.on('view.hidden', event => {
      if (!this.instances.has(event.instance)) return
      this.hidden.add(event.instance)
      this.empty()
    })
    // Its names may be old by now, so the notes are listed again, the rows kept meanwhile. view.shown comes
    // on a change of size too, which lists nothing
    this.ctx.ui.on('view.shown', event => {
      const back = this.hidden.delete(event.instance)
      // A listing on its way covers a view never on screen
      const first = this.unseen.delete(event.instance) && this.wanted === this.covered
      if (!back && !first) return
      this.request()
      void this.draw().catch(threw)
    })
    this.ctx.ui.on('view.event', event => {
      const text = event.node === 'filter' && event.type === 'input' && typeof event.value === 'string' ? event.value.slice(0, MAX_TEXT) : null
      if (!this.takes(event.instance)) {
        // The box holds a late text all the same, and hetu empties it only when the value drawn changes. So the text is
        // taken as what the box holds and emptied
        if (text !== null && this.hidden.has(event.instance)) {
          this.typed = text
          this.empty()
        }
        return
      }
      // A click is a row's. Enter in the box sends submit with the text too, which is no typing
      if (event.type === 'click' || event.type === 'submit') this.relistOnInput = true
      if (text === null) return
      const before = this.typed
      this.typed = text
      this.marked = null
      const anew = this.cleared || typedAnew(before, this.typed)
      if (this.typed === '') this.cleared = true
      // Asked for after the text is taken, so every draw from here is for it. A listing owed or running is not asked for
      // again for its age or a new text: an input method's word looks like one too, and many notes take half a minute
      const idle = this.wanted === this.covered
      if (this.relistOnInput || (idle && this.typed !== '' && (anew || Date.now() - this.listedAt > STALE_MS))) this.request()
      void this.draw().catch(threw)
    })
    this.ctx.ui.on('view.command', event => {
      const move = MOVES[event.command]
      if (move !== undefined && this.takes(event.instance)) this.move(move.by)
    })
    void this.ctx.try(this.ctx.ui.views.bind(Object.entries(MOVES).map(([command, { key }]) => ({ key, command }))))
  }

  // Whether what the human did in a view counts: one of the plugin's and not hidden. hetu holds what they did until it
  // knows the plugin's reach and sends view.hidden at once, so it can come after. Nothing is done in a hidden view, and
  // hetu tells view.shown before anything can be again
  private takes(instance: string): boolean {
    return this.instances.has(instance) && !this.hidden.has(instance)
  }

  private request(): void {
    this.relistOnInput = false
    this.cleared = false
    this.wanted++
    this.refresher.request()
  }

  // A view is drawn at once with what is listed, and the notes are listed again
  private opened(instance: string): void {
    this.instances.add(instance)
    // A new view's input is empty
    this.typed = ''
    this.marked = null
    // Asked first, so the draw says a listing is owed
    this.unseen.add(instance)
    this.request()
    void this.draw().catch(threw)
  }

  // The marked row moved by one, stopping at the ends
  private move(by: number): void {
    const drawn = this.matches()
    const to = Math.min(Math.max(drawn.indexOf(this.marked ?? ''), 0) + by, drawn.length - 1)
    this.marked = to > 0 ? drawn[to]! : null
    void this.draw().catch(threw)
  }

  // The box and what was typed emptied, the mark back on the first row
  private empty(): void {
    const held = this.typed
    this.emptied++
    this.typed = ''
    this.marked = null
    // hetu puts an input's text back only when the value drawn changes, so what it holds is drawn first
    if (held !== '') void this.draw(held).catch(threw)
    void this.draw().catch(threw)
  }

  private matches(): string[] {
    const { paths } = this.listed
    if (this.ranked?.paths !== paths || this.ranked.typed !== this.typed) {
      this.ranked = { paths, typed: this.typed, rows: rankPaths(paths, this.typed, MAX_ROWS) }
    }
    return this.ranked.rows
  }

  // The notes listed again while a view is open. The rows of the listing before stay until the new one is whole, and
  // when it is cut short. With none before, each page's rows show as it comes
  private async list(): Promise<void> {
    // What was asked for until now is what this listing answers
    const upTo = this.wanted
    if (this.instances.size === 0) {
      this.covered = upTo
      return
    }
    const before = this.listed.paths
    try {
      await this.draw()
      const listed = await listPaths(args => this.ctx.luoshu.list(args), undefined, paths => {
        if (before.length > 0) return
        this.listed = { paths: [...paths], refused: null }
        void this.draw().catch(threw)
      })
      this.listed = listed.refused !== null && before.length > 0 ? { paths: before, refused: listed.refused } : listed
    } finally {
      // Drawn after a throw too, so no view is left saying it is listing
      this.covered = upTo
      this.listedAt = Date.now()
      await this.draw()
    }
  }

  // inputText is what the input is drawn with
  private async draw(inputText = ''): Promise<void> {
    const matches = this.matches()
    const status = statusOf(this.typed, matches.length, this.listed.refused, this.wanted > this.covered)
    const tree = viewOf({ matches, ids: this.ids, status, typed: this.typed, marked: this.marked, inputText, listId: `rows${this.emptied}` })
    for (const instance of this.instances) await this.ctx.try(this.ctx.ui.views.draw(instance, tree))
  }
}

export default definePlugin({
  start(ctx) {
    new QuickOpen(ctx).start()
  },
})
