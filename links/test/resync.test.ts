import path from 'node:path'
import { DRAG_PREFIX } from '@hetu/sdk/frame'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { dragged } from '../../test/dragged.ts'
import { switched } from '../../test/switched.ts'
import { Pane } from '../src/frame/pane.ts'
import links from '../src/worker.ts'

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const cores: FakeCore[] = []
const pumps: ReturnType<typeof setInterval>[] = []

afterEach(async () => {
  for (const pump of pumps.splice(0)) clearInterval(pump)
  for (const made of cores.splice(0)) await made.close()
})

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

// links on a folder with one note open and its view mounted. lines is what the view draws
async function open(notes: Record<string, string>, note: string, test = switched(links)) {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer, notes })
  cores.push(fake)
  await fake.start(test.plugin)
  await until(() => drawer.instances().length > 0)
  const frame = drawer.mountFrame(drawer.instances().at(-1)!.instance)
  // What the pane's drop of the drag tokens calls
  const link: { drop?: () => void } = {}
  const pane = new Pane({ post: data => void frame.post(data), open: () => {}, dropTokens: () => link.drop?.() })
  let fed = 0
  pumps.push(setInterval(() => {
    while (fed < frame.received.length) pane.receive(frame.received[fed++])
  }, 2))
  pane.ready()
  drawer.openNote(note, '')
  const lines = () => pane.lines.map(line => line.text)
  const shows = (...rows: string[]) => rows.every(row => lines().includes(row))
  return { fake, test, frame, link, lines, shows }
}

const WORK = { 'hub.md': 'to [[spoke]]', 'spoke.md': 'to [[hub]]', 'leaf.md': 'to [[hub]]' }

async function onWork() {
  const made = await open(WORK, 'hub.md')
  await until(() => made.shows('Linked from (2)', 'Links (1)') && !made.shows('Reading the notes'))
  return made
}

describe('links after a resync', () => {
  it('drags no note on a token held before it and gets a new one for the next drag', async () => {
    const { fake, test, frame, link, shows } = await onWork()
    const row = dragged(frame, 'spoke.md')
    link.drop = row.drop
    row.press()
    await tick(20)
    await test.pick(fake, { ...WORK, 'made.md': '[[hub]]' })
    test.resync()
    await until(() => shows('Linked from (3)', 'made'))
    const carried = row.drag()
    expect(row.issued).toHaveLength(2)
    expect(row.issued[1]).not.toBe(row.issued[0])
    expect(carried).toBe(`${DRAG_PREFIX}${row.issued[1]}`)
  })

  it('draws no link read before it from a note whose new read is refused, for good or for a while', async () => {
    const { fake, test, lines, shows } = await onWork()
    await test.pick(fake, WORK)
    test.bend = read => (read === 'spoke.md' ? 'unavailable' : 'failed')
    test.resync()
    await until(() => shows('Linked from (0)', 'Links (0)'))
    await tick(100)
    expect(lines()).not.toContain('spoke')
    expect(lines()).not.toContain('leaf')
  })

  it('draws no link read before it while the new read never comes and the listing is cut short', async () => {
    const { fake, test, shows } = await onWork()
    await test.pick(fake, WORK)
    test.bend = () => 'never'
    test.cut = 1
    test.resync()
    await until(() => shows('Linked from (0)', 'Links (0)'))
  })

  it('reads a note again later whose read failed for a while, as after a gate outage in the same folder', async () => {
    const { test, shows } = await onWork()
    test.bend = () => 'policy-down'
    test.resync()
    await until(() => shows('Linked from (0)', 'Links (0)'))
    test.bend = () => null
    await until(() => shows('Linked from (2)', 'Links (1)'), 6000)
  }, 10_000)

  it('ignores a read sent before it that answers after it', async () => {
    const test = switched(links)
    test.bend = () => 'late'
    const made = await open(WORK, 'hub.md', test)
    await until(() => test.held() === 3)
    await test.pick(made.fake, WORK)
    test.bend = () => 'failed'
    test.resync()
    test.release()
    await until(() => made.shows('Linked from (0)') && !made.shows('Reading the notes'))
    await tick(100)
    expect(made.lines()).toContain('Linked from (0)')
    expect(made.lines()).toContain('Links (0)')
  })

  it('ignores the reads of one resync that answer after a second one', async () => {
    const { fake, test, lines, shows } = await onWork()
    test.bend = () => 'late'
    test.resync()
    await until(() => test.held() === 3)
    await test.pick(fake, WORK)
    test.bend = () => 'failed'
    test.resync()
    test.release()
    await tick(150)
    expect(shows('Linked from (0)', 'Links (0)')).toBe(true)
    expect(lines()).not.toContain('leaf')
  })

  it('lists again and reads each note once, one made meanwhile too', async () => {
    const { fake, test, shows } = await onWork()
    await test.pick(fake, { ...WORK, 'made.md': '[[hub]]' })
    test.reads.length = 0
    test.resync()
    await until(() => shows('Linked from (3)', 'made'))
    await tick(100)
    expect(test.reads.sort()).toEqual(['hub.md', 'leaf.md', 'made.md', 'spoke.md'])
  })

  it('asks again for a listing that was cut short', async () => {
    const { fake, test, shows } = await onWork()
    await test.pick(fake, { ...WORK, 'made.md': '[[hub]]' })
    test.cut = 1
    test.resync()
    await until(() => shows('Linked from (3)', 'made'), 8000)
  }, 10_000)

  it('forgets the files and the old names it knew before it', async () => {
    const { fake, test, lines, shows } = await open({ 'n.md': '![[pic.png]]', 'pic.png': 'x', 'other.md': '[[n]]' }, 'n.md')
    await until(() => shows('pic.png (file)', 'Linked from (1)'))
    const grants = [{ type: 'luoshu.read' as const, paths: ['**'] }, { type: 'luoshu.write' as const, paths: ['**'] }]
    await fake.call('luoshu.move', { from: 'n.md', to: 'm.md' }, { as: 'mover', grants })
    await until(() => lines().some(line => line.startsWith('Old name')))
    await test.pick(fake, { 'm.md': '![[pic.png]]', 'other.md': '[[n]]' })
    test.cut = 100
    test.resync()
    await until(() => shows('pic.png (no note)'))
    expect(lines().filter(line => line.startsWith('Old name'))).toEqual([])
  })

  it('draws no file of a listing sent before it that answers after it', async () => {
    const test = switched(links)
    test.lateListings = 1
    const made = await open({ 'n.md': '![[pic.png]]', 'pic.png': 'x' }, 'n.md', test)
    await until(() => test.heldListings() === 1)
    await test.pick(made.fake, { 'n.md': '![[pic.png]]', 'zed.md': 'z' })
    test.cut = 100
    test.resync()
    test.releaseListings()
    await until(() => made.shows('pic.png (no note)') && !made.shows('Reading the notes'))
    await tick(100)
    expect(made.lines()).not.toContain('pic.png (file)')
  })

  it('keeps a moved note\'s old names when its first read is refused for a while', async () => {
    const { fake, test, lines, shows } = await open({ 'n.md': 'x', 'other.md': '[[n]]' }, 'n.md')
    await until(() => shows('Linked from (1)') && !shows('Reading the notes'))
    let refused = false
    test.bend = read => {
      if (read !== 'm.md' || refused) return null
      refused = true
      return 'unavailable'
    }
    const grants = [{ type: 'luoshu.read' as const, paths: ['**'] }, { type: 'luoshu.write' as const, paths: ['**'] }]
    await fake.call('luoshu.move', { from: 'n.md', to: 'm.md' }, { as: 'mover', grants })
    await until(() => test.reads.filter(read => read === 'm.md').length === 2, 4000)
    await until(() => lines().some(line => line.startsWith('Old name')))
  }, 10_000)

  it('asks again for the listing at start when it is refused', async () => {
    const test = switched(links)
    test.cut = 1
    const made = await open(WORK, 'hub.md', test)
    await until(() => made.shows('Linked from (2)', 'Links (1)'), 6000)
  }, 10_000)
})
