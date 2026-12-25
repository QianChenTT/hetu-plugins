import { afterEach, describe, expect, it } from 'vitest'
import { switched } from '../../test/switched.ts'
import { close, core, type Mounted, quick, row, rows, runOf, same, started, tick, until } from './helpers.ts'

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
    expect(made.pane.status).toBe('The notes were read again, so the question about todo.md closed. Nothing was deleted')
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
      expect(made.pane.status).toBe('The notes were read again, so todo.md was not deleted')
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
    expect(made.pane.status).toBe('The notes were read again, so the rename of todo.md closed. You typed done/long name')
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
    expect(made.pane.status).toBe('The notes were read again, so the rename of todo.md closed. You typed done. The notes were read again, so todo.md was not moved to done.md')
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
    await until(() => made.pane.boxLine === 'todo.md changed since you were asked. Rename again to move it as it is now')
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
    expect(made.pane.boxLine).toBe('The notes were read again, look at the path before you create it')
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
    expect(made.pane.status).toBe('The notes were read again, so new.md was not made')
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
})
