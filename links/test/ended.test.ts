import path from 'node:path'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { switched } from '../../test/switched.ts'
import { Pane } from '../src/frame/pane.ts'
import links from '../src/worker.ts'

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const cores: FakeCore[] = []
const pumps: ReturnType<typeof setInterval>[] = []

afterEach(async () => {
  for (const pump of pumps.splice(0)) clearInterval(pump)
  for (const made of cores.splice(0)) await made.stop().then(() => made.close())
})

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

const WORK = { 'hub.md': 'to [spoke](spoke.md)', 'spoke.md': 'to [[hub]]', 'leaf.md': 'to [[hub]]' }
const BLIND = 'Links can’t see changes to your notes. Try again'

// links with hub open and its view mounted. lines is what the view draws
async function open(test = switched(links)) {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer, notes: WORK })
  cores.push(fake)
  await fake.start(test.plugin)
  await until(() => drawer.instances().length > 0)
  const frame = drawer.mountFrame(drawer.instances().at(-1)!.instance)
  const pane = new Pane({ post: data => void frame.post(data), open: () => {}, dropTokens: () => {} })
  let fed = 0
  pumps.push(setInterval(() => {
    while (fed < frame.received.length) pane.receive(frame.received[fed++])
  }, 2))
  pane.ready()
  const note = drawer.openNote('hub.md', WORK['hub.md'])
  const lines = () => pane.lines.map(line => line.text)
  const shows = (...rows: string[]) => rows.every(row => lines().includes(row))
  const marks = () => [...drawer.marks].filter(([key]) => key.startsWith(`${note} `)).flatMap(([, laid]) => laid).length
  return { fake, test, pane, lines, shows, marks }
}

async function onWork() {
  const made = await open()
  await until(() => made.shows('Linked from (2)', 'Links (1)') && !made.shows('Reading the notes') && made.marks() === 1)
  return made
}

describe('links once its subscription ended', () => {
  it('drops what it indexed, rows and link marks among it, and draws only why', async () => {
    const { test, lines, marks } = await onWork()
    test.ends()
    await until(() => lines().includes(BLIND) && marks() === 0)
    expect(lines()).toEqual([BLIND])
  })

  // hetu may ask the human at each try, so none is made on its own
  it('starts again on a press once hetu allows it, with the notes there now and the line gone', async () => {
    const { fake, test, pane, lines, shows, marks } = await onWork()
    test.ends()
    await until(() => lines().includes(BLIND))
    await test.pick(fake, { ...WORK, 'made.md': '[[hub]]' })
    test.refuseOn = null
    await tick(100)
    expect(test.subscribes).toBe(1)
    expect(lines()).toEqual([BLIND])
    pane.retry()
    await until(() => shows('Linked from (3)', 'made', 'Links (1)') && marks() === 1)
    expect(lines()).not.toContain(BLIND)
    expect(test.subscribes).toBe(2)
    await fake.luoshu.write('next.md', '[[hub]]')
    await until(() => shows('Linked from (4)', 'next'))
  })

  it('stays so while hetu refuses the press, and a later one tries once more', async () => {
    const { test, pane, lines, shows } = await onWork()
    test.ends()
    await until(() => lines().includes(BLIND))
    pane.retry()
    await until(() => test.subscribes === 2)
    await tick(100)
    expect(lines()).toEqual([BLIND])
    test.refuseOn = null
    pane.retry()
    await until(() => shows('Linked from (2)', 'Links (1)'))
    expect(test.subscribes).toBe(3)
  })

  it('takes in no read that was on its way', async () => {
    const test = switched(links)
    test.bend = () => 'late'
    const made = await open(test)
    await until(() => test.held() === 3)
    test.bend = () => null
    test.ends()
    test.release()
    await tick(150)
    expect(made.lines()).toEqual([BLIND])
    expect(made.marks()).toBe(0)
    expect(test.reads).toHaveLength(3)
  })

  it('reads nothing while hetu refuses its subscription from the start, until a press once it is allowed', async () => {
    const test = switched(links)
    test.refuseOn = 'switched-off'
    const made = await open(test)
    await until(() => made.lines().includes(BLIND))
    await tick(100)
    expect(made.lines()).toEqual([BLIND])
    expect([test.listings, test.reads.length]).toEqual([0, 0])
    test.refuseOn = null
    made.pane.retry()
    await until(() => made.shows('Linked from (2)', 'Links (1)') && !made.shows('Reading the notes'))
    expect(made.lines()).not.toContain(BLIND)
  })

  it('leaves no line of reading the notes behind a listing at start that its end overtook', async () => {
    const test = switched(links)
    test.lateListings = 1
    const made = await open(test)
    await until(() => test.heldListings() === 1)
    test.ends()
    test.releaseListings()
    await until(() => made.lines().includes(BLIND))
    test.refuseOn = null
    made.pane.retry()
    await until(() => made.shows('Linked from (2)', 'Links (1)') && !made.shows('Reading the notes'))
  })
})
