import { afterEach, describe, expect, it } from 'vitest'
import { switched } from '../../test/switched.ts'
import search from '../src/worker.ts'
import { close, core, finds, mount, query, rows, tick, until } from './helpers.ts'

afterEach(close)

const WORK = { 'a.md': 'alpha', 'b.md': 'bravo' }
const SCHOOL = { 'a.md': 'one', 'c.md': 'charlie' }
const BLIND = 'Search can’t see changes to your notes. Type to try again'

// search with both notes of WORK indexed and a frame open on them
async function onWork() {
  const test = switched(search)
  const { fake, drawer } = core({ notes: WORK })
  await fake.start(test.plugin)
  await finds(fake, 'alpha', ['a.md'])
  await finds(fake, 'bravo', ['b.md'])
  const { pane } = await mount(drawer)
  return { fake, drawer, test, pane }
}

describe('search once its subscription ended', () => {
  it('drops what it indexed, rows drawn among it, and says why', async () => {
    const { fake, test, pane } = await onWork()
    pane.type('alpha')
    await until(() => rows(pane).includes('a.md'))
    test.ends()
    await until(() => pane.status === BLIND)
    expect(rows(pane)).toEqual([])
    expect(await query(fake, 'alpha')).toEqual([])
    expect(await query(fake, 'bravo')).toEqual([])
  })

  it('reads no note named by a listing that was on its way', async () => {
    const test = switched(search)
    const { fake } = core({ notes: WORK })
    test.lateListings = 1
    await fake.start(test.plugin)
    await until(() => test.heldListings() === 1)
    test.ends()
    test.releaseListings()
    await tick(100)
    expect(test.reads).toEqual([])
    expect(await query(fake, 'alpha')).toEqual([])
  })

  it('takes in no read that was on its way', async () => {
    const test = switched(search)
    const { fake } = core({ notes: WORK })
    test.bend = () => 'late'
    await fake.start(test.plugin)
    await until(() => test.held() === 2)
    test.bend = () => null
    test.ends()
    test.release()
    await tick(100)
    expect(await query(fake, 'alpha')).toEqual([])
    expect(test.reads).toHaveLength(2)
  })

  it('reads no note again that was waiting to be tried', async () => {
    const test = switched(search)
    const { fake } = core({ notes: WORK })
    test.bend = () => 'unavailable'
    await fake.start(test.plugin)
    await until(() => test.reads.length === 2)
    await tick(30)
    test.bend = () => null
    test.ends()
    await tick(1300)
    expect(test.reads).toHaveLength(2)
    expect(await query(fake, 'alpha')).toEqual([])
  })

  // hetu may ask the human at each try, so none is made on its own, a query of another plugin among them
  it('starts again on words typed once hetu allows it, with the notes there now and the line gone', async () => {
    const { fake, test, pane } = await onWork()
    test.ends()
    await until(() => pane.status === BLIND)
    await test.pick(fake, SCHOOL)
    test.refuseOn = null
    expect(await query(fake, 'one')).toEqual([])
    await tick(1100)
    expect(test.subscribes).toBe(1)
    pane.type('one')
    await until(() => pane.status === '1 note')
    expect(rows(pane)).toEqual(['a.md'])
    expect(test.subscribes).toBe(2)
    expect(await query(fake, 'bravo')).toEqual([])
    await fake.luoshu.write('d.md', 'delta')
    await finds(fake, 'delta', ['d.md'])
  })

  it('tries once for keys typed close together and again on a later one while hetu refuses', async () => {
    const { test, pane } = await onWork()
    test.ends()
    await until(() => pane.status === BLIND)
    for (const typed of ['a', 'al', 'alp', 'alph']) {
      pane.type(typed)
      await tick(30)
    }
    expect(test.subscribes).toBe(2)
    await tick(1100)
    expect(pane.status).toBe(BLIND)
    pane.type('alpha')
    await until(() => test.subscribes === 3)
    await tick(50)
    expect(pane.status).toBe(BLIND)
  })

  it('reads nothing while hetu refuses its subscription from the start, until words are typed once it is allowed', async () => {
    const test = switched(search)
    test.refuseOn = 'switched-off'
    const { fake, drawer } = core({ notes: WORK })
    expect(await fake.start(test.plugin)).toEqual({ state: 'ready' })
    const { pane } = await mount(drawer)
    await until(() => pane.status === BLIND)
    await tick(50)
    expect(test.reads).toEqual([])
    expect(test.listings).toBe(0)
    test.refuseOn = null
    pane.type('alpha')
    await until(() => rows(pane).includes('a.md'))
    expect(pane.status).toBe('1 note')
  })
})
