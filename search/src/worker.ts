import { definePlugin, type PluginContext, Refused } from '@hetu/sdk'
import { listAll } from '../../shared/listing.ts'
import { Refresher } from '../../shared/refresh.ts'
import { Reread } from '../../shared/reread.ts'
import { Index } from './index.ts'
import { threw } from './threw.ts'
import { Viewer } from './viewer.ts'

const CACHE_KEY = 'index'
// What the listing at start reads. A path of any other kind is read when an event names it
const NOTE = '.md'
// What gate.filterReadable takes in one call
const MAX_HITS = 1024

// The query's args exactly: { text: string } and nothing else, since they come from another plugin
function textOf(args: unknown): string | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  const keys = Object.keys(args)
  const { text } = args as { text?: unknown }
  return keys.length === 1 && typeof text === 'string' ? text : null
}

async function start(ctx: PluginContext): Promise<void> {
  const saved = await ctx.try(ctx.cache.get({ key: CACHE_KEY }))
  const index = Index.from(saved.ok ? saved.value : null)
  const viewer = new Viewer(ctx, text => index.search(text))

  // Paths of other kinds an event named, which a listing reads again too, so one whose read found retries full isn't lost
  const others = new Set<string>()

  // One that is gone or that search may no longer read leaves the index. One whose read failed for a passing reason
  // keeps the entry it has, which after a resync is none, and is read again later
  const notes = new Reread<{ text: string }>({
    read: path => ctx.try(ctx.luoshu.read({ path })),
    found: async (path, note) => {
      index.add(path, note.text)
      await ctx.try(ctx.events.publish('indexed', path))
    },
    gone: path => {
      others.delete(path)
      index.remove(path)
    },
    // Words typed while the notes were read may find more now
    drained: () => viewer.draw(),
    list: () => lists.request(),
    threw,
  })
  const lists = new Refresher(() => listing().catch(threw))

  // Each start reads every listed note again, so one changed while search wasn't running is read too. A path the index
  // holds that the listing no longer names is read again as well and leaves once its read answers not-found, which keeps
  // a note made after its page was listed. A refused listing leaves the rest of the index as it is. After a resync the
  // index holds only what was read since, so nothing it holds is read twice
  async function listing(): Promise<void> {
    const sent = notes.generation
    const listed = await listAll(args => ctx.luoshu.list(args))
    notes.listed(sent, listed.refused)
    const named = listed.paths.filter(path => path.endsWith(NOTE) || others.has(path))
    if (notes.generation > 0) {
      const have = new Set(index.paths())
      void notes.read(named.filter(path => !have.has(path) && !notes.retrying(path))).catch(threw)
      return
    }
    const all = new Set(listed.paths)
    const unlisted = listed.refused === null ? index.paths().filter(path => !all.has(path)) : []
    void notes.read([...named, ...unlisted]).catch(threw)
  }

  // Answers only the notes the caller may read too
  ctx.provide('query', async (call, args) => {
    const text = textOf(args)
    if (text === null) throw new Refused('invalid', call.action)
    const sent = notes.generation
    const hits = index.search(text).slice(0, MAX_HITS)
    const paths = hits.length === 0 ? [] : await ctx.filterReadable(call, hits)
    // Hits found before a resync may be words of another notes folder
    return { paths: sent === notes.generation ? paths : [] }
  })
  viewer.start()

  // A path-less event names no note, so it waits for the resync that follows. A refused subscribe leaves search
  // answering from the index it has
  await ctx.try(ctx.events.on(['luoshu.changed', 'luoshu.outside'], event => {
    if (event.path === undefined) return
    if (!event.path.endsWith(NOTE)) others.add(event.path)
    return notes.refresh(event.path)
  }, {
    onResync: () => {
      const held = index.paths()
      index.clear()
      // The saved index holds words read before too, and a run that ends with no stop would load it
      void ctx.try(ctx.cache.delete({ key: CACHE_KEY })).catch(threw)
      viewer.draw()
      notes.resync(held)
    },
  }))
  // After the subscribe, so a change made while it lists is heard. The cache answers queries meanwhile
  lists.request()

  ctx.onStop(async () => {
    notes.stop()
    await ctx.try(ctx.cache.set({ key: CACHE_KEY, value: index.toJSON() }))
  })
}

export default definePlugin({ start })
