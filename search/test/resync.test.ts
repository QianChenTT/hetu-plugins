import { DRAG_PREFIX } from '@hetu/sdk/frame'
import { afterEach, describe, expect, it } from 'vitest'
import { dragged } from '../../test/dragged.ts'
import { switched } from '../../test/switched.ts'
import search from '../src/worker.ts'
import { close, core, finds, mount, query, tick, until, wrapped } from './helpers.ts'

afterEach(close)

const WORK = { 'a.md': 'alpha', 'b.md': 'bravo' }

// search with both notes of WORK indexed
async function onWork() {
  const test = switched(search)
  const { fake, drawer } = core({ notes: WORK })
  await fake.start(test.plugin)
  await finds(fake, 'alpha', ['a.md'])
  await finds(fake, 'bravo', ['b.md'])
  return { fake, drawer, test }
}

describe('search after a resync', () => {
  it('drags no note on a token held before it and gets a new one for the next drag', async () => {
    const { fake, drawer, test } = await onWork()
    const { frame, link } = await mount(drawer)
    const row = dragged(frame, 'a.md')
    link.drop = row.drop
    row.press()
    await tick(20)
    await test.pick(fake, { 'a.md': 'one' })
    test.resync()
    await finds(fake, 'one', ['a.md'])
    await tick(30)
    const carried = row.drag()
    expect(row.issued).toHaveLength(2)
    expect(row.issued[1]).not.toBe(row.issued[0])
    expect(carried).toBe(`${DRAG_PREFIX}${row.issued[1]}`)
  })

  it('finds no word read before it in a note whose new read is refused, for good or for a while', async () => {
    const { fake, test } = await onWork()
    await test.pick(fake, { 'a.md': 'one', 'b.md': 'two' })
    test.bend = path => (path === 'a.md' ? 'failed' : 'unavailable')
    test.resync()
    await tick(100)
    expect(await query(fake, 'alpha')).toEqual([])
    expect(await query(fake, 'bravo')).toEqual([])
  })

  it('finds no word read before it while the new read never comes and the listing is cut short', async () => {
    const { fake, test } = await onWork()
    await test.pick(fake, { 'a.md': 'one', 'b.md': 'two' })
    test.bend = () => 'never'
    test.cut = 1
    test.resync()
    expect(await query(fake, 'alpha')).toEqual([])
    expect(await query(fake, 'bravo')).toEqual([])
  })

  it('reads a note again later whose read failed for a while, as after a gate outage in the same folder', async () => {
    const { fake, test } = await onWork()
    test.bend = () => 'policy-down'
    test.resync()
    await tick(100)
    expect(await query(fake, 'alpha')).toEqual([])
    test.bend = () => null
    await finds(fake, 'alpha', ['a.md'], 5000)
    await finds(fake, 'bravo', ['b.md'], 5000)
  }, 10_000)

  it('ignores a read sent before it that answers after it', async () => {
    const test = switched(search)
    const { fake } = core({ notes: { 'a.md': 'alpha' } })
    test.bend = () => 'late'
    await fake.start(test.plugin)
    await until(() => test.held() === 1)
    await test.pick(fake, { 'a.md': 'one' })
    test.bend = () => 'failed'
    test.resync()
    test.release()
    await tick(100)
    expect(await query(fake, 'alpha')).toEqual([])
  })

  it('ignores the reads of one resync that answer after a second one', async () => {
    const { fake, test } = await onWork()
    await test.pick(fake, { 'a.md': 'middle', 'b.md': 'middle' })
    test.bend = () => 'late'
    test.resync()
    await until(() => test.held() === 2)
    await test.pick(fake, { 'a.md': 'last', 'b.md': 'last' })
    test.bend = () => 'failed'
    test.resync()
    test.release()
    await tick(100)
    expect(await query(fake, 'middle')).toEqual([])
    expect(test.reads.filter(path => path === 'a.md')).toHaveLength(3)
  })

  it('lists again and reads each note once, one made meanwhile too', async () => {
    const { fake, test } = await onWork()
    await test.pick(fake, { ...WORK, 'c.md': 'charlie' })
    test.reads.length = 0
    test.resync()
    await finds(fake, 'charlie', ['c.md'])
    await finds(fake, 'alpha', ['a.md'])
    await tick(100)
    expect(test.reads.sort()).toEqual(['a.md', 'b.md', 'c.md'])
  })

  it('asks again for a listing that was cut short', async () => {
    const { fake, test } = await onWork()
    await test.pick(fake, { ...WORK, 'c.md': 'charlie' })
    test.cut = 1
    test.resync()
    await finds(fake, 'charlie', ['c.md'], 6000)
  }, 10_000)

  it('answers no hit found before it when the caller\'s read is judged after it', async () => {
    let judged!: () => void
    const judging = new Promise<void>(resolve => { judged = resolve })
    let asked = 0
    const test = switched(wrapped(ctx => ({
      filterReadable: async (call, paths) => {
        asked++
        await judging
        return ctx.filterReadable(call, paths)
      },
    })))
    const { fake } = core({ notes: { 'a.md': 'alpha' } })
    await fake.start(test.plugin)
    await until(() => test.reads.length === 1)
    await tick(50)
    const answer = query(fake, 'alpha')
    await until(() => asked === 1)
    await test.pick(fake, { 'a.md': 'one' })
    test.resync()
    judged()
    expect(await answer).toEqual([])
  })

  it('asks again after a listing still in flight across it answers', async () => {
    const test = switched(search)
    const { fake } = core({ notes: WORK })
    test.lateListings = 1
    await fake.start(test.plugin)
    await until(() => test.heldListings() === 1)
    await test.pick(fake, { ...WORK, 'c.md': 'charlie' })
    test.resync()
    test.cut = 1
    test.releaseListings()
    await finds(fake, 'charlie', ['c.md'], 6000)
  }, 10_000)
})
