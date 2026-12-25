import { definePlugin, type PluginContext } from '@hetu/sdk'
import { FrameLines } from '../../shared/frame-lines.ts'
import { Refresher } from '../../shared/refresh.ts'
import { Reread } from '../../shared/reread.ts'
import { Current } from './current.ts'
import { isSpelling, LinkIndex, NOTE } from './links.ts'
import { Marks } from './marks.ts'
import type { Line } from './protocol.ts'
import { linesOf } from './view.ts'

// A throttled page of the listing is asked for again after a second, for a minute in all
const RETRY_MS = 1000
const WAIT_MS = 60_000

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

  const isNote = (path: string) => path.toLowerCase().endsWith(NOTE)

  // One that is gone or no longer the plugin's to read leaves the index. One whose read failed for a passing reason
  // keeps what the index held, which after a resync is nothing, and is read again later
  const notes = new Reread<{ path: string, text: string }>({
    read: path => ctx.try(ctx.luoshu.read({ path })),
    found: (path, note) => {
      // A change of case alone on a disk that knows no case: the old spelling reads as the note's present one
      const spelled = isSpelling(note.path, path) ? note.path : path
      if (spelled !== path) index.remove(path)
      index.set(spelled, note.text)
    },
    gone: path => index.remove(path),
    drained: () => changed(),
    list: () => files.request(),
    threw,
  })

  // Every page of the listing, a throttled one asked for again. Any other refusal ends it with what was listed
  async function listAll(): Promise<{ paths: string[], refused: string | null }> {
    const paths: string[] = []
    let after: string | undefined
    for (let waited = 0; ;) {
      const page = await ctx.try(ctx.luoshu.list(after === undefined ? {} : { after }))
      if (!page.ok) {
        if (page.refused.code !== 'throttled' || waited >= WAIT_MS) return { paths, refused: page.refused.code }
        await new Promise(resolve => setTimeout(resolve, RETRY_MS))
        waited += RETRY_MS
        continue
      }
      paths.push(...page.value.paths)
      if (page.value.next === null) return { paths, refused: null }
      after = page.value.next
    }
  }

  // The files that are no note are known by name alone, so a change to one lists again. One listing runs at a time,
  // the one at start among them. Each reads the notes it names that the index lacks, all of them at start. A later one
  // cut short leaves the files as they were, the one at start keeps what it got
  let listed!: () => void
  const atStart = new Promise<void>(resolve => { listed = resolve })
  let first = true
  async function listFiles(): Promise<void> {
    const sent = notes.generation
    const { paths, refused } = await listAll()
    if (!notes.listed(sent, refused)) return
    void notes.read(paths.filter(path => isNote(path) && !index.has(path) && !notes.retrying(path))).catch(threw)
    if (refused !== null && !first) return
    first = false
    index.setFiles(paths)
    listed()
    draw()
  }
  const files = new Refresher(() => listFiles().catch(threw))

  ctx.onStop(() => notes.stop())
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
    if (!isNote(event.path)) return files.request()
    // Only a move by hetu names where the note was. A file that was no note before is no moved note
    const from = event.topic === 'luoshu.changed' && event.from?.toLowerCase().endsWith(NOTE) === true ? event.from : null
    if (from !== null) current.moved(from, event.path)
    await notes.refresh(event.path)
    if (from !== null) index.moved(from, event.path)
    changed()
  }, {
    onResync: () => {
      const held = index.paths()
      index.clear()
      changed()
      notes.resync(held)
    },
  }))

  // After the subscribe, so a change made while it lists is heard
  void (async () => {
    files.request()
    await atStart
    await notes.read([])
    listing = false
    await current.refresh()
    changed()
  })().catch(threw)
}

export default definePlugin({ start })

