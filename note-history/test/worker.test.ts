import path from 'node:path'
import { attempt, definePlugin, type PluginContext, Refused } from '@hetu/sdk'
import { type FakeCore, fakeCore, type FakeCoreOptions } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HistoryCommit } from '../../hetu/core/api/actions.ts'
import { refusalCodes } from '../../hetu/core/api/envelope.ts'
import { type Clock, Committer, type CommitterOptions, MESSAGES, OUTSIDE_MS, parkedOf, why } from '../src/committer.ts'
import { QUIET_MS } from '../src/schedule.ts'

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
// The tester's grant to read history, for log and read
const reader = () => [{ type: 'history' as const, access: 'read' as const, paths: ['**'] }]

// Time a test moves by hand: a callback runs once the time passes its due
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

function core(options: Omit<FakeCoreOptions, 'manifest'> = {}): FakeCore {
  const fake = fakeCore({ manifest, ...options })
  cores.push(fake)
  return fake
}

const MiB = 1024 * 1024

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  for (let waited = 0; !(await check()); waited += 10) {
    if (waited > ms) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

// The note history worker on its own clock, with history.commit swapped when the test names one. resynced hears each
// events.dropped the worker hears
type Commit = PluginContext['history']['commit']
type Events = PluginContext['events']
type Storage = PluginContext['storage']
function plugin(options: CommitterOptions & { commit?: (real: Commit) => Commit, storage?: (real: Storage) => Storage, resynced?: () => void } = {}) {
  const made: { committer: Committer | null } = { committer: null }
  const spec = definePlugin({
    start: ctx => {
      const { commit, resynced } = options
      const history = commit === undefined ? ctx.history : { ...ctx.history, commit: commit(ctx.history.commit) }
      const on: Events['on'] = (topics, handler, more = {}) => ctx.events.on(topics, handler, {
        ...more,
        onResync: names => {
          more.onResync?.(names)
          resynced?.()
        },
      })
      const storage = options.storage === undefined ? ctx.storage : options.storage(ctx.storage)
      const used = { ...ctx, history, storage, events: { ...ctx.events, on } }
      made.committer = new Committer(used, options)
      return made.committer.start()
    },
  })
  return { spec, made }
}

// The commits that changed anything under n, newest first
async function log(fake: FakeCore, under = 'n'): Promise<HistoryCommit[]> {
  const reply = await fake.call('history.log', { path: under }, { grants: reader() })
  if (!reply.ok) throw new Error(`log refused: ${reply.refusal.code}`)
  return (reply.result as { commits: HistoryCommit[] }).commits
}

async function textAt(fake: FakeCore, note: string, commit: string): Promise<string> {
  const reply = await fake.call('history.read', { path: note, commit }, { grants: reader() })
  if (!reply.ok) throw new Error(`read refused: ${reply.refusal.code}`)
  return (reply.result as { text: string }).text
}

async function heard(made: { committer: Committer | null }, note: string): Promise<void> {
  await until(() => made.committer?.waiting().includes(note) === true)
}

describe('the note history worker', () => {
  it('makes one commit of a burst, 30 s after its last change', async () => {
    const fake = core()
    const clock = new TestClock()
    const { spec, made } = plugin({ clock })
    await fake.start(spec)
    await fake.luoshu.write('n/a.md', 'one')
    await heard(made, 'n/a.md')
    clock.advance(10_000)
    await fake.luoshu.write('n/a.md', 'two')
    await fake.luoshu.write('n/b.md', 'three')
    await heard(made, 'n/b.md')
    clock.advance(QUIET_MS - 1)
    await tick(30)
    expect(await log(fake)).toEqual([])
    clock.advance(1)
    await until(async () => (await log(fake)).length === 1)
    const [commit] = await log(fake)
    expect(commit!.message).toBe(MESSAGES.quiet)
    expect(await textAt(fake, 'n/a.md', commit!.commit)).toBe('two')
    expect(await textAt(fake, 'n/b.md', commit!.commit)).toBe('three')
    expect(made.committer!.waiting()).toEqual([])
    await until(() => JSON.stringify(fake.stored('storage', 'pending')) === '[]')
  })

  // A pull or a sync rewrites many notes at once. Each change from outside hetu committed alone would queue a commit per
  // note in front of every other history caller
  it('commits a burst of changes from outside hetu in a few commits', async () => {
    const fake = core()
    const sent: string[][] = []
    const { spec } = plugin({
      clock: new TestClock(),
      commit: real => async (args, options) => {
        sent.push([...args.paths])
        return real(args, options)
      },
    })
    await fake.start(spec)
    const notes = Array.from({ length: 20 }, (_, n) => `n/${String(n).padStart(2, '0')}.md`)
    await Promise.all(notes.map(note => fake.luoshu.write(note, 'pulled', { outside: true })))
    await until(async () => (await Promise.all(notes.map(note => log(fake, note)))).every(commits => commits.length === 1))
    expect(sent.length).toBeLessThanOrEqual(3)
    expect(sent.flat().sort()).toEqual(notes)
  })

  it('commits at stop a change from outside hetu still gathered with others', async () => {
    const fake = core()
    const { spec } = plugin({ clock: new TestClock() })
    await fake.start(spec)
    await fake.luoshu.write('n/a.md', 'pulled', { outside: true })
    await fake.stop()
    expect((await log(fake)).map(commit => commit.message)).toEqual([MESSAGES.outside])
    expect(fake.stored('storage', 'pending')).toEqual([])
  })

  // A crash while changes from outside hetu are gathered loses none of them
  it('saves a change from outside hetu with what waits before its commit is queued', async () => {
    const fake = core()
    const saved: [number, unknown][] = []
    const { spec } = plugin({
      clock: new TestClock(),
      storage: real => ({
        ...real,
        set: async args => {
          if (args.key === 'pending') saved.push([performance.now(), args.value])
          return real.set(args)
        },
      }),
    })
    await fake.start(spec)
    const wrote = performance.now()
    await fake.luoshu.write('n/a.md', 'pulled', { outside: true })
    await until(async () => (await log(fake)).length === 1)
    const first = saved.find(([, value]) => (value as string[]).includes('n/a.md'))
    expect(first![0] - wrote).toBeLessThan(OUTSIDE_MS)
  })

  it('keeps the outside message on a failed outside commit tried again and drops it once the human edits', async () => {
    const fake = core()
    const clock = new TestClock()
    let refusals = 1
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        if (refusals > 0) {
          refusals--
          throw new Refused('timeout', 'history.commit')
        }
        return real(args, options)
      },
    })
    await fake.start(spec)
    await fake.luoshu.write('n/a.md', 'from the disk', { outside: true })
    await fake.luoshu.write('n/b.md', 'from the disk', { outside: true })
    await until(() => refusals === 0 && made.committer!.waiting().length === 2)
    await fake.luoshu.write('n/b.md', 'typed')
    await heard(made, 'n/b.md')
    clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'n/a.md')).length === 1 && (await log(fake, 'n/b.md')).length === 1)
    expect((await log(fake, 'n/a.md'))[0]!.message).toBe(MESSAGES.outside)
    expect((await log(fake, 'n/b.md'))[0]!.message).toBe(MESSAGES.quiet)
  })

  // Either may hold a change from outside hetu, so a retry under the quiet message would claim an edit in hetu
  it('keeps the start message on a failed start commit tried again and drops it once the human edits', async () => {
    const fake = core()
    const first = plugin({
      clock: new TestClock(),
      commit: () => async () => { throw new Refused('timeout', 'history.commit') },
    })
    await fake.start(first.spec)
    await fake.luoshu.write('n/a.md', 'one')
    await fake.luoshu.write('n/b.md', 'two')
    await heard(first.made, 'n/b.md')
    await fake.stop()
    const clock = new TestClock()
    let refusals = 1
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        if (refusals > 0) {
          refusals--
          throw new Refused('starting', 'history.commit')
        }
        return real(args, options)
      },
    })
    await fake.start(spec)
    await until(() => refusals === 0 && made.committer!.waiting().length === 2)
    await fake.luoshu.write('n/b.md', 'typed')
    await heard(made, 'n/b.md')
    clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'n/a.md')).length === 1 && (await log(fake, 'n/b.md')).length === 1)
    expect((await log(fake, 'n/a.md'))[0]!.message).toBe(MESSAGES.start)
    expect((await log(fake, 'n/b.md'))[0]!.message).toBe(MESSAGES.quiet)
  })

  it('keeps the missed events message on a failed dropped commit tried again', async () => {
    const fake = core()
    const clock = new TestClock()
    let refusals = 1
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        if (args.message === MESSAGES.dropped && refusals > 0) {
          refusals--
          throw new Refused('unavailable', 'history.commit')
        }
        return real(args, options)
      },
    })
    await fake.start(spec)
    const notes = ['n/a.md', 'n/b.md', 'n/c.md']
    for (const note of notes) {
      await fake.luoshu.write(note, 'one', { outside: true })
      await until(async () => (await log(fake, note)).length === 1)
    }
    fake.limits.eventCredits = 1
    await Promise.all(notes.map(note => fake.luoshu.write(note, 'two')))
    await until(() => refusals === 0 && made.committer!.waiting().length === 3)
    clock.advance(QUIET_MS)
    await until(async () => (await Promise.all(notes.map(note => log(fake, note)))).every(commits => commits.length === 2))
    for (const note of notes) expect((await log(fake, note))[0]!.message, note).toBe(MESSAGES.dropped)
  })

  it('commits a change from outside hetu at once and names the plugin as the committer', async () => {
    const fake = core()
    const clock = new TestClock()
    const { spec, made } = plugin({ clock })
    await fake.start(spec)
    await fake.luoshu.write('n/a.md', 'mine')
    await heard(made, 'n/a.md')
    await fake.luoshu.write('n/a.md', 'from the disk', { outside: true })
    await until(async () => (await log(fake)).length === 1)
    const [commit] = await log(fake)
    expect(commit).toMatchObject({ message: MESSAGES.outside, committer: 'note-history', author: 'note-history' })
    expect(await textAt(fake, 'n/a.md', commit!.commit)).toBe('from the disk')
    expect(made.committer!.waiting()).toEqual([])
  })

  // A throw that isn't a refusal is a bug. It is logged, and the commits queued after it still run
  it('logs a throw while a commit lands and still commits what comes after', async () => {
    const unhandled: unknown[] = []
    const heardUnhandled = (err: unknown) => void unhandled.push(err)
    process.on('unhandledRejection', heardUnhandled)
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const fake = core()
      const clock = new TestClock()
      const { spec, made } = plugin({ clock })
      await fake.start(spec)
      made.committer!.watch(() => { throw new TypeError('broken') })
      await fake.luoshu.write('n/a.md', 'one')
      await heard(made, 'n/a.md')
      clock.advance(QUIET_MS)
      await until(async () => (await log(fake)).length === 1)
      await fake.luoshu.write('n/a.md', 'two')
      await heard(made, 'n/a.md')
      clock.advance(QUIET_MS)
      await until(async () => (await log(fake)).length === 2)
      await tick(30)
      expect(unhandled).toEqual([])
      expect(console.error).toHaveBeenCalledWith('note-history: a task threw', expect.any(TypeError))
    } finally {
      process.off('unhandledRejection', heardUnhandled)
      quiet.mockRestore()
    }
  })

  it('keeps a failed commit\'s paths and commits them on the next try', async () => {
    const fake = core()
    const clock = new TestClock()
    let tries = 0
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        tries++
        if (tries === 1) throw new Error('history is down')
        return real(args, options)
      },
    })
    await fake.start(spec)
    await fake.luoshu.write('n/a.md', 'kept')
    await heard(made, 'n/a.md')
    clock.advance(QUIET_MS)
    await until(() => tries === 1 && made.committer!.waiting().includes('n/a.md'))
    await until(() => JSON.stringify(fake.stored('storage', 'pending')) === '["n/a.md"]')
    expect(await log(fake)).toEqual([])
    clock.advance(QUIET_MS)
    await until(async () => (await log(fake)).length === 1)
    expect(tries).toBe(2)
  })

  it('keeps a change heard while the note\'s commit was in flight', async () => {
    const fake = core()
    const clock = new TestClock()
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let tries = 0
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        tries++
        if (tries === 1) await held
        return real(args, options)
      },
    })
    await fake.start(spec)
    await fake.luoshu.write('n/a.md', 'one')
    await heard(made, 'n/a.md')
    clock.advance(QUIET_MS)
    await until(() => tries === 1)
    // A commit in flight stays in storage, so a crash before history answers loses nothing
    await tick(30)
    expect(made.committer!.waiting()).toEqual([])
    expect(fake.stored('storage', 'pending')).toEqual(['n/a.md'])
    await fake.luoshu.write('n/a.md', 'two')
    await heard(made, 'n/a.md')
    release()
    await until(async () => (await log(fake)).length === 1)
    await tick(30)
    expect(made.committer!.waiting()).toEqual(['n/a.md'])
    // history read the note as it was when the commit ran, so the second commit finds nothing new and writes nothing
    clock.advance(QUIET_MS)
    await until(() => tries === 2 && made.committer!.waiting().length === 0)
    expect(await log(fake)).toHaveLength(1)
  })

  it('flushes at stop', async () => {
    const fake = core()
    const { spec, made } = plugin({ clock: new TestClock() })
    await fake.start(spec)
    await fake.luoshu.write('n/a.md', 'one')
    await heard(made, 'n/a.md')
    await fake.stop()
    const commits = await log(fake)
    expect(commits.map(commit => commit.message)).toEqual([MESSAGES.stop])
    expect(fake.stored('storage', 'pending')).toEqual([])
  })

  it('commits at start what waited when it stopped', async () => {
    const fake = core()
    // A stop commit history refuses leaves its notes in storage for the next start
    const first = plugin({
      clock: new TestClock(),
      commit: () => async () => { throw new Refused('timeout', 'history.commit') },
    })
    await fake.start(first.spec)
    await fake.luoshu.write('n/a.md', 'one')
    await fake.luoshu.write('n/b.md', 'two')
    await heard(first.made, 'n/b.md')
    await fake.stop()
    expect(await log(fake)).toEqual([])
    expect(fake.stored('storage', 'pending')).toEqual(['n/a.md', 'n/b.md'])
    const second = plugin({ clock: new TestClock() })
    await fake.start(second.spec)
    await until(async () => (await log(fake)).length === 1)
    expect((await log(fake))[0]!.message).toBe(MESSAGES.start)
    await until(() => JSON.stringify(fake.stored('storage', 'pending')) === '[]')
  })

  it('commits every note it knows of on events.dropped', async () => {
    const fake = core()
    const clock = new TestClock()
    const { spec } = plugin({ clock })
    await fake.start(spec)
    const notes = ['n/a.md', 'n/b.md', 'n/c.md']
    for (const note of notes) {
      await fake.luoshu.write(note, 'one', { outside: true })
      await until(async () => (await log(fake, note)).length === 1)
    }
    // One credit, so the events after the first of a burst are dropped and events.dropped follows
    fake.limits.eventCredits = 1
    await Promise.all(notes.map(note => fake.luoshu.write(note, 'two')))
    await until(async () => (await log(fake)).some(commit => commit.message === MESSAGES.dropped))
    for (const note of notes) expect(await textAt(fake, note, (await log(fake, note))[0]!.commit)).toBe('two')
  })
  // A missed change may be the one a note history left out was waiting for, so events.dropped tries that note too
  it('tries a note history left out again on events.dropped', async () => {
    const fake = core()
    const clock = new TestClock()
    const sent: [string, string[]][] = []
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        sent.push([args.message, [...args.paths]])
        return real(args, options)
      },
    })
    await fake.start(spec)
    // A commit that lands, by which the notes folder is known as the same after the events dropped
    await fake.luoshu.write('n/known.md', 'one', { outside: true })
    await until(async () => (await log(fake, 'n/known.md')).length === 1)
    await fake.luoshu.write('n/big.md', 'x'.repeat(17 * MiB))
    await heard(made, 'n/big.md')
    clock.advance(QUIET_MS)
    await until(() => made.committer!.parked('n/big.md') === 'too large')
    fake.limits.eventCredits = 1
    await Promise.all(['n/a.md', 'n/b.md', 'n/big.md'].map(note => fake.luoshu.write(note, 'small now')))
    await until(async () => (await log(fake, 'n/big.md')).length === 1)
    expect(sent.some(([message, paths]) => message === MESSAGES.dropped && paths.includes('n/big.md'))).toBe(true)
    await until(() => made.committer!.parked('n/big.md') === null)
  })

  it('commits the rest of a batch past a note over the cap and leaves that note until it changes', async () => {
    const fake = core()
    const clock = new TestClock()
    let tries = 0
    const { spec, made } = plugin({ clock, commit: real => async (args, options) => { tries++; return real(args, options) } })
    await fake.start(spec)
    await fake.luoshu.write('n/big.md', 'x'.repeat(17 * MiB))
    const small = ['n/a.md', 'n/b.md', 'n/c.md', 'n/d.md']
    for (const note of small) await fake.luoshu.write(note, note)
    await heard(made, 'n/d.md')
    clock.advance(QUIET_MS)
    await until(() => made.committer!.waiting().length === 0 && JSON.stringify(fake.stored('storage', 'pending')) === '[]')
    await until(async () => (await log(fake, 'n/d.md')).length === 1)
    for (const note of small) expect(await textAt(fake, note, (await log(fake, note))[0]!.commit)).toBe(note)
    expect(await log(fake, 'n/big.md')).toEqual([])
    // Never tried again on its own
    const tried = tries
    for (let round = 0; round < 3; round++) {
      clock.advance(QUIET_MS)
      await tick(30)
    }
    expect(tries).toBe(tried)
    await fake.luoshu.write('n/big.md', 'small now')
    await heard(made, 'n/big.md')
    clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'n/big.md')).length === 1)
    expect(made.committer!.waiting()).toEqual([])
  })

  it('commits the rest of a full batch past two notes over the cap and leaves each with its reason', async () => {
    const fake = core()
    const clock = new TestClock()
    const { spec, made } = plugin({ clock })
    await fake.start(spec)
    const notes = Array.from({ length: 64 }, (_, n) => `n/${String(n).padStart(2, '0')}.md`)
    const big = [notes[5]!, notes[40]!]
    for (const note of notes) await fake.luoshu.write(note, big.includes(note) ? 'x'.repeat(17 * MiB) : note)
    await heard(made, notes.at(-1)!)
    clock.advance(QUIET_MS)
    await until(() => big.every(note => made.committer!.parked(note) === 'too large'))
    await until(async () => (await Promise.all(notes.map(note => log(fake, note)))).filter(commits => commits.length === 1).length === 62)
    expect(made.committer!.waiting()).toEqual([])
  })

  it('splits a commit over the call\'s total cap until each part fits', async () => {
    const fake = core()
    const clock = new TestClock()
    const { spec, made } = plugin({ clock })
    await fake.start(spec)
    // Each under the 16 MiB a note may hold, together over the 64 MiB a commit may
    const notes = ['n/a.md', 'n/b.md', 'n/c.md', 'n/d.md', 'n/e.md']
    for (const note of notes) await fake.luoshu.write(note, 'x'.repeat(15 * MiB))
    await heard(made, 'n/e.md')
    clock.advance(QUIET_MS)
    await until(async () => (await Promise.all(notes.map(note => log(fake, note)))).every(commits => commits.length === 1))
    await until(() => JSON.stringify(fake.stored('storage', 'pending')) === '[]')
    expect(made.committer!.waiting()).toEqual([])
  })

  // A note history refuses each time for a reason not on the permanent list, a link at its name say, would hold back
  // every note batched with it if the batch were only ever tried whole
  it('splits a batch a refusal that may pass keeps refusing after 3 tries and shows the note behind it', async () => {
    const fake = core()
    const clock = new TestClock()
    let broken = true
    const sent: string[][] = []
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        sent.push([...args.paths])
        if (broken && args.paths.includes('n/link.md')) throw new Refused('failed', 'history.commit')
        return real(args, options)
      },
    })
    await fake.start(spec)
    const good = ['n/a.md', 'n/b.md', 'n/c.md', 'n/d.md']
    for (const note of [...good, 'n/link.md']) await fake.luoshu.write(note, note)
    await heard(made, 'n/link.md')
    for (let tried = 1; tried <= 2; tried++) {
      clock.advance(QUIET_MS)
      await until(() => sent.length === tried && made.committer!.waiting().length === 5)
      expect(made.committer!.parked('n/link.md')).toBeNull()
    }
    clock.advance(QUIET_MS)
    await until(() => made.committer!.parked('n/link.md') === 'failed')
    await until(async () => (await Promise.all(good.map(note => log(fake, note)))).every(commits => commits.length === 1))
    expect(made.committer!.waiting()).toEqual(['n/link.md'])
    await until(() => JSON.stringify(fake.stored('storage', 'parked')) === '[["n/link.md","failed"]]')
    // Still tried every 30 s, so it lands once history takes it and the line goes
    broken = false
    clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'n/link.md')).length === 1)
    await until(() => made.committer!.parked('n/link.md') === null && made.committer!.waiting().length === 0)
  })

  // History shows these as each commit's message. start also takes what a crash or a failed stop commit left
  it('words each commit by why it was made', () => {
    expect(MESSAGES).toEqual({
      quiet: 'Edited in hetu',
      outside: 'Changed outside hetu',
      stop: 'Edited in hetu, committed at stop',
      start: 'Edited in hetu, committed at start',
      dropped: 'Edited in hetu, committed after missed events',
      baseline: 'Kept as it was on disk when history first started',
    })
  })

  it('names each refusal history may give as a reason storage keeps', () => {
    expect(why({ code: 'failed' })).toBe('failed')
    expect(why({ code: 'failed', reason: 'too-large' })).toBe('too large')
    expect(why({ code: 'not-granted' })).toBe('not granted')
    for (const code of refusalCodes) {
      expect(parkedOf([['n/a.md', why({ code })]]).get('n/a.md')).toBe(why({ code }))
    }
  })

  it('counts a note\'s refusals again from none once a commit of it lands', async () => {
    const fake = core()
    const clock = new TestClock()
    let refusals = 2
    let tries = 0
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        tries++
        if (refusals > 0) {
          refusals--
          throw new Refused('timeout', 'history.commit')
        }
        return real(args, options)
      },
    })
    await fake.start(spec)
    await fake.luoshu.write('n/a.md', 'one')
    await heard(made, 'n/a.md')
    for (let round = 1; round <= 3; round++) {
      clock.advance(QUIET_MS)
      await until(() => tries === round)
    }
    await until(async () => (await log(fake)).length === 1)
    refusals = 1
    await fake.luoshu.write('n/a.md', 'two')
    await heard(made, 'n/a.md')
    clock.advance(QUIET_MS)
    await until(() => tries === 4 && made.committer!.waiting().length === 1)
    await tick(30)
    expect(made.committer!.parked('n/a.md')).toBeNull()
  })

  it('tries a whole batch again after a refusal that may pass later', async () => {
    const fake = core()
    const clock = new TestClock()
    const sent: string[][] = []
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        sent.push([...args.paths])
        if (sent.length === 1) throw new Refused('timeout', 'history.commit')
        return real(args, options)
      },
    })
    await fake.start(spec)
    for (const note of ['n/a.md', 'n/b.md', 'n/c.md']) await fake.luoshu.write(note, 'one')
    await heard(made, 'n/c.md')
    clock.advance(QUIET_MS)
    await until(() => sent.length === 1 && made.committer!.waiting().length === 3)
    clock.advance(QUIET_MS)
    await until(async () => (await log(fake)).length === 1)
    expect(sent).toEqual([['n/a.md', 'n/b.md', 'n/c.md'], ['n/a.md', 'n/b.md', 'n/c.md']])
  })

  // D-659: the reason a note was left out holds only until its next change tries again. One that fails for a reason
  // that may pass, or throws, leaves no reason, so the view never shows "too large" on a note now small
  it.each([
    ['fails for a reason that may pass', () => new Refused('timeout', 'history.commit')],
    ['throws', () => new Error('lost')],
  ])('drops a note\'s reason when its next commit %s', async (_, failure) => {
    const fake = core()
    const clock = new TestClock()
    let failing = false
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        if (failing) throw failure()
        return real(args, options)
      },
    })
    await fake.start(spec)
    await fake.luoshu.write('n/big.md', 'x'.repeat(17 * MiB))
    await heard(made, 'n/big.md')
    clock.advance(QUIET_MS)
    await until(() => made.committer!.parked('n/big.md') === 'too large')
    failing = true
    await fake.luoshu.write('n/big.md', 'small now')
    await heard(made, 'n/big.md')
    clock.advance(QUIET_MS)
    await until(() => made.committer!.parked('n/big.md') === null)
    expect(made.committer!.waiting()).toEqual(['n/big.md'])
  })

  // D-659: not silent, a restart included. The reasons are kept beside what waits until a change of the note commits
  it('keeps a note\'s reason across a restart until a change of it commits', async () => {
    const fake = core()
    const first = plugin({ clock: new TestClock() })
    const clock = new TestClock()
    const { spec, made } = plugin({ clock })
    await fake.start(first.spec)
    await fake.luoshu.write('n/big.md', 'x'.repeat(17 * MiB))
    await heard(first.made, 'n/big.md')
    await fake.stop()
    expect(first.made.committer!.parked('n/big.md')).toBe('too large')
    expect(fake.stored('storage', 'parked')).toEqual([['n/big.md', 'too large']])
    await fake.start(spec)
    expect(made.committer!.parked('n/big.md')).toBe('too large')
    await fake.luoshu.write('n/big.md', 'small now')
    await heard(made, 'n/big.md')
    clock.advance(QUIET_MS)
    await until(() => made.committer!.parked('n/big.md') === null && JSON.stringify(fake.stored('storage', 'parked')) === '[]')
  })

  // A storage read refused at start reads as nothing kept, so a save then would write [] over the last run's lists
  it('writes neither kept list until a read of it passes and then commits what was kept', async () => {
    const fake = core()
    await fake.start(definePlugin({
      start: async ctx => {
        await ctx.storage.set({ key: 'pending', value: ['n/a.md'] })
        await ctx.storage.set({ key: 'parked', value: [['n/big.md', 'too large']] })
      },
    }))
    await fake.stop()
    await fake.luoshu.write('n/a.md', 'kept')
    await fake.luoshu.write('n/big.md', 'x'.repeat(17 * MiB))
    const clock = new TestClock()
    let refusing = true
    const sets: [string, unknown][] = []
    const { spec, made } = plugin({
      clock,
      storage: real => ({
        get: async args => {
          if (refusing) throw new Refused('unavailable', 'storage.get')
          return real.get(args)
        },
        set: async args => {
          sets.push([args.key, args.value])
          return real.set(args)
        },
        delete: args => real.delete(args),
      }),
    })
    await fake.start(spec)
    await fake.luoshu.write('n/b.md', 'new')
    await heard(made, 'n/b.md')
    await tick(50)
    expect(sets).toEqual([])
    expect(fake.stored('storage', 'pending')).toEqual(['n/a.md'])
    expect(fake.stored('storage', 'parked')).toEqual([['n/big.md', 'too large']])
    refusing = false
    await fake.luoshu.write('n/c.md', 'new')
    await heard(made, 'n/c.md')
    await until(async () => (await log(fake, 'n/a.md')).length === 1)
    expect((await log(fake, 'n/a.md'))[0]!.message).toBe(MESSAGES.start)
    expect(made.committer!.parked('n/big.md')).toBe('too large')
    await until(() => JSON.stringify(fake.stored('storage', 'pending')) === '["n/b.md","n/c.md"]')
    expect(fake.stored('storage', 'parked')).toEqual([['n/big.md', 'too large']])
  })

  it('reads a refused kept list again 30 s later with nothing heard meanwhile', async () => {
    const fake = core()
    await fake.start(definePlugin({ start: async ctx => { await ctx.storage.set({ key: 'pending', value: ['n/a.md'] }) } }))
    await fake.stop()
    await fake.luoshu.write('n/a.md', 'kept')
    const clock = new TestClock()
    let refusing = true
    const { spec } = plugin({
      clock,
      storage: real => ({
        ...real,
        get: async args => {
          if (refusing) throw new Refused('timeout', 'storage.get')
          return real.get(args)
        },
      }),
    })
    await fake.start(spec)
    await tick(30)
    refusing = false
    clock.advance(QUIET_MS - 1)
    await tick(30)
    expect(await log(fake, 'n/a.md')).toEqual([])
    clock.advance(1)
    await until(async () => (await log(fake, 'n/a.md')).length === 1)
    await until(() => JSON.stringify(fake.stored('storage', 'pending')) === '[]')
  })

  // A note removed while the plugin was off is never heard of, so the reason kept for it would stay for good
  it('forgets at start the reason kept for a note removed since', async () => {
    const fake = core()
    await fake.luoshu.write('n/big.md', 'x'.repeat(17 * MiB))
    await fake.start(definePlugin({
      start: async ctx => { await ctx.storage.set({ key: 'parked', value: [['n/big.md', 'too large'], ['n/gone.md', 'too large']] }) },
    }))
    await fake.stop()
    const { spec, made } = plugin({ clock: new TestClock() })
    await fake.start(spec)
    await until(() => made.committer!.parked('n/gone.md') === null)
    expect(made.committer!.parked('n/big.md')).toBe('too large')
    await until(() => JSON.stringify(fake.stored('storage', 'parked')) === '[["n/big.md","too large"]]')
  })

  it('reads kept reasons that aren\'t a list of a path and a reason history gives as none', async () => {
    for (const kept of [{ 'n/a.md': 'too large' }, [['n/a.md', 'made up']], [['../a.md', 'too large']], [['n/a.md']]]) {
      const fake = core()
      await fake.start(definePlugin({ start: async ctx => { await ctx.storage.set({ key: 'parked', value: kept }) } }))
      await fake.stop()
      expect(fake.stored('storage', 'parked')).toEqual(kept)
      const { spec, made } = plugin({ clock: new TestClock() })
      await fake.start(spec)
      expect(made.committer!.parked('n/a.md')).toBeNull()
      expect(made.committer!.parked('../a.md')).toBeNull()
    }
  })
  it('leaves a missed change to a dropped commit not yet sent rather than queue the same commit again', async () => {
    const fake = core()
    const clock = new TestClock()
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    let holding = false
    let resyncs = 0
    const messages: string[] = []
    const { spec } = plugin({
      clock,
      resynced: () => { resyncs++ },
      commit: real => async (args, options) => {
        messages.push(args.message)
        if (holding && args.message === MESSAGES.outside) await gate
        return real(args, options)
      },
    })
    await fake.start(spec)
    const notes = ['n/a.md', 'n/b.md', 'n/c.md']
    for (const note of notes) {
      await fake.luoshu.write(note, 'one', { outside: true })
      await until(async () => (await log(fake, note)).length === 1)
    }
    // An outside commit held open keeps each dropped commit queued behind it, not yet sent
    holding = true
    await fake.luoshu.write('n/x.md', 'one', { outside: true })
    await until(() => messages.length === 4)
    fake.limits.eventCredits = 1
    await Promise.all(notes.map(note => fake.luoshu.write(note, 'two')))
    await until(() => resyncs === 1)
    await Promise.all(notes.map(note => fake.luoshu.write(note, 'three')))
    await until(() => resyncs === 2)
    release()
    await until(async () => (await log(fake)).some(commit => commit.message === MESSAGES.dropped))
    await tick(50)
    expect(messages.filter(message => message === MESSAGES.dropped)).toHaveLength(1)
    for (const note of notes) expect(await textAt(fake, note, (await log(fake, note))[0]!.commit)).toBe('three')
  })
  it('keeps the due time of a change heard while a commit that fails was in flight', async () => {
    const fake = core()
    const clock = new TestClock()
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    let tries = 0
    const { spec, made } = plugin({
      clock,
      commit: real => async (args, options) => {
        tries++
        if (tries > 1) return real(args, options)
        await gate
        throw new Refused('timeout', 'history.commit')
      },
    })
    await fake.start(spec)
    await fake.luoshu.write('n/a.md', 'one')
    await heard(made, 'n/a.md')
    clock.advance(QUIET_MS)
    await until(() => tries === 1)
    // Due QUIET_MS after this change, not after the failure 10 s later
    await fake.luoshu.write('n/a.md', 'two')
    await heard(made, 'n/a.md')
    clock.advance(10_000)
    release()
    await tick(30)
    clock.advance(QUIET_MS - 10_000)
    await tick(30)
    expect(tries).toBe(2)
    await until(async () => (await log(fake)).length === 1)
  })

  it('waits at stop for a change from outside hetu heard while the stop commit was in flight', async () => {
    const fake = core()
    const gates = new Map<string, () => void>()
    const opened = new Map(Object.values(MESSAGES).map(message => [message, new Promise<void>(resolve => { gates.set(message, resolve) })]))
    const messages: string[] = []
    const { spec, made } = plugin({
      clock: new TestClock(),
      commit: real => async (args, options) => {
        messages.push(args.message)
        await opened.get(args.message)
        return real(args, options)
      },
    })
    await fake.start(spec)
    await fake.luoshu.write('n/a.md', 'one')
    await heard(made, 'n/a.md')
    let stopped = false
    const stopping = fake.stop().then(() => { stopped = true })
    await until(() => messages.includes(MESSAGES.stop))
    await fake.luoshu.write('n/b.md', 'from the disk', { outside: true })
    await until(() => (fake.stored('storage', 'pending') as string[]).includes('n/b.md'))
    gates.get(MESSAGES.stop)!()
    await until(() => messages.includes(MESSAGES.outside))
    // The stop commit is done and the outside one still in flight, so stop still waits
    await tick(50)
    expect(stopped).toBe(false)
    gates.get(MESSAGES.outside)!()
    await stopping
    expect((await log(fake)).map(commit => commit.message)).toEqual([MESSAGES.outside, MESSAGES.stop])
    expect(fake.stored('storage', 'pending')).toEqual([])
  })
  // A context by hand, whose storage.get and events.on answer when the test says
  function bare(kept: string[]) {
    const seen = { stop: null as (() => void | Promise<void>) | null, sets: [] as unknown[], commits: 0, subscribed: 0 }
    const gates = { read: () => {}, subscribe: () => {} }
    const read = new Promise<void>(resolve => { gates.read = resolve })
    const subscribe = new Promise<void>(resolve => { gates.subscribe = resolve })
    const ctx = {
      onStop: (fn: () => void | Promise<void>) => { seen.stop = fn },
      storage: {
        get: async () => (await read, kept),
        set: async ({ value }: { value: unknown }) => { seen.sets.push(value) },
      },
      history: {
        commit: async () => {
          seen.commits++
          return { commit: null }
        },
        log: async () => ({ commits: [] }),
      },
      luoshu: { list: async () => ({ paths: [], next: null }) },
      events: {
        on: async () => {
          seen.subscribed++
          await subscribe
          return { topics: [], standing: [], off: async () => {} }
        },
      },
      try: attempt,
    }
    const committer = new Committer(ctx as unknown as ConstructorParameters<typeof Committer>[0], { clock: new TestClock() })
    return { committer, seen, gates }
  }

  it('leaves what was kept in storage for the next start when stop comes while start reads it', async () => {
    const { committer, seen, gates } = bare(['n/a.md'])
    gates.subscribe()
    const starting = committer.start()
    await seen.stop!()
    gates.read()
    await starting
    await tick(30)
    expect(seen.commits).toBe(0)
    expect(seen.sets).toEqual([])
    expect(seen.subscribed).toBe(0)
  })

  it('waits at stop for the start commit when stop comes while start subscribes', async () => {
    const { committer, seen, gates } = bare(['n/a.md'])
    gates.read()
    const starting = committer.start()
    await until(() => seen.subscribed === 1)
    await seen.stop!()
    expect(seen.commits).toBe(1)
    gates.subscribe()
    await starting
    await tick(30)
    expect(seen.commits).toBe(1)
    expect(seen.sets.at(-1)).toEqual([])
  })
})
