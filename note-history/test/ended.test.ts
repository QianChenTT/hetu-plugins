import { definePlugin, type PluginContext, Refused, type UiNode } from '@hetu/sdk'
import type { FakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { switched } from '../../test/switched.ts'
import { Committer, MESSAGES } from '../src/committer.ts'
import { QUIET_MS } from '../src/schedule.ts'
import { Viewer } from '../src/viewer.ts'
import { close, folders, log, TestClock, tick, until } from './helpers.ts'

afterEach(close)

const WORK = { 'a.md': 'work a', 'gone.md': 'work gone', 'todo.md': 'work todo' }
const SCHOOL = { 'b.md': 'school b', 'todo.md': 'school todo' }
const BLIND = 'Note history can’t see changes to your notes, so it keeps no new versions. Try again'
const RELOADED = 'Your notes were reloaded or the folder changed, pick the version again'

type Commit = PluginContext['history']['commit']
type EditorRead = PluginContext['editor']['read']

// The view and the committer as the worker starts them, on a clock the test moves, their subscription a test's to end.
// commit and read answer in the place of history and of the editor
function noteHistory() {
  const clock = new TestClock()
  const made = {
    clock, sent: [] as string[], commit: null as ((real: () => ReturnType<Commit>) => ReturnType<Commit>) | null,
    read: null as ((real: () => ReturnType<EditorRead>) => ReturnType<EditorRead>) | null,
    // Whether history refuses each read of a version, so no check of the folder ends
    unread: false,
  }
  const test = switched(definePlugin({
    start: async ctx => {
      const commit: Commit = (args, more) => {
        made.sent.push(args.message)
        const real = () => ctx.history.commit(args, more)
        return made.commit === null ? real() : made.commit(real)
      }
      const read: PluginContext['history']['read'] = async (args, more) => {
        if (made.unread) throw new Refused('unavailable', 'history.read')
        return ctx.history.read(args, more)
      }
      // The editor's methods sit on its prototype, so a proxy swaps read and binds the rest
      const editor = new Proxy(ctx.editor, {
        get: (target, key) => {
          if (key === 'read') return (instance: string) => (made.read === null ? target.read(instance) : made.read(() => target.read(instance)))
          const value = Reflect.get(target, key) as unknown
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      const used = { ...ctx, editor, history: { ...ctx.history, commit, read } } as PluginContext
      const committer = new Committer(used, { clock })
      await new Viewer(used, committer).start()
      await committer.start()
    },
  }))
  return { made, test }
}

function nodes(tree: UiNode | null): UiNode[] {
  if (tree === null) return []
  const kids = [...((tree as { children?: UiNode[] }).children ?? []), ...((tree as { rows?: UiNode[] }).rows ?? [])]
  return [tree, ...kids.flatMap(nodes)]
}

// What the view draws
function look(drawer: FakeDrawer) {
  const instance = () => drawer.instances()[0]!.instance
  const find = (id: string) => (drawer.instances().length === 0 ? [] : nodes(drawer.tree(instance()))).find(node => node.id === id)
  return {
    has: (id: string) => find(id) !== undefined,
    text: (id: string) => (find(id) as { text?: string } | undefined)?.text,
    rows: () => (find('log') as { rows?: UiNode[] } | undefined)?.rows ?? [],
    click: (node: string) => drawer.emit({ topic: 'view.event', instance: instance(), node, type: 'click' }),
  }
}

const stored = (fake: FakeCore, key: string) => fake.stored('storage', key)
const pending = (fake: FakeCore) => JSON.stringify(stored(fake, 'pending') ?? [])
const messages = async (fake: FakeCore, note: string) => (await log(fake, note)).map(commit => commit.message)

async function kept(fake: FakeCore, notes: readonly string[]): Promise<void> {
  await until(() => JSON.stringify(stored(fake, 'baselined')) === JSON.stringify([...notes].sort()))
  await tick(50)
}

// Work with a version of each note kept
async function onWork() {
  const { fake, drawer, pick } = folders(WORK)
  const { made, test } = noteHistory()
  await fake.start(test.plugin)
  await kept(fake, Object.keys(WORK))
  return { fake, drawer, pick, made, test, view: look(drawer) }
}

// An edit of todo.md and the removal of gone.md wait for their commit
async function waiting() {
  const all = await onWork()
  await all.fake.luoshu.write('todo.md', 'typed in work')
  await all.fake.luoshu.remove('gone.md')
  await until(() => pending(all.fake) === '["gone.md","todo.md"]')
  return all
}

// The press on the line once hetu allows the subscription
async function allowed({ test, view }: { test: { refuseOn: string | null }, view: ReturnType<typeof look> }): Promise<void> {
  test.refuseOn = null
  await until(() => view.text('listen') === BLIND)
  view.click('listen')
  await until(() => !view.has('listen'))
}

describe('note history once its subscription ended', () => {
  it('commits nothing in a folder picked unheard and records what waited once it hears again in its own', async () => {
    const all = await waiting()
    const { fake, pick, made, test } = all
    const before = made.sent.length
    test.ends()
    pick('school', SCHOOL)
    for (let round = 0; round < 3; round++) {
      made.clock.advance(QUIET_MS)
      await tick(30)
    }
    expect(made.sent).toHaveLength(before)
    for (const note of ['todo.md', 'b.md', 'gone.md']) expect(await log(fake, note)).toEqual([])
    expect(pending(fake)).toBe('["gone.md","todo.md"]')
    pick('work')
    await allowed(all)
    for (const note of ['todo.md', 'gone.md']) await until(async () => (await log(fake, note)).length === 2)
    expect((await messages(fake, 'todo.md'))[0]).toBe(MESSAGES.quiet)
    await until(() => pending(fake) === '[]')
  })

  it('commits nothing of changes from outside gathered or queued as it ended', async () => {
    const all = await onWork()
    const { fake, pick, made, test } = all
    const before = made.sent.length
    await fake.luoshu.write('todo.md', 'pulled', { outside: true })
    await until(() => pending(fake) === '["todo.md"]')
    expect(made.sent).toHaveLength(before)
    test.ends()
    pick('school', SCHOOL)
    await tick(150)
    expect(made.sent).toHaveLength(before)
    expect(pending(fake)).toBe('["todo.md"]')
    pick('work')
    await allowed(all)
    await until(async () => (await messages(fake, 'todo.md'))[0] === MESSAGES.outside)
  })

  it('tries a commit history refused as it ended in its own folder alone', async () => {
    const all = await waiting()
    const { fake, pick, made, test } = all
    let answer = () => {}
    made.commit = () => new Promise((_, reject) => { answer = () => reject(new Refused('unavailable', 'history.commit')) })
    const before = made.sent.length
    made.clock.advance(QUIET_MS)
    await until(() => made.sent.length === before + 1)
    test.ends()
    pick('school', SCHOOL)
    made.commit = null
    answer()
    await tick(30)
    made.clock.advance(QUIET_MS)
    await tick(50)
    expect(made.sent).toHaveLength(before + 1)
    expect(await log(fake, 'todo.md')).toEqual([])
    pick('work')
    await allowed(all)
    await until(async () => (await log(fake, 'gone.md')).length === 2)
    expect(await log(fake, 'todo.md')).toHaveLength(2)
  })

  // It may have been made in either folder
  it('keeps what a commit answered after the end held, for the next start in its own folder', async () => {
    const { fake, pick, made, test } = await waiting()
    let answer = () => {}
    made.commit = () => new Promise(resolve => { answer = () => resolve({ commit: null } as Awaited<ReturnType<Commit>>) })
    const before = made.sent.length
    made.clock.advance(QUIET_MS)
    await until(() => made.sent.length === before + 1)
    test.ends()
    pick('school', SCHOOL)
    answer()
    await tick(50)
    expect(pending(fake)).toBe('["gone.md","todo.md"]')
    await fake.stop()
    pick('work')
    await fake.start(noteHistory().test.plugin)
    for (const note of ['todo.md', 'gone.md']) await until(async () => (await log(fake, note)).length === 2)
  })

  // What a pick it heard does: the edit's label and the removal go, no text does
  it('drops what waited when it hears again in the other folder, whose notes get a version, and the text typed gets one on going back', async () => {
    const all = await waiting()
    const { fake, pick, test } = all
    test.ends()
    pick('school', SCHOOL)
    await allowed(all)
    await kept(fake, Object.keys(SCHOOL))
    for (const note of Object.keys(SCHOOL)) expect(await messages(fake, note)).toEqual([MESSAGES.reopened])
    pick('work')
    test.resync()
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.reopened, MESSAGES.baseline])
  })

  it('gives a note made meanwhile in the same folder its first version', async () => {
    const all = await onWork()
    all.test.ends()
    all.pick('work', { 'made.md': 'made unheard' })
    await allowed(all)
    await until(async () => (await log(all.fake, 'made.md')).length === 1)
    expect(await messages(all.fake, 'made.md')).toEqual([MESSAGES.reopened])
  })

  // Work kept by a run before this one, so none of its notes is heard of in this one
  async function again(change: Record<string, unknown> = {}) {
    const { fake, drawer, pick } = await onWork()
    await fake.stop()
    await fake.start(definePlugin({
      start: async ctx => { for (const [key, value] of Object.entries(change)) await ctx.storage.set({ key, value: value as null }) },
    }))
    await fake.stop()
    const { made, test } = noteHistory()
    return { fake, drawer, pick, made, test, view: look(drawer) }
  }

  it('gives a note saved meanwhile in the same folder a version, an edit that waited its label and a note left as it was none', async () => {
    const all = await again()
    const { fake, made, test } = all
    await fake.start(test.plugin)
    await tick(50)
    await fake.luoshu.write('todo.md', 'typed')
    await until(() => pending(fake) === '["todo.md"]')
    test.ends()
    await fake.luoshu.write('a.md', 'saved unheard')
    await allowed(all)
    await until(async () => (await log(fake, 'a.md')).length === 2)
    await kept(fake, ['a.md', 'gone.md'])
    expect(await messages(fake, 'a.md')).toEqual([MESSAGES.reopened, MESSAGES.baseline])
    expect(await messages(fake, 'todo.md')).toEqual([MESSAGES.dropped, MESSAGES.baseline])
    expect(await messages(fake, 'gone.md')).toEqual([MESSAGES.baseline])
    expect(made.sent).toEqual([MESSAGES.dropped, MESSAGES.reopened])
  })

  it('gives a note saved meanwhile a version though a commit of it from before was answered after the listing', async () => {
    const all = await again()
    const { fake, pick, made, test } = all
    let answer = () => {}
    made.commit = async real => {
      const landed = await real()
      await new Promise<void>(resolve => { answer = resolve })
      return landed
    }
    pick('work', { 'new.md': 'made while it was off' })
    await fake.start(test.plugin)
    await until(async () => (await log(fake, 'new.md')).length === 1)
    test.ends()
    made.commit = null
    await fake.luoshu.write('new.md', 'saved unheard')
    const { listings } = test
    await allowed(all)
    await until(() => test.listings > listings)
    await tick(50)
    answer()
    await until(async () => (await log(fake, 'new.md')).length === 2)
  })

  // A crash during the listing leaves the note saved meanwhile to the next start
  it('takes the list kept out of storage before it lists the notes again, once the folder has its mark', async () => {
    const all = await again({ mark: null })
    const { fake, test } = all
    test.refuseOn = 'switched-off'
    test.lateListings = 1
    await fake.start(test.plugin)
    await fake.luoshu.write('a.md', 'saved unheard')
    await allowed(all)
    await until(() => test.heldListings() === 1)
    await until(() => JSON.stringify(stored(fake, 'baselined')) === '[]')
    expect(stored(fake, 'mark')).toBeTruthy()
    test.releaseListings()
    await until(async () => (await log(fake, 'a.md')).length === 2)
  })

  // The next save of the note would take the text saved meanwhile with it
  it.each(['ended', 'was refused at start'])('gives a note saved after its subscription %s a version at the next start that hears, with no press before the quit', async how => {
    const { fake, test } = await again()
    if (how === 'was refused at start') test.refuseOn = 'switched-off'
    await fake.start(test.plugin)
    await tick(50)
    if (how === 'ended') test.ends()
    await fake.luoshu.write('a.md', 'saved unheard')
    await tick(50)
    await fake.stop()
    expect(stored(fake, 'mark')).toBeTruthy()
    await fake.start(noteHistory().test.plugin)
    await until(async () => (await log(fake, 'a.md')).length === 2)
    await kept(fake, Object.keys(WORK))
    for (const note of ['todo.md', 'gone.md']) expect(await log(fake, note)).toHaveLength(1)
  })

  it('puts no edit that waited in another folder at the next start and gives the notes of its own a version on going back', async () => {
    const { fake, pick, test } = await waiting()
    test.ends()
    await fake.luoshu.write('a.md', 'saved unheard')
    await fake.stop()
    pick('school', SCHOOL)
    const next = noteHistory()
    await fake.start(next.test.plugin)
    await kept(fake, Object.keys(SCHOOL))
    expect(next.made.sent).toEqual([MESSAGES.reopened])
    expect(await log(fake, 'gone.md')).toEqual([])
    pick('work')
    next.test.resync()
    for (const note of ['a.md', 'todo.md']) await until(async () => (await log(fake, note)).length === 2)
  })

  it('takes no note of a listing on its way into the folder it hears again in', async () => {
    const { fake, drawer, pick } = folders(WORK)
    const { made, test } = noteHistory()
    test.lateListings = 1
    await fake.start(test.plugin)
    await until(() => test.heldListings() === 1)
    test.ends()
    pick('school', SCHOOL)
    test.releaseListings()
    await tick(50)
    expect(made.sent).toEqual([])
    await allowed({ test, view: look(drawer) })
    await kept(fake, Object.keys(SCHOOL))
    expect(await log(fake, 'a.md')).toEqual([])
  })

  it('commits nothing at a stop and nothing at a start refused in the other folder, and loses none of it', async () => {
    const { fake, drawer, pick, made, test } = await waiting()
    const lists = () => ['pending', 'mark'].map(key => stored(fake, key))
    const before = lists()
    expect(before[1]).toBeTruthy()
    const sent = made.sent.length
    test.ends()
    pick('school', SCHOOL)
    await fake.stop()
    expect(made.sent).toHaveLength(sent)
    const next = noteHistory()
    next.test.refuseOn = 'switched-off'
    expect(await fake.start(next.test.plugin)).toEqual({ state: 'ready' })
    await tick(50)
    next.made.clock.advance(QUIET_MS)
    await tick(50)
    expect(next.made.sent).toEqual([])
    expect(next.test.listings).toBe(0)
    expect(lists()).toEqual(before)
    // So the next start gives each note saved meanwhile a version
    expect(stored(fake, 'baselined')).toEqual([])
    pick('work')
    await allowed({ test: next.test, view: look(drawer) })
    for (const note of ['todo.md', 'gone.md']) await until(async () => (await log(fake, note)).length === 2)
  })

  it('still counts an edit heard before it ended, though the check at start was not done', async () => {
    const { fake, drawer } = await onWork()
    await fake.stop()
    const { made, test } = noteHistory()
    made.unread = true
    await fake.start(test.plugin)
    await fake.luoshu.write('todo.md', 'typed in work')
    await until(() => pending(fake) === '["todo.md"]')
    test.ends()
    made.unread = false
    await allowed({ test, view: look(drawer) })
    await until(async () => (await log(fake, 'todo.md')).length === 2)
    expect((await messages(fake, 'todo.md'))[0]).toBe(MESSAGES.dropped)
  })

  // hetu may ask the human at each try, so none is made on its own
  it('subscribes again on a press alone and stays as it is while hetu refuses', async () => {
    const all = await waiting()
    const { made, test, view } = all
    const before = made.sent.length
    test.ends()
    await until(() => view.text('listen') === BLIND)
    made.clock.advance(QUIET_MS)
    await tick(100)
    expect(test.subscribes).toBe(1)
    view.click('listen')
    await until(() => test.subscribes === 2)
    await tick(50)
    expect(view.text('listen')).toBe(BLIND)
    expect(made.sent).toHaveLength(before)
    await allowed(all)
    expect(test.subscribes).toBe(3)
    await until(() => made.sent.length > before)
  })
})

describe('note history whose subscription is not heard from the start', () => {
  // As a version before the mark left them, so nothing but the subscription holds them back
  async function upgraded(bend: (test: ReturnType<typeof noteHistory>['test']) => void) {
    const { fake, drawer, pick } = folders(WORK)
    await fake.start(definePlugin({ start: async ctx => { await ctx.storage.set({ key: 'pending', value: ['todo.md'] }) } }))
    await fake.stop()
    const { made, test } = noteHistory()
    bend(test)
    expect(await fake.start(test.plugin)).toEqual({ state: 'ready' })
    const view = look(drawer)
    await until(() => view.text('listen') === BLIND)
    await tick(50)
    expect(made.sent).toEqual([])
    expect(pending(fake)).toBe('["todo.md"]')
    return { fake, pick, made, test, view }
  }

  it('starts when it is refused, commits nothing and goes on after a press once it is allowed', async () => {
    const all = await upgraded(test => { test.refuseOn = 'switched-off' })
    await allowed(all)
    await until(async () => (await log(all.fake, 'a.md')).length === 1 && (await log(all.fake, 'todo.md')).length === 1)
  })

  it('commits nothing while it stands, until the resync that starts it', async () => {
    const all = await upgraded(test => { test.stands = true })
    all.test.resync()
    await until(async () => (await log(all.fake, 'todo.md')).length === 1)
    await until(() => !all.view.has('listen'))
    expect(all.test.subscribes).toBe(1)
  })

  it('keeps the reason of a note the folder there now lacks', async () => {
    const { fake, drawer, pick } = folders(WORK)
    const reasons = [['a.md', 'too large'], ['gone.md', 'too large']]
    await fake.start(definePlugin({ start: async ctx => { await ctx.storage.set({ key: 'parked', value: reasons }) } }))
    await fake.stop()
    pick('school', SCHOOL)
    const { test } = noteHistory()
    test.refuseOn = 'switched-off'
    await fake.start(test.plugin)
    const view = look(drawer)
    await until(() => view.text('listen') === BLIND)
    await tick(50)
    expect(stored(fake, 'parked')).toEqual(reasons)
    drawer.openNote('a.md', 'school a')
    await until(() => view.has('note'))
    expect([view.has('parked'), view.text('listen')]).toEqual([false, BLIND])
    // Its promise of a first version would not hold
    drawer.openNote('b.md', 'school b')
    await tick(50)
    expect([view.has('note'), view.has('no-history')]).toEqual([true, false])
  })
})

describe('a restore', () => {
  // todo.md open with its first version picked beside the text it has now
  async function picked() {
    const all = await onWork()
    const { fake, drawer, view } = all
    const note = drawer.openNote('todo.md', 'open text')
    await until(() => view.rows().length === 1)
    const version = view.rows()[0]!.id
    view.click(version)
    await until(() => view.has('restore'))
    return { ...all, fake, note, version }
  }

  it('is not offered and does nothing while no change is heard, a version picked since among them', async () => {
    const { drawer, test, view, note, version } = await picked()
    test.ends()
    view.click('restore')
    await until(() => view.text('listen') === BLIND)
    expect([view.has('texts'), view.has('restore')]).toEqual([false, false])
    view.click(version)
    await until(() => view.has('texts'))
    expect(view.has('restore')).toBe(false)
    view.click('restore')
    await tick(50)
    expect(drawer.text(note)).toBe('open text')
  })

  it('puts no text of the folder before in a note of the one it hears again in', async () => {
    const all = await picked()
    const { drawer, pick, test, view, note, version } = all
    test.ends()
    await until(() => view.text('listen') === BLIND)
    view.click(version)
    await until(() => view.has('texts'))
    pick('school', SCHOOL)
    await allowed(all)
    await until(() => view.text('status') === RELOADED)
    expect(view.has('restore')).toBe(false)
    view.click('restore')
    await tick(50)
    expect(drawer.text(note)).toBe('open text')
  })

  it('edits nothing when the subscription ends while it reads the note', async () => {
    const { made, test, view, drawer, note } = await picked()
    let answer = () => {}
    made.read = async real => {
      const now = await real()
      await new Promise<void>(resolve => { answer = resolve })
      return now
    }
    view.click('restore')
    await tick(50)
    test.ends()
    answer()
    await tick(50)
    expect(drawer.text(note)).toBe('open text')
  })
})
