import { definePlugin, type PluginContext, type UiEvent } from '@hetu/sdk'
import { Current } from './current.ts'
import { LinkIndex, NOTE } from './links.ts'
import { Ids, viewOf } from './view.ts'

// Reads at start and for a resync go this many at a time, so they never fill the calls the plugin may have in flight
const BATCH = 16
// A throttled page of the listing is asked for again after a second, for a minute in all
const RETRY_MS = 1000
const WAIT_MS = 60_000

type ViewEvent = Extract<UiEvent, { topic: 'view.event' }>

// A throw that isn't a refusal is a bug in links. It is logged, so no promise left running ends unhandled
function threw(err: unknown): void {
  console.error('links: a task threw', err)
}

async function start(ctx: PluginContext): Promise<void> {
  const index = new LinkIndex()
  const ids = new Ids()
  const instances = new Set<string>()
  // What the last click came to, shown until the current note changes
  let told: string | null = null
  let listing = true

  let drawing = false
  let drawAgain = false
  // One draw at a time and one more after it when anything changed meanwhile
  async function paint(): Promise<void> {
    if (drawing) {
      drawAgain = true
      return
    }
    drawing = true
    try {
      do {
        drawAgain = false
        const note = current.get()?.path ?? null
        const tree = viewOf({
          note,
          backlinks: note === null ? [] : index.backlinks(note),
          outgoing: note === null ? [] : index.outgoing(note),
          status: told ?? (listing ? 'Reading the notes' : null),
          ids,
        })
        for (const instance of instances) await ctx.try(ctx.ui.views.draw(instance, tree))
      } while (drawAgain)
    } finally {
      drawing = false
    }
  }
  const draw = () => void paint().catch(threw)

  const current = new Current(ctx.editor, moved => {
    if (!moved) return
    told = null
    draw()
  })

  // Reads the note again. One that is gone or no longer the plugin's to read leaves the index, one whose read failed
  // for a passing reason keeps what the index held
  async function refresh(path: string): Promise<void> {
    const read = await ctx.try(ctx.luoshu.read({ path }))
    if (read.ok) index.set(path, read.value.text)
    else if (['not-found', 'not-granted', 'switched-off'].includes(read.refused.code)) index.remove(path)
  }

  async function readAll(paths: readonly string[]): Promise<void> {
    for (let at = 0; at < paths.length; at += BATCH) await Promise.all(paths.slice(at, at + BATCH).map(refresh))
  }

  // Every page of the listing, a throttled one asked for again. Any other refusal ends it with what was listed
  async function listAll(): Promise<string[]> {
    const paths: string[] = []
    let after: string | undefined
    for (let waited = 0; ;) {
      const page = await ctx.try(ctx.luoshu.list(after === undefined ? {} : { after }))
      if (!page.ok) {
        if (page.refused.code !== 'throttled' || waited >= WAIT_MS) return paths
        await new Promise(resolve => setTimeout(resolve, RETRY_MS))
        waited += RETRY_MS
        continue
      }
      paths.push(...page.value.paths)
      if (page.value.next === null) return paths
      after = page.value.next
    }
  }

  ctx.ui.on('view.opened', event => {
    instances.add(event.instance)
    draw()
  })
  ctx.ui.on('view.closed', event => {
    instances.delete(event.instance)
  })
  // A note closed is told only to a plugin that marked it, so the open notes are listed again when the view shows
  ctx.ui.on('view.shown', () => void current.refresh().then(draw).catch(threw))
  ctx.ui.on('view.event', event => void clicked(event).catch(threw))

  async function clicked(event: ViewEvent): Promise<void> {
    if (!instances.has(event.instance) || event.type !== 'click') return
    const path = ids.path(event.node)
    if (path === undefined) return
    const opened = await ctx.try(ctx.editor.open(path))
    told = opened.ok ? null : `Can’t open ${path}: ${opened.refused.code}`
    await paint()
  }

  current.start()

  // A path-less event names no note, so it waits for the resync that follows. A refused subscribe leaves the index as
  // the listing at start made it
  await ctx.try(ctx.events.on(['luoshu.changed', 'luoshu.outside'], async event => {
    if (event.path === undefined || !event.path.toLowerCase().endsWith(NOTE)) return
    await refresh(event.path)
    draw()
  }, {
    onResync: () => void readAll(index.paths()).then(draw).catch(threw),
  }))

  // After the subscribe, so a change made while it lists is heard
  void (async () => {
    const listed = await listAll()
    await readAll(listed.filter(path => path.toLowerCase().endsWith(NOTE)))
    listing = false
    await current.refresh()
    draw()
  })().catch(threw)
}

export default definePlugin({ start })

