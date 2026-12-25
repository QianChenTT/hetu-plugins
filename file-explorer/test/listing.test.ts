import { definePlugin, type PluginContext, Refused } from '@hetu/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { Explorer, subscribe } from '../src/explorer.ts'
import { listAll, RETRY_MS, WAIT_MS } from '../src/listing.ts'
import { GAP_MS, Refresher } from '../../shared/refresh.ts'
import { close, core, mount, quick, rows, same, tick, until } from './helpers.ts'

afterEach(close)

// A luoshu of names paged two at a time, refusing the pages a test names with the codes it names, in turn
function luoshu(names: string[], refusals: Record<string, string[]> = {}) {
  const asked: (string | undefined)[] = []
  const list = async ({ after }: { after?: string }) => {
    asked.push(after)
    const code = refusals[after ?? '']?.shift()
    if (code !== undefined) throw new Refused(code as never, 'luoshu.list')
    const from = after === undefined ? 0 : names.indexOf(after) + 1
    const paths = names.slice(from, from + 2)
    return { paths, next: from + 2 < names.length ? paths.at(-1)! : null }
  }
  return { list, asked }
}

function waits() {
  const waited: number[] = []
  return { waited, wait: async (ms: number) => { waited.push(ms) } }
}

describe('a listing', () => {
  it('takes every page, each after the last name of the one before', async () => {
    const { list, asked } = luoshu(['a.md', 'b.md', 'c.md', 'd.md', 'e.md'])
    expect(await listAll(list)).toEqual({ ok: true, pages: [['a.md', 'b.md'], ['c.md', 'd.md'], ['e.md']] })
    expect(asked).toEqual([undefined, 'b.md', 'd.md'])
  })

  // The luoshu charges a listing to the plugin's filter budget, so in a large luoshu a page comes back throttled
  it('asks for a throttled page again a second later and goes on from it', async () => {
    const { list, asked } = luoshu(['a.md', 'b.md', 'c.md', 'd.md', 'e.md'], { 'b.md': ['throttled', 'throttled'] })
    const { waited, wait } = waits()
    expect(await listAll(list, wait)).toEqual({ ok: true, pages: [['a.md', 'b.md'], ['c.md', 'd.md'], ['e.md']] })
    expect(asked).toEqual([undefined, 'b.md', 'b.md', 'b.md', 'd.md'])
    expect(waited).toEqual([RETRY_MS, RETRY_MS])
  })

  it('gives up once it waited WAIT_MS in all and at once on any other refusal', async () => {
    const { list } = luoshu(['a.md', 'b.md', 'c.md'], { 'b.md': Array(1000).fill('throttled') })
    const { waited, wait } = waits()
    expect(await listAll(list, wait)).toEqual({ ok: false, code: 'throttled' })
    expect(waited.reduce((sum, ms) => sum + ms, 0)).toBe(WAIT_MS)
    const other = waits()
    expect(await listAll(luoshu(['a.md', 'b.md', 'c.md'], { '': ['unavailable'] }).list, other.wait)).toEqual({ ok: false, code: 'unavailable' })
    expect(other.waited).toEqual([])
  })
})

describe('refreshing', () => {
  // A run that waits until the test lets it end
  function runs() {
    let count = 0
    let release: (() => void) | null = null
    const run = () => {
      count++
      return new Promise<void>(resolve => { release = resolve })
    }
    return { run, count: () => count, end: async () => { release?.(); await tick() } }
  }

  // A wait after each listing that ends when the test lets it
  function gaps() {
    const asked: number[] = []
    let release: (() => void) | null = null
    const wait = (ms: number) => {
      asked.push(ms)
      return new Promise<void>(resolve => { release = resolve })
    }
    return { wait, asked, end: async () => { release?.(); await tick() } }
  }

  it('lists at once for a request with none running', async () => {
    const made = runs()
    const gap = gaps()
    new Refresher(made.run, GAP_MS, gap.wait).request()
    expect(made.count()).toBe(1)
    await made.end()
    await gap.end()
    expect(made.count()).toBe(1)
  })

  it('lists once more GAP_MS after the running listing for any number of requests that came meanwhile, never one each', async () => {
    const made = runs()
    const gap = gaps()
    const refresher = new Refresher(made.run, GAP_MS, gap.wait)
    refresher.request()
    for (let i = 0; i < 10; i++) refresher.request()
    await made.end()
    expect([made.count(), gap.asked]).toEqual([1, [GAP_MS]])
    for (let i = 0; i < 10; i++) refresher.request()
    await gap.end()
    expect(made.count()).toBe(2)
    await made.end()
    await gap.end()
    expect(made.count()).toBe(2)
    refresher.request()
    expect(made.count()).toBe(3)
    await made.end()
  })

  it('lists once more for a request that came only while it waited', async () => {
    const made = runs()
    const gap = gaps()
    const refresher = new Refresher(made.run, GAP_MS, gap.wait)
    refresher.request()
    await made.end()
    refresher.request()
    expect(made.count()).toBe(1)
    await gap.end()
    expect(made.count()).toBe(2)
  })

  it('subscribes to the luoshu\'s changes and lists again on each, told apart when it missed some or hetu ended it', async () => {
    let topics: unknown
    let handler: (() => void) | undefined
    let resync: ((topics: string[]) => void) | undefined
    let ended: ((refused: unknown, topics: string[]) => void) | undefined
    const ctx = {
      events: {
        on: async (named: unknown, heard: () => void, options: { onResync?: (topics: string[]) => void, onEnded?: (refused: unknown, topics: string[]) => void }) => {
          topics = named
          handler = heard
          resync = options.onResync
          ended = options.onEnded
          return { topics: [], standing: [], off: async () => {} }
        },
      },
    }
    let asked = 0
    let resyncs = 0
    let ends = 0
    await subscribe(ctx as never, () => { asked++ }, () => { resyncs++ }, () => { ends++ })
    expect(topics).toEqual(['luoshu.changed', 'luoshu.outside'])
    handler!()
    expect([asked, resyncs]).toEqual([1, 0])
    resync!(['luoshu.changed'])
    expect([asked, resyncs]).toEqual([1, 1])
    ended!(null, ['luoshu.changed'])
    expect([asked, resyncs, ends]).toEqual([1, 1, 1])
  })
})

describe('the explorer listing again', () => {
  it('shows a note written, written outside and removed', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': '' } })
    await fake.start(quick)
    const { pane } = await mount(drawer)
    await until(() => same(rows(pane), ['a']))
    await fake.luoshu.write('b.md', '')
    await until(() => same(rows(pane), ['a', 'b']))
    await fake.luoshu.write('c/d.md', '', { outside: true })
    await until(() => same(rows(pane), ['▸ c', 'a', 'b']))
    await fake.luoshu.remove('a.md')
    await until(() => same(rows(pane), ['▸ c', 'b']))
  })

  it('shows a refused listing as a line and lists again on the next change', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': '' } })
    fake.luoshu.refuseNext('unavailable')
    await fake.start(quick)
    const { pane } = await mount(drawer)
    await until(() => pane.status === 'Listing refused: unavailable')
    await fake.luoshu.write('b.md', '')
    await until(() => same(rows(pane), ['a', 'b']))
    expect(pane.status).toBeNull()
  })

  // The burst's first change is listed at once and every other one, the change made once that listing began included,
  // in one more listing GAP_MS after it
  it('lists a burst of 200 changes twice and shows the last of them', async () => {
    const lists: number[] = []
    const plugin = definePlugin({
      start: ctx => {
        const luoshu = new Proxy(ctx.luoshu, {
          get: (target, key) => {
            const method = (target as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[key as string]!
            return (...args: unknown[]) => {
              if (key === 'list') lists.push(Date.now())
              return method(...args)
            }
          },
        })
        return new Explorer(Object.assign(Object.create(ctx) as PluginContext, { luoshu })).start()
      },
    })
    const { fake, drawer } = core({ notes: { 'a.md': '' } })
    await fake.start(plugin)
    const { pane } = await mount(drawer)
    await until(() => same(rows(pane), ['a']))
    await tick(GAP_MS + 50)
    const before = lists.length
    await Promise.all(Array.from({ length: 200 }, (_, i) => fake.luoshu.write(`s/n${i}.md`, '')))
    await until(() => lists.length > before)
    await fake.luoshu.write('z.md', '')
    await until(() => rows(pane).includes('z'), GAP_MS * 3)
    await tick(GAP_MS + 100)
    expect(lists.length - before).toBe(2)
    expect(lists.at(-1)! - lists.at(-2)!).toBeGreaterThanOrEqual(GAP_MS - 10)
  }, GAP_MS * 6)

  it('takes in a burst of changes that came while it listed', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': '' }, latencyMs: 40 })
    await fake.start(quick)
    const { pane } = await mount(drawer)
    await until(() => same(rows(pane), ['a']))
    await Promise.all(Array.from({ length: 20 }, (_, i) => fake.luoshu.write(`n${String(i).padStart(2, '0')}.md`, '')))
    await until(() => rows(pane).length === 21)
  })
})
