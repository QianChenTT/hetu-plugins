import { definePlugin, type PluginContext, Refused } from '@hetu/sdk'
import type { FakeCore } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { Committer, MESSAGES } from '../src/committer.ts'
import { MAX_COMMIT_PATHS, QUIET_MS } from '../src/schedule.ts'
import { close, folders, log, TestClock, tick, until } from './helpers.ts'

afterEach(close)

type History = PluginContext['history']
type Luoshu = PluginContext['luoshu']
type Bend = { [Call in 'commit' | 'read' | 'log']?: (real: () => ReturnType<History[Call]>) => ReturnType<History[Call]> } & {
  list?: (real: () => ReturnType<Luoshu['list']>) => ReturnType<Luoshu['list']>
}

// The worker on a clock the test moves. bend answers a call in hetu's place, writes are what it stored in order
function plugin() {
  const clock = new TestClock()
  const made = {
    committer: null as Committer | null, clock, bend: {} as Bend, sent: [] as { message: string, paths: string[] }[],
    writes: [] as { key: string, value: unknown }[], refuseWrite: (_key: string) => false, refuseRead: (_key: string): string | null => null, tooLarge: false,
    resync: () => {}, ends: () => {},
  }
  const spec = definePlugin({
    start: ctx => {
      const commit: History['commit'] = async (args, more) => {
        made.sent.push({ message: args.message, paths: [...args.paths] })
        const real = () => ctx.history.commit(args, more)
        return made.bend.commit === undefined ? real() : made.bend.commit(real)
      }
      const read: History['read'] = async (args, more) => {
        const real = () => ctx.history.read(args, more)
        return made.bend.read === undefined ? real() : made.bend.read(real)
      }
      const log: History['log'] = async (args, more) => {
        const real = () => ctx.history.log(args, more)
        return made.bend.log === undefined ? real() : made.bend.log(real)
      }
      const list: Luoshu['list'] = async args => {
        const real = () => ctx.luoshu.list(args)
        return made.bend.list === undefined ? real() : made.bend.list(real)
      }
      const on: PluginContext['events']['on'] = (topics, handler, options) => {
        made.resync = () => options!.onResync!(['luoshu.changed', 'luoshu.outside'])
        made.ends = () => options!.onEnded!(new Refused('switched-off', 'events.subscribe'), ['luoshu.changed', 'luoshu.outside'])
        return ctx.events.on(topics, handler, options)
      }
      const set: PluginContext['storage']['set'] = async args => {
        if (made.refuseWrite(args.key)) throw new Refused('unavailable', 'storage.set')
        if (made.tooLarge && args.key === 'baselined') throw new Refused('failed', 'storage.set', { reason: 'too-large' })
        await ctx.storage.set(args)
        made.writes.push({ key: args.key, value: args.value })
      }
      const get: PluginContext['storage']['get'] = async args => {
        const code = made.refuseRead(args.key)
        if (code !== null) throw new Refused(code as 'policy-down', 'storage.get')
        return ctx.storage.get(args)
      }
      const used = {
        ...ctx, history: { ...ctx.history, commit, read, log }, luoshu: { ...ctx.luoshu, list }, events: { ...ctx.events, on },
        storage: { ...ctx.storage, get, set },
      }
      made.committer = new Committer(used as PluginContext, { clock })
      return made.committer.start()
    },
  })
  return { spec, made }
}

const messages = async (fake: FakeCore, note: string) => (await log(fake, note)).map(commit => commit.message)
const stored = (fake: FakeCore, key: string) => fake.stored('storage', key)
// Every one of these notes kept as done and nothing more written for a while
async function settled(fake: FakeCore, notes: readonly string[]): Promise<void> {
  await until(() => JSON.stringify(stored(fake, 'baselined')) === JSON.stringify([...notes].sort()))
  await tick(50)
}

const WORK = { 'a.md': 'work a', 'todo.md': 'work todo' }
const SCHOOL = { 'b.md': 'school b', 'todo.md': 'school todo' }

// The worker with Work's notes kept
async function onWork() {
  const { fake, pick } = folders(WORK)
  const { spec, made } = plugin()
  await fake.start(spec)
  await settled(fake, Object.keys(WORK))
  return { fake, pick, made }
}

// What a run before this one left in storage
async function keep(fake: FakeCore, values: Record<string, unknown>): Promise<void> {
  await fake.start(definePlugin({
    start: async ctx => { for (const [key, value] of Object.entries(values)) await ctx.storage.set({ key, value: (value ?? null) as null }) },
  }))
  await fake.stop()
}

// A commit of each of these notes that no run of this test made
async function committedBefore(fake: FakeCore, notes: readonly string[]): Promise<void> {
  const reply = await fake.call('history.commit', { paths: [...notes], message: 'before' }, { grants: [{ type: 'history', access: 'commit', paths: ['**'] }] })
  expect(reply.ok).toBe(true)
}

const refuse = (code: string) => async () => { throw new Refused(code as 'policy-down', 'history') }

async function heard(made: { committer: Committer | null }, note: string): Promise<void> {
  await until(() => made.committer!.waiting().includes(note))
}

function gate() {
  let open = () => {}
  const opened = new Promise<void>(resolve => { open = resolve })
  return { open: () => open(), opened }
}

describe('a resync in another notes folder', () => {
  it('gives its notes their first version and no record of an edit to a name both folders hold', async () => {
    const { fake, pick, made } = await onWork()
    await fake.luoshu.write('todo.md', 'pulled', { outside: true })
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    pick('school', SCHOOL)
    made.resync()
    await until(async () => (await log(fake, 'todo.md')).length === 1)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.reopened])
    await settled(fake, Object.keys(SCHOOL))
    expect(await messages(fake, 'b.md')).toEqual([MESSAGES.reopened])
    expect(made.sent.some(sent => sent.message === MESSAGES.dropped)).toBe(false)
  })

  it('drops an edit that waited and reasons shown for the folder before', async () => {
    const { fake, pick, made } = await onWork()
    made.bend.commit = async () => { throw new Refused('invalid', 'history.commit') }
    await fake.luoshu.write('only-work.md', 'pulled', { outside: true })
    await until(() => made.committer!.parked('only-work.md') === 'invalid')
    made.bend = {}
    await fake.luoshu.write('a.md', 'typed')
    await heard(made, 'a.md')
    pick('school', { ...SCHOOL, 'a.md': 'school a' })
    made.resync()
    await settled(fake, ['a.md', 'b.md', 'todo.md'])
    expect(made.committer!.waiting()).toEqual([])
    expect(made.committer!.parked('only-work.md')).toBeNull()
    made.clock.advance(QUIET_MS)
    await tick(50)
    expect(await messages(fake, 'a.md')).toEqual([MESSAGES.reopened])
    expect(stored(fake, 'pending')).toEqual([])
    expect(stored(fake, 'parked')).toEqual([])
  })

  it('drops commits in flight and queued at the pick', async () => {
    const { fake, pick, made } = await onWork()
    const answer = gate()
    made.bend.commit = async () => {
      await answer.opened
      throw new Refused('unavailable', 'history.commit')
    }
    const before = made.sent.length
    for (const note of ['a.md', 'todo.md']) {
      await fake.luoshu.write(note, 'pulled', { outside: true })
      await tick(80)
    }
    expect(made.sent).toHaveLength(before + 1)
    pick('school', { ...SCHOOL, 'a.md': 'school a' })
    made.resync()
    await tick(30)
    made.bend = {}
    answer.open()
    await settled(fake, ['a.md', 'b.md', 'todo.md'])
    expect(made.committer!.waiting()).toEqual([])
    made.clock.advance(QUIET_MS)
    await tick(50)
    for (const note of ['a.md', 'todo.md']) expect(await messages(fake, note)).toEqual([MESSAGES.reopened])
  })

  // Both folders hold the same names and each has a commit of every one, so only the folder's own commit tells them apart
  it('claims no edit on going back to a folder kept before, and keeps what changed there meanwhile', async () => {
    const { fake, pick, made } = await onWork()
    pick('school', { 'a.md': 'school a', 'todo.md': 'school todo' })
    made.resync()
    await until(async () => (await log(fake, 'todo.md')).length === 1)
    await tick(50)
    pick('work', { 'todo.md': 'changed while away' })
    made.resync()
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    await tick(50)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.reopened, MESSAGES.baseline])
    expect(await messages(fake, 'a.md')).toEqual([MESSAGES.baseline])
    expect(made.sent.some(sent => sent.message === MESSAGES.dropped)).toBe(false)
  })

  it('keeps the first versions when the pick comes during the first listing or its first batch', async () => {
    const { fake, pick } = folders(WORK)
    const { spec, made } = plugin()
    const answer = gate()
    made.bend.commit = async real => {
      const landed = await real()
      await answer.opened
      return landed
    }
    await fake.start(spec)
    await until(() => made.sent.length === 1)
    await tick(20)
    pick('school', SCHOOL)
    made.resync()
    made.bend = {}
    answer.open()
    await settled(fake, Object.keys(SCHOOL))
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.reopened])
  })
})

describe('an answer from the folder before', () => {
  it('leaves none of its notes in the lists when it is a listing', async () => {
    const { fake, pick } = await onWork()
    await fake.stop()
    const { spec, made } = plugin()
    const listed = gate()
    made.bend.list = async real => {
      const page = await real()
      await listed.opened
      return page
    }
    await fake.start(spec)
    await tick(30)
    made.bend = {}
    pick('school', SCHOOL)
    made.resync()
    await settled(fake, Object.keys(SCHOOL))
    listed.open()
    await tick(50)
    expect(stored(fake, 'baselined')).toEqual(Object.keys(SCHOOL))
    expect(made.sent.flatMap(sent => sent.paths)).toEqual(Object.keys(SCHOOL))
  })

  // Its first batch changes nothing, so the folder's commit is looked for in the log, which the pick comes before
  it('is not taken to know the folder by when the log answers after the pick', async () => {
    const { fake, pick } = folders(WORK)
    const commit = async (paths: string[]) => {
      const reply = await fake.call('history.commit', { paths, message: 'before' }, { grants: [{ type: 'history', access: 'commit', paths: ['**'] }] })
      expect(reply.ok).toBe(true)
    }
    await commit(Object.keys(WORK))
    pick('school', SCHOOL)
    await commit(Object.keys(SCHOOL))
    pick('work')
    const { spec, made } = plugin()
    const logged = gate()
    let logs = 0
    made.bend.log = async real => {
      logs++
      await logged.opened
      return real()
    }
    await fake.start(spec)
    await until(() => logs === 1)
    await fake.luoshu.write('todo.md', 'typed')
    await heard(made, 'todo.md')
    pick('school', { 'todo.md': 'changed since' })
    made.resync()
    logged.open()
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.reopened, 'before'])
  })
})

describe('a resync in the same notes folder', () => {
  it('commits what was missed once history answers, asked again every 30 s, and sends nothing before', async () => {
    const { fake, pick, made } = await onWork()
    await fake.luoshu.write('todo.md', 'pulled', { outside: true })
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    made.bend.read = async () => { throw new Refused('policy-down', 'history.read') }
    const before = made.sent.length
    pick('work', { 'todo.md': 'unheard' })
    made.resync()
    for (let round = 0; round < 5; round++) {
      await tick(20)
      made.clock.advance(QUIET_MS)
    }
    await tick(20)
    expect(made.sent).toHaveLength(before)
    made.bend = {}
    made.clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'todo.md')).length === 3)
    expect((await messages(fake, 'todo.md'))[0]).toBe(MESSAGES.dropped)
  })

  it('commits an edit that waited as an edit missed, not as a first version', async () => {
    const { fake, made } = await onWork()
    await fake.luoshu.write('a.md', 'typed')
    await heard(made, 'a.md')
    made.resync()
    await until(async () => (await log(fake, 'a.md')).length === 2)
    expect((await messages(fake, 'a.md'))[0]).toBe(MESSAGES.dropped)
  })
})

describe('a resync in the same notes folder with a note changed that this run never heard of', () => {
  async function secondRun() {
    const { fake, pick } = await onWork()
    await fake.stop()
    const { spec, made } = plugin()
    await fake.start(spec)
    await tick(50)
    expect(made.sent).toEqual([])
    return { fake, pick, made }
  }

  it('gives it a version and an unchanged one none, and keeps both as done for the next start', async () => {
    const { fake, pick, made } = await secondRun()
    pick('work', { 'a.md': 'changed unheard' })
    made.resync()
    await until(async () => (await log(fake, 'a.md')).length === 2)
    await settled(fake, Object.keys(WORK))
    expect(await log(fake, 'todo.md')).toHaveLength(1)
    // The notes this run kept itself among them
    made.resync()
    await until(() => made.sent.length === 2)
    await settled(fake, Object.keys(WORK))
    await fake.stop()
    const next = plugin()
    await fake.start(next.spec)
    await tick(50)
    expect(next.made.sent).toEqual([])
  })

  it('gives it a version at the next start after a stop before history could say which folder it is', async () => {
    const { fake, pick, made } = await secondRun()
    made.bend.read = refuse('unavailable')
    pick('work', { 'a.md': 'changed unheard' })
    made.resync()
    await tick(50)
    await fake.stop()
    expect(made.sent).toEqual([])
    await fake.start(plugin().spec)
    await until(async () => (await log(fake, 'a.md')).length === 2)
  })
})

// Back in the folder after a quit, a note on the list would get no version and the next save would overwrite its text
describe('a note deleted unheard while the baseline had still to commit it', () => {
  const GONE = 'x.md'
  const MANY = Object.fromEntries([...Array.from({ length: MAX_COMMIT_PATHS }, (_, at) => `n${String(at).padStart(2, '0')}.md`), GONE].map(note => [note, `text of ${note}`]))
  const LEFT = Object.keys(MANY).filter(note => note !== GONE)

  // The first batch is held and GONE waits for the second
  async function firstBatch() {
    const { fake, pick, lose } = folders(MANY)
    const { spec, made } = plugin()
    const answer = gate()
    made.bend.commit = async real => {
      await answer.opened
      return real()
    }
    await fake.start(spec)
    await until(() => made.sent.length === 1)
    expect(made.sent[0]!.paths).toEqual(LEFT)
    return { fake, pick, lose, made, answer }
  }

  async function versionOnceBack({ fake, pick }: Pick<Awaited<ReturnType<typeof firstBatch>>, 'fake' | 'pick'>): Promise<void> {
    await fake.stop()
    expect(stored(fake, 'baselined')).not.toContain(GONE)
    pick('work', { [GONE]: 'back while hetu was off' })
    await fake.start(plugin().spec)
    await until(async () => (await log(fake, GONE)).length === 1)
  }

  it('is not kept as done, so it gets a version at the start after it is back', async () => {
    const all = await firstBatch()
    all.lose(GONE)
    all.made.resync()
    all.answer.open()
    await until(() => (stored(all.fake, 'baselined') as string[] | null)?.includes('n01.md') === true)
    await tick(50)
    await versionOnceBack(all)
  })

  it.each(['before', 'after'])('is not either when its batch goes out during the new listing and is answered %s it', async order => {
    const all = await firstBatch()
    const { fake, lose, made, answer } = all
    await fake.luoshu.write('n00.md', 'typed')
    await heard(made, 'n00.md')
    const listed = gate()
    made.bend.list = async real => {
      const page = await real()
      await listed.opened
      return page
    }
    const batch = gate()
    lose(GONE)
    made.resync()
    answer.open()
    made.bend.commit = async real => {
      if (made.sent.at(-1)!.paths.includes(GONE)) await batch.opened
      return real()
    }
    await until(() => made.sent.some(sent => sent.paths.includes(GONE)))
    if (order === 'before') batch.open()
    await tick(50)
    listed.open()
    await tick(50)
    batch.open()
    await until(() => (stored(fake, 'baselined') as string[] | null)?.includes('n01.md') === true)
    await tick(50)
    await versionOnceBack(all)
  })
})

describe('the label of a text kept as on disk where the note has older versions', () => {
  it('claims no first start after a resync', async () => {
    const { fake, pick, made } = await onWork()
    pick('work', { 'a.md': 'changed unheard' })
    made.resync()
    await until(async () => (await log(fake, 'a.md')).length === 2)
    expect(await messages(fake, 'a.md')).toEqual([MESSAGES.reopened, MESSAGES.baseline])
  })

  it.each(['before the notes are read again', 'while they are'])('claims none at the start after a quit %s', async when => {
    const { fake, pick } = folders({ ...WORK, ...Object.fromEntries(Array.from({ length: MAX_COMMIT_PATHS }, (_, at) => [`n${at}.md`, 'n'])) })
    const { spec, made } = plugin()
    await fake.start(spec)
    await until(() => (stored(fake, 'baselined') as string[] | null)?.length === MAX_COMMIT_PATHS + 2)
    await tick(50)
    made.ends()
    pick('work', { 'todo.md': 'changed unheard' })
    if (when === 'while they are') {
      const before = made.sent.length
      // The second batch, which holds todo.md, never lands
      made.bend.commit = async real => {
        if (made.sent.length > before + 1) throw new Refused('unavailable', 'history.commit')
        return real()
      }
      made.resync()
      await until(() => made.sent.length === before + 2)
      await until(() => (stored(fake, 'baselined') as string[]).length === MAX_COMMIT_PATHS)
    }
    await fake.stop()
    await fake.start(plugin().spec)
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.reopened, MESSAGES.baseline])
  })
})

describe('where history can\'t show the folder is the same', () => {
  // Nothing landed yet, so there is no commit to know the folder by
  it('commits an edit that waited as an edit missed when nothing was ever committed', async () => {
    const { fake } = folders({})
    const { spec, made } = plugin()
    await fake.start(spec)
    await fake.luoshu.write('todo.md', 'typed')
    await heard(made, 'todo.md')
    made.resync()
    await until(async () => (await log(fake, 'todo.md')).length === 1)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.dropped])
  })

  it('gives another folder\'s notes a version when the one before was empty', async () => {
    const { fake, pick } = folders({})
    const { spec, made } = plugin()
    await fake.start(spec)
    await until(() => stored(fake, 'mark') === null || stored(fake, 'mark') === undefined)
    await tick(50)
    pick('school', SCHOOL)
    made.resync()
    await settled(fake, Object.keys(SCHOOL))
    expect(made.sent.flatMap(sent => sent.paths)).toEqual(Object.keys(SCHOOL))
  })

  it.each([['not-granted', 0], ['failed', 2]] as const)('claims no edit when it is refused %s, after %d more tries', async (code, more) => {
    const { fake, made } = await onWork()
    await fake.luoshu.write('a.md', 'typed')
    await heard(made, 'a.md')
    let reads = 0
    made.bend.read = async () => {
      reads++
      throw new Refused(code, 'history.read')
    }
    made.resync()
    for (let tried = 1; tried <= more; tried++) {
      await until(() => reads === tried)
      await tick(20)
      expect(await log(fake, 'a.md')).toHaveLength(1)
      made.clock.advance(QUIET_MS)
    }
    await until(async () => (await log(fake, 'a.md')).length === 2)
    expect((await messages(fake, 'a.md'))[0]).toBe(MESSAGES.reopened)
  })

  it('asks again however often it times out, as a timeout says nothing of the folder', async () => {
    const { fake, made } = await onWork()
    await fake.luoshu.write('a.md', 'typed')
    await heard(made, 'a.md')
    made.bend.read = refuse('timeout')
    made.resync()
    for (let round = 0; round < 5; round++) {
      await tick(20)
      made.clock.advance(QUIET_MS)
    }
    await tick(50)
    expect(await log(fake, 'a.md')).toHaveLength(1)
    made.bend = {}
    made.clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'a.md')).length === 2)
    // Its 30 s passed meanwhile
    expect((await messages(fake, 'a.md'))[0]).toBe(MESSAGES.quiet)
  })

  it('asks once more when history does not find the folder\'s commit, as one failed git run answers the same', async () => {
    const { fake, made } = await onWork()
    await fake.luoshu.write('a.md', 'typed')
    await heard(made, 'a.md')
    let reads = 0
    made.bend.read = async real => {
      if (++reads === 1) throw new Refused('not-found', 'history.read')
      return real()
    }
    made.resync()
    await until(async () => (await log(fake, 'a.md')).length === 2)
    expect((await messages(fake, 'a.md'))[0]).toBe(MESSAGES.dropped)
  })
})

describe('lists with no mark, as a version before it left them', () => {
  const NAMES = Object.keys(WORK)

  // An edit of todo.md and a removal of gone.md wait, and every call but storage is refused as hetu refuses it with no
  // gate, so neither is sent before the check could ask
  async function upgraded() {
    const { fake, pick } = folders({ ...WORK, 'gone.md': 'work gone' })
    await committedBefore(fake, [...NAMES, 'gone.md'])
    await fake.luoshu.write('todo.md', 'typed')
    await fake.luoshu.remove('gone.md')
    await keep(fake, { baselined: [...NAMES, 'gone.md'], pending: ['gone.md', 'todo.md'] })
    const { spec, made } = plugin()
    made.bend = { commit: refuse('policy-down'), read: refuse('policy-down'), log: refuse('policy-down'), list: refuse('policy-down') }
    await fake.start(spec)
    await tick(50)
    expect(made.sent).toEqual([])
    expect(stored(fake, 'pending')).toEqual(['gone.md', 'todo.md'])
    return { fake, pick, made }
  }

  it('lose no edit or removal that waited to a gate down at start', async () => {
    const { fake, made } = await upgraded()
    made.resync()
    await tick(30)
    made.bend = {}
    made.clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    await until(async () => (await log(fake, 'gone.md')).length === 2)
    for (const note of ['todo.md', 'gone.md']) expect((await messages(fake, note))[0]).toBe(MESSAGES.start)
    // The folder is known by a mark from here on
    await until(() => stored(fake, 'mark') != null)
  })

  it('lose none when history answers once that a note has no commit', async () => {
    const { fake, made } = await upgraded()
    let logs = 0
    made.bend = { log: async real => (++logs === 1 ? { commits: [] } : real()) }
    made.resync()
    await until(async () => (await log(fake, 'gone.md')).length === 2)
    expect((await messages(fake, 'todo.md'))[0]).toBe(MESSAGES.start)
  })

  it.each([
    ['holds the same names with no commit of them', { 'a.md': 'school a', 'todo.md': 'school todo' }],
    ['holds one of the names', SCHOOL],
    ['holds none of the kept names', { 'b.md': 'school b' }],
  ])('are dropped in another folder that %s', async (_what, notes) => {
    const { fake, pick, made } = await upgraded()
    pick('school', notes)
    made.bend = {}
    made.resync()
    await settled(fake, Object.keys(notes))
    for (const note of Object.keys(notes)) expect(await messages(fake, note)).toEqual([MESSAGES.reopened])
    expect(made.committer!.waiting()).toEqual([])
  })

  // An edit of Work waits and School is picked while the plugin is off
  async function pickedWhileOff() {
    const { fake, pick } = folders(WORK)
    await committedBefore(fake, NAMES)
    await keep(fake, { baselined: NAMES, pending: ['todo.md'] })
    pick('school', SCHOOL)
    const { spec, made } = plugin()
    return { fake, spec, made }
  }

  it('land nothing in another folder at a start that hears of no resync', async () => {
    const { fake, spec, made } = await pickedWhileOff()
    await fake.start(spec)
    await settled(fake, Object.keys(SCHOOL))
    expect(made.sent).toEqual([{ message: MESSAGES.reopened, paths: Object.keys(SCHOOL) }])
  })

  it('land nothing in another folder when storage can be read only after the start', async () => {
    const { fake, spec, made } = await pickedWhileOff()
    made.refuseRead = () => 'unavailable'
    await fake.start(spec)
    await tick(50)
    made.refuseRead = () => null
    made.clock.advance(QUIET_MS)
    await settled(fake, Object.keys(SCHOOL))
    expect(made.sent).toEqual([{ message: MESSAGES.reopened, paths: Object.keys(SCHOOL) }])
  })

  it.each([1, 2, 3])('land nothing in another folder at the start after a crash with %d of them emptied', async count => {
    const { fake, spec, made } = await pickedWhileOff()
    made.refuseWrite = () => made.writes.length >= count
    await fake.start(spec)
    await until(() => made.writes.length === count)
    await tick(50)
    await fake.stop()
    await fake.start(plugin().spec)
    await settled(fake, Object.keys(SCHOOL))
    const said = [...await messages(fake, 'todo.md'), ...await messages(fake, 'b.md')]
    expect(said.filter(message => message !== MESSAGES.reopened && message !== MESSAGES.baseline)).toEqual([])
  })

  // Nothing tells the two apart, and dropping the lists would lose the edits of a folder that is the same
  it('are taken as the folder\'s own where another holds the same names and a commit of each, whose other notes get a version', async () => {
    const { fake, pick, made } = await upgraded()
    pick('school', { ...WORK, 'b.md': 'school b' })
    await committedBefore(fake, NAMES)
    await fake.luoshu.write('todo.md', 'changed since')
    made.bend = {}
    made.resync()
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.start, 'before'])
    await until(async () => (await log(fake, 'b.md')).length === 1)
    expect(await messages(fake, 'b.md')).toEqual([MESSAGES.reopened])
  })

  it('are dropped in another folder that has a commit of one of the names and none of the other', async () => {
    const { fake, pick, made } = await upgraded()
    pick('school', { 'a.md': 'school a', 'todo.md': 'school todo' })
    await committedBefore(fake, ['todo.md'])
    await fake.luoshu.write('todo.md', 'changed since')
    made.bend = {}
    made.resync()
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.reopened, 'before'])
  })

  // The listing of the start finds the kept notes have no commit in School and would leave none to know Work by
  it('are still known for another folder\'s when the listing of the start ends while the check waits', async () => {
    const { fake, pick } = folders(WORK)
    await committedBefore(fake, NAMES)
    await keep(fake, { baselined: NAMES })
    const { spec, made } = plugin()
    const listed = gate()
    made.bend.list = async real => {
      await listed.opened
      return real()
    }
    await fake.start(spec)
    await fake.luoshu.write('todo.md', 'typed')
    await heard(made, 'todo.md')
    pick('school', SCHOOL)
    made.refuseRead = key => (key === 'baselined' ? 'unavailable' : null)
    made.resync()
    await tick(30)
    listed.open()
    await tick(80)
    made.refuseRead = () => null
    made.clock.advance(QUIET_MS)
    await settled(fake, Object.keys(SCHOOL))
    for (const note of Object.keys(SCHOOL)) expect(await messages(fake, note)).toEqual([MESSAGES.reopened])
  })

  // While the mark is looked for hearing ends, so the names kept are all that tells the next folder from this one
  it('are kept when hearing ends before they are let go, so an edit that waits lands in no other folder', async () => {
    const { fake, pick } = folders(WORK)
    await committedBefore(fake, NAMES)
    await keep(fake, { baselined: NAMES })
    const { spec, made } = plugin()
    made.bend = { commit: refuse('unavailable'), log: refuse('not-granted') }
    await fake.start(spec)
    await fake.luoshu.write('todo.md', 'typed in work')
    await heard(made, 'todo.md')
    await tick(50)
    const answer = gate()
    let logs = 0
    // Two for the check of the folder, the third looks for the mark
    made.bend.log = async () => {
      if (++logs > 2) await answer.opened
      throw new Refused('not-granted', 'history.log')
    }
    made.resync()
    await until(() => logs === 3)
    await heard(made, 'todo.md')
    made.ends()
    answer.open()
    await tick(50)
    expect(stored(fake, 'mark') ?? null).toBeNull()
    expect(stored(fake, 'baselined')).toEqual(NAMES)
    pick('school', SCHOOL)
    made.bend = {}
    const before = made.sent.length
    made.resync()
    await settled(fake, Object.keys(SCHOOL))
    expect(made.sent.slice(before)).toEqual([{ message: MESSAGES.reopened, paths: Object.keys(SCHOOL) }])
  })

  it.each([
    ['holds the same names', 'a.md', { 'a.md': 'school a', 'todo.md': 'school todo' }],
    ['lacks the other kept note', 'new.md', { 'new.md': 'school new', 'todo.md': 'school todo' }],
  ])('are not taken for those of another folder that %s by a commit that landed there between the pick and the resync', async (_what, edited, notes) => {
    const { fake, pick } = folders(WORK)
    await committedBefore(fake, NAMES)
    await keep(fake, { baselined: NAMES })
    const { spec, made } = plugin()
    made.bend.log = refuse('unavailable')
    await fake.start(spec)
    await until(() => stored(fake, 'baselined') !== null)
    await fake.luoshu.write(edited, 'typed in work')
    await heard(made, edited)
    await tick(50)
    expect(stored(fake, 'mark') ?? null).toBeNull()
    const answer = gate()
    made.bend = {
      commit: async real => {
        const landed = await real()
        await answer.opened
        return landed
      },
    }
    pick('school', notes)
    await fake.luoshu.write('todo.md', 'typed in school', { outside: true })
    await until(() => made.sent.length === 1)
    await tick(20)
    made.resync()
    made.bend = {}
    answer.open()
    await until(async () => (await log(fake, edited)).length === 1)
    expect(await messages(fake, edited)).toEqual([MESSAGES.reopened])
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.outside])
  })
})

describe('while the check runs', () => {
  // Each read of the mark answered as history was when asked, once the test lets it go
  function held(made: ReturnType<typeof plugin>['made']) {
    const reads: (() => void)[] = []
    made.bend.read = async real => {
      const answer = real()
      answer.catch(() => {})
      await new Promise<void>(resolve => reads.push(resolve))
      return answer
    }
    return reads
  }

  it('holds a change heard and commits it as its own in the new folder', async () => {
    const { fake, pick, made } = await onWork()
    const reads = held(made)
    pick('school', SCHOOL)
    made.resync()
    await until(() => reads.length === 1)
    await fake.luoshu.write('todo.md', 'typed in school')
    await until(() => (stored(fake, 'pending') as string[] | null)?.includes('todo.md') === true)
    expect(await log(fake, 'todo.md')).toEqual([])
    made.bend = {}
    reads[0]!()
    await heard(made, 'todo.md')
    await settled(fake, ['b.md'])
    made.clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'todo.md')).length === 1)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.quiet])
  })

  it('asks again after a second resync, whose folder decides', async () => {
    const { fake, pick, made } = await onWork()
    const reads = held(made)
    made.resync()
    await until(() => reads.length === 1)
    // Asked in Work, which holds the mark, and answered once School is picked
    await fake.luoshu.write('a.md', 'typed in work')
    await until(() => (stored(fake, 'pending') as string[] | null)?.includes('a.md') === true)
    made.bend.read = undefined
    const late = made.sent.length
    pick('school', { ...SCHOOL, 'a.md': 'school a' })
    made.resync()
    reads[0]!()
    await settled(fake, ['a.md', 'b.md', 'todo.md'])
    made.clock.advance(QUIET_MS)
    await tick(50)
    expect(made.sent.slice(late).map(sent => sent.message)).toEqual([MESSAGES.reopened])
    expect(await messages(fake, 'a.md')).toEqual([MESSAGES.reopened])
  })

  // Away and back before history answered, so what was heard in between is of the folder in the middle
  it('claims no edit for a note heard of only between two resyncs, and keeps its text as it is on disk', async () => {
    const { fake, pick, made } = await onWork()
    const reads = held(made)
    pick('school', SCHOOL)
    made.resync()
    await until(() => reads.length === 1)
    await fake.luoshu.write('todo.md', 'typed in school')
    await until(() => (stored(fake, 'pending') as string[] | null)?.includes('todo.md') === true)
    pick('work', { 'todo.md': 'changed while away' })
    made.resync()
    // None is on the list of notes kept meanwhile, so a stop before history answers leaves it to the next start
    await until(() => JSON.stringify(stored(fake, 'baselined')) === '[]')
    made.bend = {}
    for (const answer of reads) answer()
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.reopened, MESSAGES.baseline])
    await tick(50)
    expect(stored(fake, 'pending')).toEqual([])
    expect(stored(fake, 'baselined')).toContain('todo.md')
  })

  // The new listing names neither: a file that is no note and a note that is gone
  it.each([
    ['a file that is no note changed', 'data.csv', (fake: FakeCore) => fake.luoshu.write('data.csv', 'second', { outside: true })],
    ['a note removed', 'a.md', (fake: FakeCore) => fake.luoshu.remove('a.md')],
  ])('commits %s between two resyncs of the same folder', async (_name, note, change) => {
    const { fake } = await onWork()
    await fake.luoshu.write('data.csv', 'first', { outside: true })
    await until(async () => (await log(fake, 'data.csv')).length === 1)
    // A new run, which has heard of neither
    await fake.stop()
    const { spec, made } = plugin()
    await fake.start(spec)
    await tick(50)
    const reads = held(made)
    made.resync()
    await until(() => reads.length === 1)
    await change(fake)
    await until(() => (stored(fake, 'pending') as string[] | null)?.includes(note) === true)
    made.resync()
    made.bend = {}
    for (const answer of reads) answer()
    await until(async () => (await log(fake, note)).length === 2)
  })

  it('commits nothing at a stop before history could say and leaves it to the next start', async () => {
    const { fake, pick, made } = await onWork()
    await fake.luoshu.write('a.md', 'typed')
    await heard(made, 'a.md')
    made.bend.read = async () => { throw new Refused('unavailable', 'history.read') }
    const before = made.sent.length
    made.resync()
    await fake.luoshu.write('todo.md', 'typed')
    await tick(30)
    await fake.stop()
    expect(made.sent).toHaveLength(before)
    expect(stored(fake, 'pending')).toEqual(['a.md', 'todo.md'])
    pick('work')
    await fake.start(plugin().spec)
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    for (const note of ['a.md', 'todo.md']) expect((await messages(fake, note))[0]).toBe(MESSAGES.start)
  })
})

describe('the lists kept in storage', () => {
  // As a crash in Work left them, an edit waiting among them
  async function crashedOnWork() {
    const { fake, pick } = await onWork()
    const values = { baselined: stored(fake, 'baselined'), mark: stored(fake, 'mark'), pending: ['todo.md'] }
    await fake.stop()
    await keep(fake, values)
    return { fake, pick }
  }

  it('are not taken for another folder\'s at the next start, though it holds the same names and has a commit of each', async () => {
    const { fake, pick } = await crashedOnWork()
    pick('school', { 'a.md': 'school a', 'todo.md': 'school todo' })
    for (const note of ['a.md', 'todo.md']) {
      const reply = await fake.call('history.commit', { paths: [note], message: 'before' }, { grants: [{ type: 'history', access: 'commit', paths: ['**'] }] })
      expect(reply.ok).toBe(true)
    }
    await fake.luoshu.write('todo.md', 'changed since')
    const { spec, made } = plugin()
    await fake.start(spec)
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    await tick(50)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.reopened, 'before'])
    expect(made.sent.map(sent => sent.message)).toEqual([MESSAGES.reopened])
  })

  it('are taken as they are at the next start in the same folder', async () => {
    const { fake } = await crashedOnWork()
    await fake.luoshu.write('todo.md', 'typed')
    const { spec, made } = plugin()
    await fake.start(spec)
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    await tick(50)
    expect(made.sent).toEqual([{ message: MESSAGES.start, paths: ['todo.md'] }])
  })

  it('commit an edit made while the gate was down at start as an edit', async () => {
    const { fake } = await crashedOnWork()
    const { spec, made } = plugin()
    made.bend.read = refuse('policy-down')
    await fake.start(spec)
    await fake.luoshu.write('a.md', 'typed')
    await until(() => (stored(fake, 'pending') as string[]).includes('a.md'))
    made.bend = {}
    made.resync()
    await until(async () => (await log(fake, 'a.md')).length === 2)
    expect((await messages(fake, 'a.md'))[0]).toBe(MESSAGES.dropped)
  })

  it('wait for the mark at a resync, which tells another folder with the same names and a commit of each', async () => {
    const { fake, pick } = await crashedOnWork()
    const { spec, made } = plugin()
    made.refuseRead = key => (key === 'mark' ? 'unavailable' : null)
    await fake.start(spec)
    await fake.luoshu.write('todo.md', 'typed in work')
    await heard(made, 'todo.md')
    pick('school', { 'a.md': 'school a', 'todo.md': 'school todo' })
    await committedBefore(fake, ['a.md', 'todo.md'])
    pick('school', { 'todo.md': 'changed since' })
    made.resync()
    await tick(50)
    made.refuseRead = () => null
    made.clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.reopened, 'before'])
  })

  it.each(['policy-down', 'timeout'])('lose nothing when a resync comes before the mark could be read, refused %s', async code => {
    const { fake } = await crashedOnWork()
    await fake.luoshu.write('todo.md', 'typed')
    const { spec, made } = plugin()
    made.refuseRead = () => code
    await fake.start(spec)
    made.resync()
    for (let round = 0; round < 4; round++) {
      await tick(20)
      made.clock.advance(QUIET_MS)
    }
    await tick(20)
    expect(made.sent).toEqual([])
    made.refuseRead = () => null
    made.clock.advance(QUIET_MS)
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    expect(made.sent[0]).toEqual({ message: MESSAGES.start, paths: ['todo.md'] })
    expect(await log(fake, 'a.md')).toHaveLength(1)
  })

  it.each([[[]], [{ path: 'a.md' }], [{ path: '../a.md', commit: 'a'.repeat(40) }], [{ path: 'a.md', commit: 'main' }]])('reads %j kept as the mark as none', async mark => {
    const { fake } = folders(WORK)
    await fake.start(definePlugin({
      start: async ctx => {
        await ctx.storage.set({ key: 'mark', value: mark })
        await ctx.storage.set({ key: 'pending', value: ['a.md'] })
      },
    }))
    await fake.stop()
    await fake.start(plugin().spec)
    await settled(fake, ['todo.md'])
    expect(await messages(fake, 'a.md')).toEqual([MESSAGES.start])
  })

  it.each([1, 2, 3])('lose no edit of the folder before to a crash with %d of them emptied', async count => {
    const { fake, pick } = await onWork()
    await fake.stop()
    // A run that kept neither note itself, so both stay on the list when changed
    const { spec, made } = plugin()
    await fake.start(spec)
    await tick(50)
    await fake.luoshu.write('todo.md', 'typed')
    await until(() => JSON.stringify(stored(fake, 'pending')) === '["todo.md"]')
    await tick(50)
    const from = made.writes.length
    made.refuseWrite = () => made.writes.length >= from + count
    pick('school', SCHOOL)
    made.resync()
    await until(() => made.writes.length === from + count)
    await tick(50)
    await fake.stop()
    pick('work')
    await fake.start(plugin().spec)
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    expect(await log(fake, 'a.md')).toHaveLength(1)
  })

  // Else a crash would leave the notes saved while nothing was heard on the list of an earlier run
  it('lose the notes kept once changes went unheard, though the list was too large to store before', async () => {
    const { fake, pick } = await onWork()
    await fake.stop()
    pick('work', { 'new.md': 'made while it was off' })
    const { spec, made } = plugin()
    made.tooLarge = true
    await fake.start(spec)
    await until(async () => (await log(fake, 'new.md')).length === 1)
    await tick(50)
    expect(stored(fake, 'baselined')).toEqual(Object.keys(WORK))
    made.tooLarge = false
    const listed = gate()
    made.bend.list = async real => {
      await listed.opened
      return real()
    }
    made.ends()
    made.resync()
    await until(() => JSON.stringify(stored(fake, 'baselined')) === '[]')
    listed.open()
  })

  // A crash stores nothing more, so the notes kept go as soon as changes went unheard
  it.each(['ends', 'resync'] as const)('lose the notes kept before the folder is known, once hearing %s, though the list was too large to store before', async how => {
    const { fake, pick } = await onWork()
    await fake.stop()
    pick('work', { 'new.md': 'made while it was off' })
    const { spec, made } = plugin()
    made.tooLarge = true
    await fake.start(spec)
    await until(async () => (await log(fake, 'new.md')).length === 1)
    await tick(50)
    expect(stored(fake, 'baselined')).toEqual(Object.keys(WORK))
    made.tooLarge = false
    made.bend.read = refuse('unavailable')
    made[how]()
    await until(() => JSON.stringify(stored(fake, 'baselined')) === '[]')
    expect(stored(fake, 'mark')).toBeTruthy()
  })

  it('are emptied before the mark of the folder before goes, and not written again until then', async () => {
    const { fake, pick, made } = await onWork()
    await fake.luoshu.write('todo.md', 'typed')
    await until(() => JSON.stringify(stored(fake, 'pending')) === '["todo.md"]')
    const work = stored(fake, 'mark')
    let refusing = true
    made.refuseWrite = key => refusing && key === 'baselined'
    const from = made.writes.length
    pick('school', SCHOOL)
    made.resync()
    await until(async () => (await log(fake, 'b.md')).length === 1)
    await tick(50)
    expect(stored(fake, 'mark')).toEqual(work)
    expect(made.writes.slice(from).filter(write => write.key === 'pending').every(write => JSON.stringify(write.value) === '[]')).toBe(true)
    refusing = false
    await fake.luoshu.write('todo.md', 'typed in school')
    await until(() => stored(fake, 'mark') != null && JSON.stringify(stored(fake, 'mark')) !== JSON.stringify(work))
    const keys = made.writes.slice(from).map(write => write.key)
    expect(keys.lastIndexOf('mark')).toBeGreaterThan(keys.indexOf('baselined'))
    expect(stored(fake, 'baselined')).not.toContain('a.md')
  })
})
