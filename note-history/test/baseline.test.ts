import path from 'node:path'
import { definePlugin, type PluginContext, Refused } from '@hetu/sdk'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HistoryCommit } from '../../hetu/core/api/actions.ts'
import { type Clock, Committer, type CommitterOptions, MESSAGES } from '../src/committer.ts'
import { MAX_COMMIT_PATHS, QUIET_MS } from '../src/schedule.ts'
import { Viewer } from '../src/viewer.ts'

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const MiB = 1024 * 1024
// The key the baselined paths are kept under, named here so a change of it in the source fails
const KEPT = 'baselined'

class TestClock implements Clock {
  at = 0
  private timers: { due: number, fn: () => void }[] = []

  now(): number {
    return this.at
  }

  after(ms: number, fn: () => void): () => void {
    const timer = { due: this.at + ms, fn }
    this.timers.push(timer)
    return () => { this.timers = this.timers.filter(other => other !== timer) }
  }

  advance(ms: number): void {
    this.at += ms
    const ready = this.timers.filter(timer => timer.due <= this.at)
    this.timers = this.timers.filter(timer => timer.due > this.at)
    for (const timer of ready) timer.fn()
  }
}

const cores: FakeCore[] = []
afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

function core(notes: Record<string, string>, drawer = new FakeDrawer()): FakeCore {
  const fake = fakeCore({ manifest, notes, drawer })
  cores.push(fake)
  return fake
}

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean | Promise<boolean>, ms = 4000): Promise<void> {
  for (let waited = 0; !(await check()); waited += 10) {
    if (waited > ms) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

const names = (count: number) => Array.from({ length: count }, (_, n) => `n/${String(n).padStart(3, '0')}.md`)
const notesOf = (paths: readonly string[]) => Object.fromEntries(paths.map(note => [note, `text of ${note}`]))

type Sent = { message: string, paths: string[] }
type Real = (args: Sent) => ReturnType<PluginContext['history']['commit']>
type Page = { paths: string[], next: string | null }
type Options = CommitterOptions & {
  // Answers each commit in history's place, real being history's own and n the count of commits sent
  commit?: (sent: Sent, real: Real, n: number) => ReturnType<Real>
  // Answers each page in the luoshu's place, real being the luoshu's own cut into pages of 100
  list?: (after: string | undefined, real: () => Promise<Page>) => Promise<Page>
  log?: () => void
  // Whether the view runs beside it, as the worker starts them
  view?: boolean
  // Runs before each storage.set
  set?: (key: string) => Promise<void>
}

const PAGE = 100

// The worker on a clock the test moves, with the calls it made kept
function plugin(options: Options = {}) {
  const made = { committer: null as Committer | null, sent: [] as Sent[], lists: 0, logs: [] as string[], busiest: 0 }
  let busy = 0
  const spec = definePlugin({
    start: async ctx => {
      const commit: PluginContext['history']['commit'] = async (args, more) => {
        const sent = { message: args.message, paths: [...args.paths] }
        made.sent.push(sent)
        made.busiest = Math.max(made.busiest, ++busy)
        try {
          const real: Real = asked => ctx.history.commit(asked, more)
          return await (options.commit === undefined ? real(sent) : options.commit(sent, real, made.sent.length))
        } finally {
          busy--
        }
      }
      const log: PluginContext['history']['log'] = async (args, more) => {
        made.logs.push(args.path)
        options.log?.()
        return ctx.history.log(args, more)
      }
      const list: PluginContext['luoshu']['list'] = async args => {
        made.lists++
        const real = async () => {
          const { paths } = await ctx.luoshu.list(args)
          return { paths: paths.slice(0, PAGE), next: paths.length > PAGE ? paths[PAGE - 1]! : null }
        }
        return options.list === undefined ? real() : options.list(args?.after, real)
      }
      const set: PluginContext['storage']['set'] = async args => {
        await options.set?.(args.key)
        return ctx.storage.set(args)
      }
      const used = { ...ctx, history: { ...ctx.history, commit, log }, luoshu: { ...ctx.luoshu, list }, storage: { ...ctx.storage, set } }
      made.committer = new Committer(used, { clock: new TestClock(), ...options })
      if (options.view === true) await new Viewer({ ...ctx }, made.committer).start()
      await made.committer.start()
    },
  })
  return { spec, made }
}

async function log(fake: FakeCore, under = 'n'): Promise<HistoryCommit[]> {
  const reply = await fake.call('history.log', { path: under, limit: 200 }, { grants: [{ type: 'history', access: 'read', paths: ['**'] }] })
  if (!reply.ok) throw new Error(`log refused: ${reply.refusal.code}`)
  return (reply.result as { commits: HistoryCommit[] }).commits
}

async function textAt(fake: FakeCore, note: string, commit: string): Promise<string> {
  const reply = await fake.call('history.read', { path: note, commit }, { grants: [{ type: 'history', access: 'read', paths: ['**'] }] })
  if (!reply.ok) throw new Error(`read refused: ${reply.refusal.code}`)
  return (reply.result as { text: string }).text
}

// A commit made before the worker runs, by another caller
async function before(fake: FakeCore, paths: readonly string[]): Promise<void> {
  const reply = await fake.call('history.commit', { paths, message: 'before' }, { grants: [{ type: 'history', access: 'commit', paths: ['**'] }] })
  if (!reply.ok) throw new Error(`commit refused: ${reply.refusal.code}`)
}

const kept = (fake: FakeCore) => fake.stored('storage', KEPT) as string[] | null | undefined
const keeps = (fake: FakeCore, count: number) => until(() => kept(fake)?.length === count)

// What an earlier run left in the plugin's storage
async function keep(fake: FakeCore, values: Record<string, unknown>): Promise<void> {
  await fake.start(definePlugin({
    start: async ctx => {
      for (const [key, value] of Object.entries(values)) await ctx.storage.set({ key, value })
    },
  }))
  await fake.stop()
}

// A commit held open until the test lets it go
function gate() {
  let open = () => {}
  const opened = new Promise<void>(resolve => { open = resolve })
  return { open: () => open(), opened }
}

describe('the notes as they are on disk at start', () => {
  it('commits every note once from every page of the listing, in batches one after another', async () => {
    const paths = names(300)
    const all = ['n/UPPER.MD', ...paths].sort()
    const fake = core({ ...notesOf(all), 'n/picture.png': 'not a note' })
    const { spec, made } = plugin()
    await fake.start(spec)
    await keeps(fake, 301)
    expect(made.lists).toBe(4)
    expect(made.busiest).toBe(1)
    expect(made.sent.map(sent => sent.paths.length)).toEqual([64, 64, 64, 64, 45])
    expect(new Set(made.sent.map(sent => sent.message))).toEqual(new Set([MESSAGES.baseline]))
    expect(made.sent.flatMap(sent => sent.paths)).toEqual(all)
    expect(kept(fake)).toEqual(all)
    expect(await log(fake, 'n/picture.png')).toEqual([])
    for (const note of ['n/000.md', 'n/299.md', 'n/UPPER.MD']) {
      const commits = await log(fake, note)
      expect(commits.map(commit => commit.message)).toEqual([MESSAGES.baseline])
      expect(await textAt(fake, note, commits[0]!.commit)).toBe(fake.luoshu.read(note))
    }
    expect(made.committer!.waiting()).toEqual([])
  })

  it('sends no commit on a start with nothing left and checks eight kept notes spread over the list', async () => {
    const fake = core(notesOf(names(150)))
    await fake.start(plugin().spec)
    await keeps(fake, 150)
    await fake.stop()
    const { spec, made } = plugin()
    await fake.start(spec)
    await until(() => made.logs.length === 8)
    await tick(50)
    expect({ sent: made.sent, lists: made.lists, logs: made.logs.length }).toEqual({ sent: [], lists: 2, logs: 8 })
    expect([made.logs[0], made.logs[7]]).toEqual(['n/000.md', 'n/149.md'])
    expect(kept(fake)).toHaveLength(150)
  })

  it('costs a note with a commit already no second one', async () => {
    const fake = core(notesOf(names(3)))
    await before(fake, ['n/001.md'])
    await fake.start(plugin().spec)
    await keeps(fake, 3)
    expect((await log(fake, 'n/001.md')).map(commit => commit.message)).toEqual(['before'])
    expect((await log(fake, 'n/002.md')).map(commit => commit.message)).toEqual([MESSAGES.baseline])
  })

  // A quit stops after the batch under way and a crash has every batch before it kept
  it('keeps the batches done when it stops halfway and goes on from there at the next start', async () => {
    const paths = names(300)
    const fake = core(notesOf(paths))
    const third = gate()
    const first = plugin({
      commit: async (sent, real, n) => {
        if (n === 3) await third.opened
        return real(sent)
      },
    })
    await fake.start(first.spec)
    await until(() => first.made.sent.length === 3)
    expect(kept(fake)).toEqual(paths.slice(0, 128))
    expect(fake.stored('storage', 'pending') ?? []).toEqual([])
    const stopping = fake.stop()
    third.open()
    await stopping
    expect(first.made.sent).toHaveLength(3)
    expect(kept(fake)).toEqual(paths.slice(0, 192))
    const second = plugin()
    await fake.start(second.spec)
    await keeps(fake, 300)
    expect(second.made.sent.map(sent => sent.paths.length)).toEqual([64, 44])
    expect(second.made.sent.flatMap(sent => sent.paths)).toEqual(paths.slice(192))
    expect(await log(fake)).toHaveLength(5)
  })

  it('cuts no refused batch further once it stops', async () => {
    const fake = core(notesOf(names(100)))
    const first = gate()
    const { spec, made } = plugin({
      commit: async () => {
        await first.opened
        throw new Refused('invalid', 'history.commit')
      },
    })
    await fake.start(spec)
    await until(() => made.sent.length === 1)
    const stopping = fake.stop()
    first.open()
    await stopping
    expect(made.sent).toHaveLength(1)
  })

  it('drops the kept list on another notes folder and commits its notes', async () => {
    const paths = names(200)
    const fake = core(notesOf(paths))
    // As another folder left it, with some names the same and the first few committed in this one too
    await keep(fake, { [KEPT]: ['another/a.md', ...paths.slice(0, 90)] })
    await before(fake, paths.slice(0, 5))
    const { spec, made } = plugin()
    await fake.start(spec)
    await keeps(fake, 200)
    expect(made.logs.length).toBeLessThanOrEqual(8)
    expect(made.sent.flatMap(sent => sent.paths)).toEqual(paths)
    expect(kept(fake)).toEqual(paths)
  })

  it('takes a kept note gone from disk off the list and keeps the rest', async () => {
    const paths = names(10)
    const fake = core(notesOf(paths))
    await fake.start(plugin().spec)
    await keeps(fake, 10)
    await fake.stop()
    await fake.luoshu.remove('n/000.md')
    const { spec, made } = plugin()
    await fake.start(spec)
    await keeps(fake, 9)
    expect(made.sent).toEqual([])
    expect(kept(fake)).toEqual(paths.slice(1))
  })

  it('keeps the list when the check is refused', async () => {
    const fake = core(notesOf(names(10)))
    await keep(fake, { [KEPT]: names(10) })
    const { spec, made } = plugin({ log: () => { throw new Refused('timeout', 'history.log') } })
    await fake.start(spec)
    await until(() => made.logs.length > 0)
    await tick(50)
    expect(made.sent).toEqual([])
    expect(kept(fake)).toEqual(names(10))
  })

  it.each([['an object', { 'n/000.md': true }], ['a list with a number', ['n/000.md', 1]], ['a text', 'n/000.md']])('reads %s kept as none', async (_, value) => {
    const fake = core(notesOf(names(3)))
    await keep(fake, { [KEPT]: value })
    const { spec, made } = plugin()
    await fake.start(spec)
    await keeps(fake, 3)
    expect(made.sent.map(sent => sent.paths)).toEqual([names(3)])
    expect(made.logs).toEqual([])
  })

  it('leaves out a path the contract refuses', async () => {
    const fake = core(notesOf(names(3)))
    await keep(fake, { [KEPT]: ['../up.md'] })
    const { spec, made } = plugin({ list: async () => ({ paths: ['../up.md', 'n/.hidden/a.md', ...names(3)], next: null }) })
    await fake.start(spec)
    await keeps(fake, 3)
    expect(made.sent.map(sent => sent.paths)).toEqual([names(3)])
  })

  it.each(['unavailable', 'tampered'] as const)('meets a kept list whose read is refused %s', async code => {
    const fake = core(notesOf(names(3)))
    await keep(fake, { [KEPT]: ['n/000.md'] })
    await fake.start(definePlugin({
      start: ctx => new Committer({
        ...ctx,
        storage: {
          ...ctx.storage,
          get: async args => {
            if (args.key === KEPT) throw new Refused(code, 'storage.get')
            return ctx.storage.get(args)
          },
        },
      }, { clock: new TestClock() }).start(),
    }))
    await fake.luoshu.write('n/001.md', 'pulled', { outside: true })
    await until(async () => (await log(fake, 'n/001.md')).length > 0)
    if (code === 'tampered') return keeps(fake, 2)
    // A refusal that may pass leaves the list as it is for the next start
    await tick(50)
    expect(kept(fake)).toEqual(['n/000.md'])
    expect(await log(fake, 'n/002.md')).toEqual([])
  })

  it('asks for a throttled page again a second later', async () => {
    const paths = names(250)
    const fake = core(notesOf(paths))
    const clock = new TestClock()
    let refusals = 2
    const { spec, made } = plugin({
      clock,
      list: async (after, real) => {
        if (after !== undefined && refusals > 0) {
          refusals--
          throw new Refused('throttled', 'luoshu.list')
        }
        return real()
      },
    })
    await fake.start(spec)
    for (let asked = 2; asked <= 3; asked++) {
      await until(() => made.lists === asked)
      await tick(20)
      expect(made.sent).toEqual([])
      clock.advance(1000)
    }
    await keeps(fake, 250)
    expect(made.sent.flatMap(sent => sent.paths)).toEqual(paths)
  })

  it('asks again 30 s after a minute of throttled pages, from the page it reached', async () => {
    const paths = names(150)
    const fake = core(notesOf(paths))
    const clock = new TestClock()
    let throttled = true
    const { spec, made } = plugin({
      clock,
      list: async (after, real) => {
        if (after !== undefined && throttled) throw new Refused('throttled', 'luoshu.list')
        return real()
      },
    })
    await fake.start(spec)
    for (let asked = 2; asked <= 61; asked++) {
      await until(() => made.lists === asked)
      await tick(0)
      clock.advance(1000)
    }
    await until(() => made.lists === 62)
    await tick(20)
    throttled = false
    clock.advance(QUIET_MS - 1)
    await tick(20)
    expect(made.lists).toBe(62)
    clock.advance(1)
    await keeps(fake, 150)
    expect(made.lists).toBe(63)
    expect(made.sent.flatMap(sent => sent.paths)).toEqual(paths)
  })

  // A start can come before the gate or the luoshu is up and nothing else would ask again until the next one
  it.each(['starting', 'policy-down', 'unavailable', 'timeout'] as const)('asks for a listing refused %s again every 30 s', async code => {
    const paths = names(150)
    const fake = core(notesOf(paths))
    const clock = new TestClock()
    let refusals = 5
    const { spec, made } = plugin({
      clock,
      list: async (after, real) => {
        if (after !== undefined && refusals > 0) {
          refusals--
          throw new Refused(code, 'luoshu.list')
        }
        return real()
      },
    })
    await fake.start(spec)
    // Each round lists from the first page, as the notes folder may have come up meanwhile
    for (let round = 1; round <= 5; round++) {
      await until(() => made.lists === 2 * round)
      await tick(10)
      expect(made.sent).toEqual([])
      clock.advance(QUIET_MS)
    }
    await keeps(fake, 150)
    expect(made.sent.flatMap(sent => sent.paths)).toEqual(paths)
  })

  it('asks for a refused listing no more once it stops', async () => {
    const fake = core(notesOf(names(3)))
    const clock = new TestClock()
    const { spec, made } = plugin({ clock, list: async () => { throw new Refused('starting', 'luoshu.list') } })
    await fake.start(spec)
    await until(() => made.lists === 1)
    await tick(10)
    await fake.stop()
    clock.advance(10 * QUIET_MS)
    await tick(30)
    expect(made.lists).toBe(1)
  })

  it.each([['while it waits', true], ['while it reads', false]])('reads a kept list refused at start no more once it stops %s', async (_, waits) => {
    const fake = core(notesOf(names(3)))
    const clock = new TestClock()
    const read = gate()
    let reads = 0
    await fake.start(definePlugin({
      start: ctx => new Committer({
        ...ctx,
        storage: {
          ...ctx.storage,
          get: async args => {
            if (args.key !== KEPT) return ctx.storage.get(args)
            reads++
            await read.opened
            throw new Refused('starting', 'storage.get')
          },
        },
      }, { clock }).start(),
    }))
    await until(() => reads === 1)
    if (waits) read.open()
    await tick(20)
    await fake.stop()
    read.open()
    await tick(20)
    clock.advance(QUIET_MS)
    await tick(20)
    expect(reads).toBe(1)
  })

  it('writes the kept list again at a later save after a refusal that may pass', async () => {
    const fake = core(notesOf(names(3)))
    let refusing = true
    const { spec, made } = plugin({
      set: async key => {
        if (key === KEPT && refusing) throw new Refused('unavailable', 'storage.set')
      },
    })
    await fake.start(spec)
    await until(async () => (await log(fake)).length === 1)
    await tick(30)
    expect(kept(fake) ?? []).toEqual([])
    refusing = false
    await fake.luoshu.write('n/other.txt', 'pulled', { outside: true })
    await keeps(fake, 3)
    expect(made.sent.filter(sent => sent.message === MESSAGES.baseline)).toHaveLength(1)
  })

  it('reads a kept list refused at start again 30 s later', async () => {
    const fake = core(notesOf(names(3)))
    await keep(fake, { [KEPT]: ['n/000.md'] })
    await before(fake, ['n/000.md'])
    const clock = new TestClock()
    let refusing = true
    await fake.start(definePlugin({
      start: ctx => new Committer({
        ...ctx,
        storage: {
          ...ctx.storage,
          get: async args => {
            if (refusing && args.key === KEPT) throw new Refused('starting', 'storage.get')
            return ctx.storage.get(args)
          },
        },
      }, { clock }).start(),
    }))
    await tick(50)
    expect(await log(fake, 'n/001.md')).toEqual([])
    refusing = false
    clock.advance(QUIET_MS)
    await keeps(fake, 3)
  })

  // A note the listing did not reach is not gone from disk
  it('commits what was listed before a refusal that lasts and takes nothing off the list', async () => {
    const paths = names(250)
    const fake = core(notesOf(paths))
    await before(fake, paths.slice(0, 3))
    await keep(fake, { [KEPT]: [...paths.slice(0, 3), 'n/240.md'] })
    const { spec, made } = plugin({
      list: async (after, real) => {
        if (after !== undefined) throw new Refused('failed', 'luoshu.list')
        return real()
      },
    })
    await fake.start(spec)
    await keeps(fake, 101)
    expect(made.sent.flatMap(sent => sent.paths)).toEqual(paths.slice(3, 100))
    expect(kept(fake)).toContain('n/240.md')
  })

  it('leaves a note a lock holds to the next start', async () => {
    const paths = names(100)
    const fake = core(notesOf(paths))
    let locked = true
    const first = plugin({ held: note => locked && note === 'n/005.md' })
    await fake.start(first.spec)
    await keeps(fake, 99)
    expect(first.made.sent.flatMap(sent => sent.paths)).not.toContain('n/005.md')
    expect(first.made.sent.map(sent => sent.paths.length)).toEqual([64, 35])
    locked = false
    await fake.luoshu.write('n/006.md', 'pulled', { outside: true })
    await until(async () => (await log(fake, 'n/006.md')).length === 2)
    await tick(50)
    expect(await log(fake, 'n/005.md')).toEqual([])
    await fake.stop()
    const second = plugin()
    await fake.start(second.spec)
    await keeps(fake, 100)
    expect(second.made.sent.map(sent => sent.paths)).toEqual([['n/005.md', 'n/006.md']])
  })

  it('cuts a batch refused for good down to the note behind it and tries that note again at the next start', async () => {
    const paths = names(100)
    const fake = core({ ...notesOf(paths), 'n/020.md': 'x'.repeat(17 * MiB) })
    const { spec, made } = plugin()
    await fake.start(spec)
    await keeps(fake, 99)
    expect(made.committer!.parked('n/020.md')).toBe('too large')
    expect(kept(fake)).not.toContain('n/020.md')
    expect(new Set(made.sent.map(sent => sent.message))).toEqual(new Set([MESSAGES.baseline]))
    expect(made.sent.length).toBeLessThan(20)
    await fake.stop()
    await fake.luoshu.write('n/020.md', 'small now')
    const second = plugin()
    await fake.start(second.spec)
    await keeps(fake, 100)
    expect(second.made.sent.map(sent => sent.paths)).toEqual([['n/020.md']])
    expect(second.made.committer!.parked('n/020.md')).toBeNull()
  })

  it.each(['starting', 'policy-down', 'unavailable', 'throttled', 'guard-down', 'crashed'] as const)('tries a batch refused %s again as it is every 30 s, with its own message', async code => {
    const paths = names(100)
    const fake = core(notesOf(paths))
    const clock = new TestClock()
    const { spec, made } = plugin({
      clock,
      commit: async (sent, real, n) => {
        if (n <= 5) throw new Refused(code, 'history.commit')
        return real(sent)
      },
    })
    await fake.start(spec)
    for (let tried = 1; tried <= 5; tried++) {
      await until(() => made.sent.length === tried)
      await tick(10)
      clock.advance(QUIET_MS - 1)
      await tick(10)
      expect(made.sent).toHaveLength(tried)
      expect(made.committer!.waiting()).toEqual([])
      clock.advance(1)
    }
    await keeps(fake, 100)
    expect(made.sent.map(sent => sent.paths)).toEqual([...Array.from({ length: 6 }, () => paths.slice(0, 64)), paths.slice(64)])
    expect(paths.filter(note => made.committer!.parked(note) !== null)).toEqual([])
    expect(fake.stored('storage', 'parked') ?? []).toEqual([])
    expect(new Set(made.sent.map(sent => sent.message))).toEqual(new Set([MESSAGES.baseline]))
    expect(fake.stored('storage', 'pending') ?? []).toEqual([])
  })

  it('cuts a batch that keeps being refused after three tries and goes on past the note behind it', async () => {
    const paths = names(100)
    const fake = core(notesOf(paths))
    const clock = new TestClock()
    const { spec, made } = plugin({
      clock,
      commit: async (sent, real) => {
        if (sent.paths.includes('n/007.md')) throw new Refused('failed', 'history.commit')
        return real(sent)
      },
    })
    await fake.start(spec)
    for (let tried = 1; tried <= 2; tried++) {
      await until(() => made.sent.length === tried)
      await tick(30)
      clock.advance(QUIET_MS)
    }
    await keeps(fake, 99)
    expect(made.committer!.parked('n/007.md')).toBe('failed')
    const { length } = made.sent
    for (let round = 0; round < 5; round++) {
      clock.advance(QUIET_MS)
      await tick(10)
    }
    expect(made.sent).toHaveLength(length)
    // A change of it later counts its own tries from none
    await fake.luoshu.write('n/007.md', 'typed')
    await until(() => made.committer!.waiting().includes('n/007.md'))
    clock.advance(QUIET_MS)
    await until(() => made.sent.length === length + 1)
    await tick(30)
    expect(made.committer!.parked('n/007.md')).toBeNull()
  })

  it('tries a half refused for a reason that may pass again as that half', async () => {
    const paths = names(64)
    const fake = core(notesOf(paths))
    const clock = new TestClock()
    const { spec, made } = plugin({
      clock,
      commit: async (sent, real, n) => {
        if (n === 1) throw new Refused('invalid', 'history.commit')
        if (n === 2) throw new Refused('unavailable', 'history.commit')
        return real(sent)
      },
    })
    await fake.start(spec)
    await until(() => made.sent.length === 2)
    await tick(20)
    clock.advance(QUIET_MS)
    await keeps(fake, 64)
    expect(made.sent.map(sent => sent.paths)).toEqual([paths, paths.slice(0, 32), paths.slice(0, 32), paths.slice(32)])
  })

  // The answer is the same for every note, so asking about each would only fill the log, or ask the human again
  // A folder whose name git reads as its own is listed and then refused for one path
  it('cuts a batch refused not-granted down to the note behind it and goes on with the rest', async () => {
    const paths = names(100)
    const fake = core(notesOf(paths))
    const { spec, made } = plugin({
      commit: async (sent, real) => {
        if (sent.paths.includes('n/007.md')) throw new Refused('not-granted', 'history.commit')
        return real(sent)
      },
    })
    await fake.start(spec)
    await keeps(fake, 99)
    expect(made.committer!.parked('n/007.md')).toBe('not granted')
    expect(kept(fake)).toEqual(paths.filter(note => note !== 'n/007.md'))
    // 64, 32, 16, 8, 4, 2 and 1 hold the note, with a half beside each but the first, then the rest
    expect(made.sent).toHaveLength(14)
  })

  it('cuts a batch that times out three times in a row and goes on past the note behind it', async () => {
    const paths = names(100)
    const fake = core(notesOf(paths))
    const clock = new TestClock()
    const { spec, made } = plugin({
      clock,
      commit: async (sent, real) => {
        if (sent.paths.includes('n/007.md')) throw new Refused('timeout', 'history.commit')
        return real(sent)
      },
    })
    await fake.start(spec)
    for (let tried = 1; tried <= 2; tried++) {
      await until(() => made.sent.length === tried)
      await tick(20)
      expect(made.committer!.parked('n/007.md')).toBeNull()
      clock.advance(QUIET_MS)
    }
    await keeps(fake, 99)
    expect(made.sent.slice(0, 3).map(sent => sent.paths)).toEqual([paths.slice(0, 64), paths.slice(0, 64), paths.slice(0, 64)])
    expect(made.committer!.parked('n/007.md')).toBe('timeout')
    const { length } = made.sent
    expect(length).toBe(16)
    for (let round = 0; round < 5; round++) {
      clock.advance(QUIET_MS)
      await tick(10)
    }
    expect(made.sent).toHaveLength(length)
  })

  it.each(['switched-off', 'guard-refused', 'needs-confirm'] as const)('ends until the next start at once when refused %s, parking nothing', async code => {
    const paths = names(100)
    const fake = core(notesOf(paths))
    const clock = new TestClock()
    const { spec, made } = plugin({ clock, commit: async () => { throw new Refused(code, 'history.commit') } })
    await fake.start(spec)
    await until(() => made.sent.length === 1)
    for (let round = 0; round < 5; round++) {
      await tick(10)
      clock.advance(QUIET_MS)
    }
    expect(made.sent).toHaveLength(1)
    expect(paths.filter(note => made.committer!.parked(note) !== null)).toEqual([])
    expect(fake.stored('storage', 'parked') ?? []).toEqual([])
    expect(kept(fake) ?? []).toEqual([])
    await fake.stop()
    await fake.start(plugin().spec)
    await keeps(fake, 100)
  })

  // Every batch would be refused down to each note, 127 calls a batch
  it.each(['invalid', 'not-granted'] as const)('ends until the next start once as many notes as a batch holds were refused %s in a row', async code => {
    const fake = core(notesOf(names(300)))
    const clock = new TestClock()
    const { spec, made } = plugin({ clock, commit: async () => { throw new Refused(code, 'history.commit') } })
    await fake.start(spec)
    await until(() => made.sent.length === 2 * MAX_COMMIT_PATHS - 1)
    for (let round = 0; round < 5; round++) {
      clock.advance(QUIET_MS)
      await tick(10)
    }
    expect(made.sent).toHaveLength(2 * MAX_COMMIT_PATHS - 1)
    expect(kept(fake) ?? []).toEqual([])
  })

  it('goes past any number of refused notes while others land between them', async () => {
    const paths = names(200)
    const odd = (note: string) => Number(note.slice(2, 5)) % 2 === 1
    const fake = core(notesOf(paths))
    const { spec } = plugin({
      commit: async (sent, real) => {
        if (sent.paths.some(odd)) throw new Refused('invalid', 'history.commit')
        return real(sent)
      },
    })
    await fake.start(spec)
    await keeps(fake, 100)
    expect(kept(fake)).toEqual(paths.filter(note => !odd(note)))
  })

  it('sends a batch only once the one before it is kept', async () => {
    const fake = core(notesOf(names(100)))
    const write = gate()
    const { spec, made } = plugin({ set: async key => { if (key === KEPT) await write.opened } })
    await fake.start(spec)
    await until(async () => (await log(fake)).length === 1)
    await tick(50)
    expect(made.sent).toHaveLength(1)
    write.open()
    await keeps(fake, 100)
    expect(made.sent).toHaveLength(2)
  })

  it('commits what waited from the last run first', async () => {
    const fake = core(notesOf(names(100)))
    await keep(fake, { pending: ['n/050.md'] })
    const { spec, made } = plugin()
    await fake.start(spec)
    await keeps(fake, 99)
    expect(made.sent[0]).toEqual({ message: MESSAGES.start, paths: ['n/050.md'] })
    expect(made.sent.slice(1).flatMap(sent => sent.paths)).not.toContain('n/050.md')
    expect((await log(fake, 'n/050.md')).map(commit => commit.message)).toEqual([MESSAGES.start])
  })

  it.each([[['n/001.md']], [[]]])('waits for a read of what waited, %j, that was refused at start', async waited => {
    const fake = core(notesOf(names(3)))
    await keep(fake, { pending: waited })
    const clock = new TestClock()
    let refusing = true
    await fake.start(definePlugin({
      start: ctx => new Committer({
        ...ctx,
        storage: {
          ...ctx.storage,
          get: async args => {
            if (refusing && args.key === 'pending') throw new Refused('timeout', 'storage.get')
            return ctx.storage.get(args)
          },
        },
      }, { clock }).start(),
    }))
    await tick(50)
    expect(await log(fake)).toEqual([])
    refusing = false
    clock.advance(QUIET_MS)
    await keeps(fake, 3 - waited.length)
    expect((await log(fake)).map(commit => commit.message)).toEqual([MESSAGES.baseline, ...waited.map(() => MESSAGES.start)])
  })

  it('leaves a note changed meanwhile to its own commit 30 s after its last change', async () => {
    const fake = core(notesOf(names(200)))
    const clock = new TestClock()
    const first = gate()
    const { spec, made } = plugin({
      clock,
      commit: async (sent, real, n) => {
        if (n === 1) await first.opened
        return real(sent)
      },
    })
    await fake.start(spec)
    await until(() => made.sent.length === 1)
    await fake.luoshu.write('n/100.md', 'typed')
    await until(() => made.committer!.waiting().includes('n/100.md'))
    // The batch under way is never kept as what waits, or the next start would commit its notes as edits
    await until(() => fake.stored('storage', 'pending') !== undefined && fake.stored('storage', 'pending') !== null)
    await tick(30)
    expect(fake.stored('storage', 'pending')).toEqual(['n/100.md'])
    first.open()
    await keeps(fake, 199)
    expect(made.sent.flatMap(sent => sent.paths)).not.toContain('n/100.md')
    clock.advance(QUIET_MS - 1)
    await tick(30)
    expect(await log(fake, 'n/100.md')).toEqual([])
    clock.advance(1)
    await until(async () => (await log(fake, 'n/100.md')).length === 1)
    expect((await log(fake, 'n/100.md')).map(commit => commit.message)).toEqual([MESSAGES.quiet])
  })

  it('lets a change commit before the next batch and between the halves of one', async () => {
    const fake = core(notesOf(names(200)))
    const gates = [gate(), gate()]
    const { spec, made } = plugin({
      commit: async (sent, real, n) => {
        if (n === 1) {
          await gates[0]!.opened
          throw new Refused('invalid', 'history.commit')
        }
        if (n === 3) await gates[1]!.opened
        return real(sent)
      },
    })
    await fake.start(spec)
    await until(() => made.sent.length === 1)
    // Let go as soon as it is heard, while it is still gathered with others
    await fake.luoshu.write('n/070.md', 'pulled', { outside: true })
    await until(() => JSON.stringify(fake.stored('storage', 'pending')) === '["n/070.md"]')
    gates[0]!.open()
    await until(() => made.sent.length === 3)
    await fake.luoshu.write('n/040.md', 'pulled', { outside: true })
    await tick(80)
    gates[1]!.open()
    await keeps(fake, 198)
    const { baseline, outside } = MESSAGES
    expect(made.sent.slice(0, 5).map(sent => [sent.message, sent.paths.length])).toEqual([
      [baseline, 64], [outside, 1], [baseline, 32], [outside, 1], [baseline, 31],
    ])
    for (const note of ['n/070.md', 'n/040.md']) expect((await log(fake, note)).map(commit => commit.message)).toEqual([outside])
    expect(made.busiest).toBe(1)
  })

  // A batch queued behind another commit would name its notes before a change of one was heard
  it('picks a batch only once every commit queued before it landed', async () => {
    const fake = core(notesOf(names(128)))
    const gates = [gate(), gate()]
    const { spec, made } = plugin({
      commit: async (sent, real, n) => {
        if (n === 1) await gates[0]!.opened
        if (n === 3) await gates[1]!.opened
        return real(sent)
      },
    })
    await fake.start(spec)
    await until(() => made.sent.length === 1)
    for (const note of ['n/001.md', 'n/002.md']) {
      await fake.luoshu.write(note, 'pulled', { outside: true })
      await tick(80)
    }
    gates[0]!.open()
    await until(() => made.sent.length === 3)
    await fake.luoshu.write('n/100.md', 'typed')
    await until(() => made.committer!.waiting().includes('n/100.md'))
    gates[1]!.open()
    await keeps(fake, 125)
    expect(made.sent.map(sent => sent.paths.length)).toEqual([64, 1, 1, 63])
    expect(await log(fake, 'n/100.md')).toEqual([])
  })

  it('keeps a change of a note in the batch under way for its own commit', async () => {
    const fake = core(notesOf(names(5)))
    const clock = new TestClock()
    const first = gate()
    const { spec, made } = plugin({
      clock,
      commit: async (sent, real, n) => {
        const landed = await real(sent)
        if (n === 1) await first.opened
        return landed
      },
    })
    await fake.start(spec)
    await until(async () => (await log(fake)).length === 1)
    await fake.luoshu.write('n/002.md', 'typed')
    await until(() => made.committer!.waiting().includes('n/002.md'))
    first.open()
    await keeps(fake, 4)
    expect(made.committer!.waiting()).toEqual(['n/002.md'])
    clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'n/002.md')).length === 2)
    expect((await log(fake, 'n/002.md')).map(commit => commit.message)).toEqual([MESSAGES.quiet, MESSAGES.baseline])
  })

  // An edit saved before the note's batch lands takes the text from before hetu with it, and the open notes are the ones
  // edited
  describe('the notes open in the editor', () => {
    it('go first in the order opened, whatever their names, and once', async () => {
      const paths = names(200)
      const drawer = new FakeDrawer()
      const fake = core(notesOf(paths), drawer)
      for (const note of ['n/190.md', 'n/003.md', 'n/150.md', 'n/190.md']) drawer.openNote(note, `text of ${note}`)
      drawer.openNote('n/not-listed.md', '')
      const { spec, made } = plugin({ view: true })
      await fake.start(spec)
      await keeps(fake, 200)
      const open = ['n/190.md', 'n/003.md', 'n/150.md']
      const rest = paths.filter(note => !open.includes(note))
      expect(made.sent.map(sent => sent.paths)).toEqual([[...open, ...rest.slice(0, 61)], rest.slice(61, 125), rest.slice(125, 189), rest.slice(189)])
    })

    it('go into the next batch when opened while one is under way', async () => {
      const paths = names(200)
      const drawer = new FakeDrawer()
      const fake = core(notesOf(paths), drawer)
      const first = gate()
      const { spec, made } = plugin({
        view: true,
        commit: async (sent, real, n) => {
          if (n === 1) await first.opened
          return real(sent)
        },
      })
      await fake.start(spec)
      await until(() => made.sent.length === 1)
      // One of the batch under way and one far behind it
      for (const note of ['n/001.md', 'n/199.md']) drawer.openNote(note, `text of ${note}`)
      await tick(50)
      first.open()
      await keeps(fake, 200)
      expect(made.sent[1]!.paths).toEqual(['n/199.md', ...paths.slice(64, 127)])
      expect(made.sent.flatMap(sent => sent.paths).sort()).toEqual(paths)
    })

    it('go before the halves of a refused batch, in a batch of their own', async () => {
      const paths = names(200)
      const drawer = new FakeDrawer()
      const fake = core(notesOf(paths), drawer)
      const first = gate()
      const { spec, made } = plugin({
        view: true,
        commit: async (sent, real, n) => {
          if (n === 1) await first.opened
          if (sent.paths.includes('n/007.md')) throw new Refused('invalid', 'history.commit')
          return real(sent)
        },
      })
      await fake.start(spec)
      await until(() => made.sent.length === 1)
      for (const note of ['n/007.md', 'n/199.md']) drawer.openNote(note, `text of ${note}`)
      await tick(50)
      first.open()
      await keeps(fake, 199)
      expect(made.sent.slice(1, 3).map(sent => sent.paths)).toEqual([['n/199.md'], paths.slice(0, 32)])
      // The refused note is cut to once and never put back in front
      expect(made.sent.filter(sent => sent.paths.includes('n/007.md')).map(sent => sent.paths.length)).toEqual([64, 32, 16, 8, 4, 2, 1])
      expect(made.sent.filter(sent => sent.paths.includes('n/199.md'))).toHaveLength(1)
    })

    it('are left to their own commit when changed and to the next start when held', async () => {
      const drawer = new FakeDrawer()
      const fake = core(notesOf(names(100)), drawer)
      for (const note of ['n/098.md', 'n/099.md']) drawer.openNote(note, `text of ${note}`)
      await keep(fake, { pending: ['n/098.md'] })
      const { spec, made } = plugin({ view: true, held: note => note === 'n/099.md' })
      await fake.start(spec)
      await keeps(fake, 98)
      expect(made.sent.map(sent => sent.paths.length)).toEqual([1, 64, 34])
      expect(made.sent.slice(1).flatMap(sent => sent.paths)).toEqual(names(98))
    })
  })

  // Gone when its batch read it, a note has no commit, so a text it comes back with would never be kept
  describe('a note gone while its batch is under way', () => {
    async function underWay(notes: number) {
      const fake = core(notesOf(names(notes)))
      const clock = new TestClock()
      const first = gate()
      const { spec, made } = plugin({
        clock,
        commit: async (sent, real, n) => {
          if (n === 1) await first.opened
          return real(sent)
        },
      })
      await fake.start(spec)
      await until(() => made.sent.length === 1)
      return { fake, made, clock, release: () => first.open() }
    }

    async function comesBack(fake: FakeCore, note: string, count: number): Promise<void> {
      await fake.stop()
      expect(kept(fake)).not.toContain(note)
      await fake.luoshu.write(note, 'back')
      await fake.start(plugin().spec)
      await keeps(fake, count)
      const [commit] = await log(fake, note)
      expect(await textAt(fake, note, commit!.commit)).toBe('back')
    }

    it.each([[false], [true]])('is not kept as done when deleted, outside %s', async outside => {
      const { fake, made, release } = await underWay(5)
      await fake.luoshu.remove('n/002.md', { outside })
      await until(() => (fake.stored('storage', 'pending') as string[] | null)?.includes('n/002.md') === true)
      release()
      await keeps(fake, 4)
      expect(made.sent[0]!.paths).toContain('n/002.md')
      await comesBack(fake, 'n/002.md', 5)
    })

    it('is not kept as done when renamed', async () => {
      const { fake, made, release } = await underWay(5)
      const reply = await fake.call('luoshu.move', { from: 'n/002.md', to: 'n/new.md' }, {
        grants: [{ type: 'luoshu.read', paths: ['**'] }, { type: 'luoshu.write', paths: ['**'] }],
      })
      expect(reply.ok).toBe(true)
      await until(() => made.committer!.waiting().includes('n/new.md'))
      release()
      await keeps(fake, 4)
      await comesBack(fake, 'n/002.md', 6)
    })

    // A watcher may tell of it after history answered
    it('is taken off the list when its deletion is heard after the batch landed', async () => {
      const { fake, made, release } = await underWay(5)
      release()
      await keeps(fake, 5)
      await fake.luoshu.remove('n/002.md', { outside: true })
      await keeps(fake, 4)
      expect(made.sent[0]!.paths).toContain('n/002.md')
      expect(kept(fake)).not.toContain('n/002.md')
    })

    it('is not kept as done when the event of it was dropped', async () => {
      const { fake, made, release } = await underWay(70)
      fake.limits.eventCredits = 1
      await Promise.all(['n/001.md', 'n/002.md', 'n/003.md'].map(note => fake.luoshu.remove(note)))
      await until(() => made.committer!.waiting().length > 0)
      await tick(50)
      release()
      await until(() => made.sent.some(sent => sent.paths.includes('n/069.md')))
      await keeps(fake, 67)
      expect(kept(fake)).toEqual(names(70).filter(note => !['n/001.md', 'n/002.md', 'n/003.md'].includes(note)))
    })
  })

  // Over the cap of a call, so no later save of the run would be taken either
  it('says once in the console that the kept list is too large and pays again at the next start', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const fake = core(notesOf(names(200)))
      fake.limits.argumentBytes = 3000
      const sets: string[] = []
      const first = plugin({ set: async key => { sets.push(key) } })
      await fake.start(first.spec)
      await until(() => first.made.sent.length === 4)
      await until(() => quiet.mock.calls.length > 0)
      await fake.luoshu.write('n/000.md', 'pulled', { outside: true })
      await until(async () => (await log(fake, 'n/000.md')).length === 2)
      await tick(50)
      expect(quiet.mock.calls).toEqual([['note-history: the list of notes kept as they were on disk is too large to store, so the next start commits again those it leaves out']])
      const done = kept(fake)!
      expect(done.length).toBeLessThan(200)
      expect(sets.filter(key => key === KEPT).length).toBeLessThanOrEqual(3)
      await fake.stop()
      const second = plugin()
      await fake.start(second.spec)
      await until(() => second.made.sent.length > 0)
      expect(second.made.sent[0]!.paths[0]).toBe(names(200)[done.length])
    } finally {
      quiet.mockRestore()
    }
  })
})
