import { afterEach, describe, expect, it } from 'vitest'
import { switched } from '../../test/switched.ts'
import { close, core, mount, type Mounted, quick, row, rows, runOf, same, started, tick, until } from './helpers.ts'

afterEach(close)

const WORK = { 'todo.md': 'work', 'a.md': 'a' }
const SCHOOL = { 'todo.md': 'school', 'b.md': 'b' }

// The explorer on Work with a frame open. pick puts School behind the same luoshu, which the worker hears of only at
// test.resync() and the frame a moment after that
async function work(notes: Record<string, string> = WORK) {
  const test = switched(quick)
  const made = await started(notes, core({ notes }), test.plugin)
  await until(() => rows(made.pane).includes('todo'))
  return { ...made, test, pick: (to: Record<string, string> = SCHOOL) => test.pick(made.fake, to) }
}

function ask(made: Mounted, kind: 'asking' | 'renaming'): void {
  made.pane.select(row(made.pane, 'todo'))
  made.pane[kind]()
}

const answers = (made: Mounted) => made.frame.received.filter(data => (data as { type: string }).type === 'answer')

describe('a delete asked before a resync', () => {
  it('closes its question with a line and removes nothing on a Yes after it', async () => {
    const made = await work()
    ask(made, 'asking')
    await made.pick()
    made.test.resync()
    await until(() => rows(made.pane).includes('b'))
    made.pane.confirm()
    await tick(60)
    expect(made.fake.luoshu.read('todo.md')).toBe('school')
    expect(made.pane.mode).toEqual({ kind: 'none' })
    expect(made.pane.status).toBe('Your notes were reloaded or the folder changed, so todo.md was not deleted')
    expect(made.pane.selected).toBeNull()
  })

  it('removes nothing on a Yes the frame sent before it heard of the resync, the same bytes there or not', async () => {
    for (const there of [SCHOOL, { ...SCHOOL, 'todo.md': 'work' }]) {
      const made = await work()
      ask(made, 'asking')
      await made.pick(there)
      made.test.resync()
      made.pane.confirm()
      await until(() => answers(made).length === 1 && made.fed())
      expect(made.fake.luoshu.read('todo.md')).toBe(there['todo.md'])
      expect(made.pane.status).toBe('Your notes were reloaded or the folder changed, so todo.md was not deleted')
    }
  })

  it('sends the version read as the question was asked with a Yes the worker takes before it hears of the resync', async () => {
    const made = await work()
    ask(made, 'asking')
    await tick(20)
    await made.pick()
    made.pane.confirm()
    await until(() => answers(made).length === 1 && made.fed())
    expect(made.fake.luoshu.read('todo.md')).toBe('school')
    expect(made.pane.status).toBe('todo.md changed since it was read, look again')
  })

  it('removes the note when asked again after a resync in the same folder', async () => {
    const made = await work()
    ask(made, 'asking')
    const before = runOf(made.frame)
    made.test.resync()
    await until(() => runOf(made.frame) !== before && made.fed())
    expect(made.pane.mode).toEqual({ kind: 'none' })
    ask(made, 'asking')
    made.pane.confirm()
    await until(() => made.fake.luoshu.read('todo.md') === undefined)
  })
})

describe('a rename open at a resync', () => {
  it('closes its box with a line that holds the name typed and moves nothing on Enter after it', async () => {
    const made = await work()
    ask(made, 'renaming')
    made.pane.typed('done/long name')
    await made.pick()
    made.test.resync()
    await until(() => rows(made.pane).includes('b'))
    made.pane.submit()
    await tick(60)
    expect(made.fake.luoshu.read('todo.md')).toBe('school')
    expect(made.pane.mode).toEqual({ kind: 'none' })
    expect(made.pane.status).toBe('Your notes were reloaded or the folder changed, so the rename of todo.md closed. You typed done/long name')
  })

  it('moves nothing on an Enter the frame sent before it heard of the resync, and says so beside the name typed', async () => {
    const made = await work()
    ask(made, 'renaming')
    made.pane.typed('done')
    await made.pick()
    made.test.resync()
    made.pane.submit()
    await until(() => answers(made).length === 1 && made.fed())
    expect(made.fake.luoshu.read('todo.md')).toBe('school')
    expect(made.pane.status).toBe('Your notes were reloaded or the folder changed, so the rename of todo.md closed. You typed done. Your notes were reloaded or the folder changed, so todo.md was not moved to done.md')
  })

  it('moves nothing on an Enter the worker takes before it hears of the resync', async () => {
    const made = await work()
    ask(made, 'renaming')
    await tick(20)
    await made.pick()
    made.pane.typed('done')
    made.pane.submit()
    await until(() => answers(made).length === 1 && made.fed())
    expect(made.fake.luoshu.read('todo.md')).toBe('school')
    expect(made.fake.luoshu.read('done.md')).toBeUndefined()
  })

  it('tells of a note that changed while its box was open and moves it on the next Enter', async () => {
    const made = await work()
    ask(made, 'renaming')
    await tick(20)
    await made.fake.luoshu.write('todo.md', 'more')
    made.pane.typed('done')
    made.pane.submit()
    await until(() => made.pane.boxLine === 'todo.md changed since you opened the box. Rename again to move it as it is now')
    expect(made.pane.mode).toMatchObject({ kind: 'rename', value: 'done' })
    made.pane.submit()
    await until(() => made.fake.luoshu.read('done.md') === 'more')
  })
})

describe('a new note\'s box open at a resync', () => {
  it('keeps the name typed with a line to look at it, and makes the note on Enter after it', async () => {
    const made = await work()
    made.pane.creating()
    made.pane.typed('plans/new')
    await made.pick()
    made.test.resync()
    await until(() => rows(made.pane).includes('b'))
    expect(made.pane.mode).toEqual({ kind: 'create', value: 'plans/new' })
    expect(made.pane.boxLine).toBe('Your notes were reloaded or the folder changed, look at the path before you create it')
    made.pane.submit()
    await until(() => made.fake.luoshu.read('plans/new.md') === '')
  })

  it('makes nothing for an Enter the frame sent before it heard of the resync, the box left open', async () => {
    const made = await work()
    made.pane.creating()
    made.pane.typed('new')
    await made.pick()
    made.test.resync()
    made.pane.submit()
    await until(() => answers(made).length === 1 && made.fed())
    expect(made.fake.luoshu.read('new.md')).toBeUndefined()
    expect(made.pane.mode).toEqual({ kind: 'create', value: 'new' })
    expect(made.pane.status).toBe('Your notes were reloaded or the folder changed, so new.md was not made')
  })
})

describe('the rows from before a resync', () => {
  it('are asked nothing about until the tree listed after it comes', async () => {
    const made = await work()
    await made.pick()
    made.test.lateListings = 1
    made.test.resync()
    await until(() => made.test.heldListings() === 1)
    await tick(20)
    for (const kind of ['asking', 'renaming'] as const) {
      ask(made, kind)
      expect(made.pane.mode).toEqual({ kind: 'none' })
    }
    expect(made.pane.status).toBe('The notes are being read again, try in a moment')
    made.test.releaseListings()
    await until(() => rows(made.pane).includes('b'))
    expect(made.pane.status).toBeNull()
    ask(made, 'asking')
    expect(made.pane.mode).toEqual({ kind: 'confirm', path: 'todo.md' })
  })

  it('are named to the worker in vain by a frame that asks about one anyway', async () => {
    const made = await work()
    const old = runOf(made.frame)
    await made.pick()
    made.test.resync()
    made.frame.post({ type: 'question', question: 1, run: old, path: 'todo.md' })
    made.frame.post({ type: 'delete', ask: 1, question: 1, path: 'todo.md' })
    await until(() => answers(made).length === 1)
    expect(made.fake.luoshu.read('todo.md')).toBe('school')
  })

  it('are never drawn again from a listing begun before it', async () => {
    const made = await work()
    made.test.lateListings = 1
    await made.fake.luoshu.write('c.md', '')
    await until(() => made.test.heldListings() === 1)
    await made.pick()
    made.test.resync()
    made.test.releaseListings()
    await until(() => rows(made.pane).includes('b'))
    const names = made.frame.received.flatMap(data => (data as { folders?: { notes: string[] }[] }).folders?.[0]?.notes ?? [])
    expect(names).not.toContain('c.md')
    expect(same(rows(made.pane), ['b', 'todo'])).toBe(true)
  })

  it('go once a listing refused after it is asked for again, with no change of a note', async () => {
    const made = await work()
    await made.pick()
    made.fake.luoshu.refuseNext('unavailable')
    made.test.resync()
    await until(() => made.pane.status === 'Listing refused: unavailable')
    ask(made, 'asking')
    expect([made.pane.mode, made.pane.status]).toEqual([{ kind: 'none' }, 'Listing refused: unavailable'])
    await until(() => rows(made.pane).includes('b'))
    expect(made.pane.status).toBeNull()
  })

  // hetu answers not-granted when the folder was moved during the walk, and no resync follows it
  it.each(['not-granted', 'switched-off'] as const)('go once a listing refused %s after it is asked for again', async code => {
    const made = await work()
    await made.pick()
    made.fake.luoshu.refuseNext(code)
    made.test.resync()
    await until(() => made.pane.status === `Listing refused: ${code}`)
    await until(() => rows(made.pane).includes('b'))
    ask(made, 'asking')
    expect(made.pane.mode).toEqual({ kind: 'confirm', path: 'todo.md' })
  })

  it('are asked for again by one timer however many listings were refused', async () => {
    const made = await work()
    await made.pick()
    const before = made.test.listings
    for (let i = 0; i < 20; i++) made.fake.luoshu.refuseNext('unavailable')
    made.test.resync()
    // Each change asks for a listing of its own, refused too
    for (let i = 1; i <= 4; i++) {
      await until(() => made.test.listings === before + i)
      await tick(30)
      if (i < 4) await made.fake.luoshu.write('todo.md', `school ${i}`)
    }
    // A second after the first one refused, then two more after that one
    await tick(2500)
    expect(made.test.listings - before).toBe(5)
  }, 10_000)

  it('are drawn for no frame loaded before the tree listed after it comes', async () => {
    const made = await work()
    await made.pick()
    made.test.lateListings = 1
    made.test.resync()
    await until(() => made.test.heldListings() === 1)
    const loaded = await mount(made.drawer)
    await tick(40)
    expect(rows(loaded.pane)).toEqual([])
    made.test.releaseListings()
    await until(() => rows(loaded.pane).includes('b'))
  })

  it('go on a Delete once the new tree was refused each time it was sent', async () => {
    const made = await work()
    await made.pick()
    const count = (type: string) => made.frame.received.filter(data => (data as { type: string }).type === type).length
    const statuses = count('status')
    made.test.lateListings = 1
    made.test.resync()
    await until(() => made.test.heldListings() === 1 && count('resync') === 1)
    // The tree goes first in each send, so it is the one refused, and its status line comes
    made.drawer.refuseNext('view.post', 'throttled')
    made.test.releaseListings()
    for (let sent = 1; sent <= 4; sent++) {
      await until(() => count('status') === statuses + sent)
      if (sent < 4) made.drawer.refuseNext('view.post', 'throttled')
    }
    await tick(700)
    expect(rows(made.pane)).not.toContain('b')
    ask(made, 'asking')
    expect([made.pane.mode, made.pane.status]).toEqual([{ kind: 'none' }, 'The notes are being read again, try in a moment'])
    await until(() => rows(made.pane).includes('b'))
    ask(made, 'asking')
    expect(made.pane.mode).toEqual({ kind: 'confirm', path: 'todo.md' })
  }, 10_000)
})

describe('a question the frame names', () => {
  it('is kept for no path the listing lacks, though a note comes there before the yes', async () => {
    const made = await work()
    const run = runOf(made.frame)
    made.frame.post({ type: 'question', question: 1, run, path: 'later.md' })
    await tick(20)
    expect(made.test.reads).toEqual([])
    await made.fake.luoshu.write('later.md', 'x')
    await until(() => rows(made.pane).includes('later'))
    made.frame.post({ type: 'delete', ask: 1, question: 1, path: 'later.md' })
    await until(() => answers(made).length === 1)
    expect(made.fake.luoshu.read('later.md')).toBe('x')
  })
})

describe('a rename refused before its move', () => {
  it('says a note over the size of a read is too big, and calls no name taken that no move refused', async () => {
    const made = await work()
    const refusedAs = async (bent: string) => {
      made.test.bend = () => bent
      ask(made, 'renaming')
      made.pane.typed('x')
      made.pane.submit()
      await until(() => made.pane.boxLine !== null)
      const line = made.pane.boxLine
      made.pane.cancel()
      return line
    }
    expect(await refusedAs('too-large')).toBe('todo.md is too big for Files to rename')
    expect(await refusedAs('failed')).toBe('Can’t move todo.md to x.md: failed')
    expect(await refusedAs('stale')).toBe('Can’t move todo.md to x.md: stale')
  })
})

describe('a subscription that ended', () => {
  const BLIND = 'Files can’t see changes to your notes, so it can’t create, rename or delete them'

  it('lets nothing be asked, made, moved or removed after a pick it did not hear of', async () => {
    const made = await work()
    made.test.ends()
    await until(() => made.pane.status === BLIND)
    await made.pick()
    for (const kind of ['asking', 'renaming'] as const) {
      ask(made, kind)
      expect(made.pane.mode).toEqual({ kind: 'none' })
    }
    made.pane.creating()
    expect([made.pane.mode, made.pane.status]).toEqual([{ kind: 'none' }, BLIND])
    // A frame that asks anyway, under the newest run
    const run = runOf(made.frame)
    made.frame.post({ type: 'question', question: 9, run, path: 'todo.md' })
    made.frame.post({ type: 'delete', ask: 91, question: 9, path: 'todo.md' })
    made.frame.post({ type: 'rename', ask: 92, question: 9, from: 'todo.md', to: 'x' })
    made.frame.post({ type: 'create', ask: 93, run, path: 'y' })
    await until(() => answers(made).length === 3)
    expect([made.fake.luoshu.read('todo.md'), made.fake.luoshu.read('x.md'), made.fake.luoshu.read('y.md')]).toEqual(['school', undefined, undefined])
    expect(answers(made)).toContainEqual({ type: 'answer', ask: 91, ok: false, text: 'Files can’t see changes to your notes, so todo.md was not deleted' })
  })

  it('closes a delete question and a rename box, the name typed kept in the line', async () => {
    const made = await work()
    ask(made, 'asking')
    made.test.ends()
    await until(() => made.pane.mode.kind === 'none')
    expect(made.pane.status).toBe(`todo.md was not deleted. ${BLIND}`)
    const other = await work()
    ask(other, 'renaming')
    other.pane.typed('long name')
    other.test.ends()
    await until(() => other.pane.mode.kind === 'none')
    expect(other.pane.status).toBe(`The rename of todo.md closed. You typed long name. ${BLIND}`)
  })

  it('is told to a frame loaded after it', async () => {
    const made = await work()
    made.test.ends()
    await until(() => made.pane.status === BLIND)
    const loaded = await mount(made.drawer)
    await until(() => loaded.pane.status === BLIND)
  })

  // hetu may ask the human at each try, so none is made on its own
  it('is made again on a press once hetu allows it, with the rows of the folder there now, and never without one', async () => {
    const made = await work()
    made.test.ends()
    await until(() => made.pane.status === BLIND)
    await made.pick()
    await tick(100)
    expect(made.test.subscribes).toBe(1)
    made.test.refuseOn = null
    ask(made, 'asking')
    expect(made.pane.mode).toEqual({ kind: 'none' })
    await until(() => rows(made.pane).includes('b') && made.pane.status === null)
    expect(made.test.subscribes).toBe(2)
    ask(made, 'asking')
    made.pane.confirm()
    await until(() => made.fake.luoshu.read('todo.md') === undefined)
    await made.fake.luoshu.write('c.md', '')
    await until(() => rows(made.pane).includes('c'))
  })

  it('stays ended while hetu refuses it again, and a later press tries once more', async () => {
    const made = await work()
    made.test.ends()
    await until(() => made.pane.status === BLIND)
    ask(made, 'asking')
    await until(() => made.test.subscribes === 2)
    await tick(1100)
    expect(made.pane.status).toBe(BLIND)
    made.test.refuseOn = null
    ask(made, 'asking')
    await until(() => made.pane.status === null)
    expect(made.test.subscribes).toBe(3)
  })
  it('is what one refused at start is too, until a press once hetu allows it', async () => {
    const test = switched(quick)
    test.refuseOn = 'switched-off'
    const { fake, drawer } = core({ notes: WORK })
    expect(await fake.start(test.plugin)).toEqual({ state: 'ready' })
    const { pane, frame } = await mount(drawer)
    await until(() => pane.status === BLIND && rows(pane).includes('todo'))
    pane.creating()
    expect(pane.mode).toEqual({ kind: 'none' })
    frame.post({ type: 'create', ask: 93, run: runOf(frame), path: 'y' })
    await until(() => frame.received.some(data => (data as { ask?: number }).ask === 93))
    expect(fake.luoshu.read('y.md')).toBeUndefined()
    test.refuseOn = null
    await tick(1100)
    pane.creating()
    await until(() => pane.status === null)
    pane.creating()
    expect(pane.mode.kind).toBe('create')
  })
})
