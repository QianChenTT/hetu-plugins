import { definePlugin, type PluginContext } from '@hetu/sdk'
import { Current } from './current.ts'
import { embeds, ImageIndex, isImage, isOutside } from './images.ts'
import { Ids, type Shown, viewOf } from './view.ts'

// A throttled page of the listing is asked for again after a second, for a minute in all
const RETRY_MS = 1000
const WAIT_MS = 60_000
// Changes to image files heard within this long are one listing
const RELIST_MS = 500

type ChangedEvent = { instance: string, version: number }
// The open note's text as last read, read again only once the editor says a newer version exists
type Copy = { instance: string, version: number, text: string }

// A throw that isn't a refusal is a bug in images. It is logged, so no promise left running ends unhandled
function threw(err: unknown): void {
  console.error('images: a task threw', err)
}

// The view under the note showing the images the open note embeds. The note's text comes from the editor, as typed,
// and the images from the core, which serves each one to the view under the plugin's read grant on image files. The
// plugin never holds an image's bytes and can't read a note through the luoshu
export class Images {
  private readonly ctx: PluginContext
  private readonly current: Current
  private readonly instances = new Set<string>()
  private readonly ids = new Ids()
  // The newest version the editor told of each open note
  private readonly versions = new Map<string, number>()
  private index = new ImageIndex()
  private copy: Copy | null = null
  private listing = true
  // Why the last listing ended short, null when it listed every page
  private listProblem: string | null = null
  // Each listing's number, so one that ends after a newer one started keeps nothing
  private listings = 0
  private shownNote: string | null = null
  private drawing = false
  private drawAgain = false
  private relist: ReturnType<typeof setTimeout> | null = null

  constructor(ctx: PluginContext) {
    this.ctx = ctx
    this.current = new Current(ctx.editor, () => this.draw())
  }

  async start(): Promise<void> {
    // Before the current note's handlers, so the version is known when the draw after a change reads it
    this.ctx.editor.on('changed', event => {
      const { instance, version } = event as unknown as ChangedEvent
      this.versions.set(instance, version)
    })
    // An instance id may come back for another note after the editor page reloads, so what was known of it goes
    for (const topic of ['opened', 'closed'] as const) {
      this.ctx.editor.on(topic, event => this.forget((event as { instance: string }).instance))
    }
    this.current.start()
    this.ctx.ui.on('view.opened', event => {
      this.instances.add(event.instance)
      this.draw()
    })
    this.ctx.ui.on('view.closed', event => {
      this.instances.delete(event.instance)
    })
    // A note closed is told only to a plugin that marked it, so the open notes are listed again when the view shows
    this.ctx.ui.on('view.shown', () => void this.current.refresh().then(() => this.draw()).catch(threw))

    // An image added, changed or removed lists the images again. A path-less event waits for the resync that follows.
    // A refused subscribe leaves the images as listed at start
    await this.ctx.try(this.ctx.events.on(['luoshu.changed', 'luoshu.outside'], event => {
      if (event.path === undefined || !isImage(event.path)) return
      // The same path may hold new bytes, which a new node id makes the drawer load
      this.ids.renew(event.path)
      this.listSoon()
    }, {
      onResync: () => this.listSoon(),
    }))

    // After the subscribe, so an image added while it lists is heard
    void this.listImages().then(() => this.current.refresh()).then(() => this.draw()).catch(threw)
  }

  draw(): void {
    void this.paint().catch(threw)
  }

  private forget(instance: string): void {
    this.versions.delete(instance)
    if (this.copy?.instance === instance) this.copy = null
  }

  private listSoon(): void {
    if (this.relist !== null) return
    this.relist = setTimeout(() => {
      this.relist = null
      void this.listImages().then(() => this.draw()).catch(threw)
    }, RELIST_MS)
  }

  // Every page of the listing, which shows only the image files the grant reaches, a throttled page asked for again.
  // Any other refusal keeps what was listed before and says so in the view. A listing a newer one overtook keeps nothing
  private async listImages(): Promise<void> {
    const mine = ++this.listings
    const paths: string[] = []
    let after: string | undefined
    try {
      for (let waited = 0; ;) {
        const page = await this.ctx.try(this.ctx.luoshu.list(after === undefined ? {} : { after }))
        if (mine !== this.listings) return
        if (!page.ok) {
          if (page.refused.code !== 'throttled' || waited >= WAIT_MS) {
            this.listProblem = `Can’t list the images: ${page.refused.code}`
            return
          }
          await new Promise(resolve => setTimeout(resolve, RETRY_MS))
          waited += RETRY_MS
          continue
        }
        paths.push(...page.value.paths)
        if (page.value.next === null) {
          this.index = new ImageIndex(paths)
          this.listProblem = null
          return
        }
        after = page.value.next
      }
    } finally {
      if (mine === this.listings) this.listing = false
    }
  }

  // The open note's text, read again when the editor told of a newer version or another note is open. Null when the
  // read is refused
  private async textOf(instance: string): Promise<string | null> {
    const told = this.versions.get(instance)
    if (this.copy?.instance === instance && (told === undefined || told <= this.copy.version)) return this.copy.text
    const read = await this.ctx.try(this.ctx.editor.read(instance))
    if (!read.ok) {
      this.copy = null
      return null
    }
    this.copy = { instance, version: read.value.version, text: read.value.text }
    return read.value.text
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
        const note = this.current.get()
        if (note?.path !== this.shownNote) {
          this.shownNote = note?.path ?? null
          this.ids.clear()
        }
        const text = note === null ? null : await this.textOf(note.instance)
        const images: Shown[] = note === null || text === null ? [] : embeds(text).map(embed => ({
          embed,
          path: this.index.resolve(embed, note.path),
          outside: embed.kind === 'markdown' && isOutside(embed.target),
        }))
        const status = note !== null && text === null ? `Can’t read ${note.path}` : this.listing ? 'Listing the images' : this.listProblem
        const tree = viewOf({ note: note?.path ?? null, images, status, ids: this.ids })
        for (const instance of this.instances) {
          const drew = await this.ctx.try(this.ctx.ui.views.draw(instance, tree))
          // A tree the drawer refuses is a bug in images, which would leave the view blank with no word why
          if (!drew.ok && drew.refused.code === 'invalid') console.error('images: the drawer refused the view', drew.refused)
        }
      } while (this.drawAgain)
    } finally {
      this.drawing = false
    }
  }
}

// The plugin's start, which hands back the view so a test reaches the seam
export async function startImages(ctx: PluginContext): Promise<Images> {
  const view = new Images(ctx)
  await view.start()
  return view
}

export default definePlugin({
  start: async ctx => {
    await startImages(ctx)
  },
})
