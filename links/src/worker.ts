import { definePlugin, type PluginContext } from '@hetu/sdk'
import { FrameLines } from '../../shared/frame-lines.ts'
import { Current } from './current.ts'
import { isSpelling, LinkIndex, NOTE } from './links.ts'
import { Marks } from './marks.ts'
import type { Line } from './protocol.ts'
import { linesOf } from './view.ts'

// Reads at start and for a resync go this many at a time, so they never fill the calls the plugin may have in flight
const BATCH = 16
// A throttled page of the listing is asked for again after a second, for a minute in all
const RETRY_MS = 1000
const WAIT_MS = 60_000
// Changes to files that are no note heard within this long are one listing
export const RELIST_MS = 500

// A throw that isn't a refusal is a bug in links. It is logged, so no promise left running ends unhandled
function threw(err: unknown): void {
  console.error('links: a task threw', err)
}

async function start(ctx: PluginContext): Promise<void> {
  const index = new LinkIndex()
  // The frame says nothing the worker acts on
  const frames = new FrameLines<Line>(ctx, () => {}, threw)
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
        await frames.show(linesOf({
          note,
          old: note === null ? { names: [], notes: [] } : index.oldNames(note),
          backlinks: note === null ? [] : index.backlinks(note),
          outgoing: note === null ? [] : index.outgoing(note),
          status: listing ? 'Reading the notes' : null,
        }))
      } while (drawAgain)
    } finally {
      drawing = false
    }
  }
  const draw = () => void paint().catch(threw)

  const current = new Current(ctx.editor, moved => {
    if (moved) draw()
  })

  const marks = new Marks(ctx, index, current, threw)
  // After the index changed
  const changed = () => {
    draw()
    marks.redraw()
  }

  // Reads the note again. One that is gone or no longer the plugin's to read leaves the index, one whose read failed
  // for a passing reason keeps what the index held
  async function refresh(path: string): Promise<void> {
    const read = await ctx.try(ctx.luoshu.read({ path }))
    if (read.ok) {
      // A change of case alone on a disk that knows no case: the old spelling reads as the note's present one
      const spelled = isSpelling(read.value.path, path) ? read.value.path : path
      if (spelled !== path) index.remove(path)
      index.set(spelled, read.value.text)
    }
    else if (['not-found', 'not-granted', 'switched-off'].includes(read.refused.code)) index.remove(path)
  }

  async function readAll(paths: readonly string[]): Promise<void> {
    for (let at = 0; at < paths.length; at += BATCH) await Promise.all(paths.slice(at, at + BATCH).map(refresh))
  }

  // Every page of the listing, a throttled one asked for again. Any other refusal ends it with what was listed
  async function listAll(): Promise<{ paths: string[], whole: boolean }> {
    const paths: string[] = []
    let after: string | undefined
    for (let waited = 0; ;) {
      const page = await ctx.try(ctx.luoshu.list(after === undefined ? {} : { after }))
      if (!page.ok) {
        if (page.refused.code !== 'throttled' || waited >= WAIT_MS) return { paths, whole: false }
        await new Promise(resolve => setTimeout(resolve, RETRY_MS))
        waited += RETRY_MS
        continue
      }
      paths.push(...page.value.paths)
      if (page.value.next === null) return { paths, whole: true }
      after = page.value.next
    }
  }

  // The files that are no note are known by name alone, so a change to one lists again and reads none. A listing cut
  // short leaves them as they were, and one a newer listing overtook keeps nothing
  let relist: ReturnType<typeof setTimeout> | null = null
  let listings = 0
  function filesSoon(): void {
    relist ??= setTimeout(() => {
      relist = null
      const mine = ++listings
      void listAll().then(({ paths, whole }) => {
        if (!whole || mine !== listings) return
        index.setFiles(paths)
        draw()
      }).catch(threw)
    }, RELIST_MS)
  }

  frames.start()
  ctx.ui.on('view.opened', draw)
  // A note closed is told only to a plugin that marked it, so the open notes are listed again when the view shows
  ctx.ui.on('view.shown', () => void current.refresh().then(draw).catch(threw))

  // Before the current note's handlers, so nothing comes before the open a click asks
  marks.start()
  current.start()

  // A path-less event names no note, so it waits for the resync that follows. A refused subscribe leaves the index as
  // the listing at start made it
  await ctx.try(ctx.events.on(['luoshu.changed', 'luoshu.outside'], async event => {
    if (event.path === undefined) return
    if (!event.path.toLowerCase().endsWith(NOTE)) return filesSoon()
    // Only a move by hetu names where the note was. A file that was no note before is no moved note
    const from = event.topic === 'luoshu.changed' && event.from?.toLowerCase().endsWith(NOTE) === true ? event.from : null
    if (from !== null) current.moved(from, event.path)
    await refresh(event.path)
    if (from !== null) index.moved(from, event.path)
    changed()
  }, {
    onResync: () => {
      filesSoon()
      void readAll(index.paths()).then(changed).catch(threw)
    },
  }))

  // After the subscribe, so a change made while it lists is heard
  void (async () => {
    const mine = ++listings
    const { paths } = await listAll()
    if (mine === listings) index.setFiles(paths)
    await readAll(paths.filter(path => path.toLowerCase().endsWith(NOTE)))
    listing = false
    await current.refresh()
    changed()
  })().catch(threw)
}

export default definePlugin({ start })

