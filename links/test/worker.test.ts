import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { definePlugin, type PluginContext } from '@hetu/sdk'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { DRAG_PREFIX } from '@hetu/sdk/frame'
import { type FakeCore, fakeCore, type FakeCoreOptions, FakeDrawer, type FakeFrame } from '@hetu/sdk/testing'
import { MarkdownParser } from '@lezer/markdown'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bundleFrame } from '../../shared/bundle.ts'
import { Current } from '../src/current.ts'
import { Pane } from '../src/frame/pane.ts'
import type { Line } from '../src/protocol.ts'
import { label, linesOf, MAX_ROWS, MAX_TEXT } from '../src/view.ts'
import links from '../src/worker.ts'

const root = path.join(import.meta.dirname, '..')
const manifest = path.join(root, 'hetu-plugin.json')
const cores: FakeCore[] = []
const pumps: ReturnType<typeof setInterval>[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const pump of pumps.splice(0)) clearInterval(pump)
  for (const made of cores.splice(0)) await made.close()
})

function core(options: Omit<FakeCoreOptions, 'manifest' | 'drawer'> = {}): { fake: FakeCore, drawer: FakeDrawer } {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer, ...options })
  cores.push(fake)
  return { fake, drawer }
}

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

// links with a listing that answers ms after it took its names, as one of a big folder does. started and ended count the
// pages asked for and answered, most is the most that were out at once. before runs as each is asked for
function slowListing(ms: number, before: (call: number, fake: FakeCore) => void = () => {}) {
  let fake: FakeCore
  let out = 0
  const slow = {
    started: 0,
    ended: 0,
    most: 0,
    on: (made: FakeCore) => { fake = made },
    plugin: definePlugin({
      start: ctx => {
        const list: typeof ctx.luoshu.list = async (...args) => {
          slow.most = Math.max(slow.most, ++out)
          before(++slow.started, fake)
          try {
            const page = await ctx.luoshu.list(...args)
            await tick(ms)
            return page
          } finally {
            out--
            slow.ended++
          }
        }
        // ctx and its luoshu are frozen, so each is copied
        return links.spec.start(Object.create(ctx, { luoshu: { value: { ...ctx.luoshu, list } } }) as PluginContext)
      },
    }),
  }
  return slow
}

type Mounted = { frame: FakeFrame, pane: Pane, opened: (string | null)[] }

// The view's frame loaded with a pane on it as the frame's script holds one, what the worker posts fed to it as it
// comes. opened holds the note instance each open of the frame's answered, null when nothing opened
async function mount(drawer: FakeDrawer): Promise<Mounted> {
  await until(() => drawer.instances().length > 0)
  const frame = drawer.mountFrame(drawer.instances().at(-1)!.instance)
  const opened: (string | null)[] = []
  const pane = new Pane({ post: data => void frame.post(data), open: path => void opened.push(frame.open(path)), dropTokens: () => {} })
  let fed = 0
  pumps.push(setInterval(() => {
    while (fed < frame.received.length) pane.receive(frame.received[fed++])
  }, 2))
  pane.ready()
  return { frame, pane, opened }
}

const texts = (pane: Pane) => pane.lines.map(line => line.text)
// The header of a list and each line after it up to the next header, the rows of that list
type Section = 'old' | 'backlinks' | 'outgoing'
const TITLES = { old: 'Old name', backlinks: 'Linked from', outgoing: 'Links' }
function section(pane: Pane, id: Section): string[] {
  const at = pane.lines.findIndex(line => line.kind === 'header' && line.text.startsWith(TITLES[id]))
  if (at === -1) return []
  const rows = [pane.lines[at]!]
  for (const line of pane.lines.slice(at + 1)) {
    if (line.kind === 'header') break
    rows.push(line)
  }
  return rows.map(line => line.text)
}
const has = (pane: Pane, id: Section, rows: string[]) => JSON.stringify(section(pane, id)) === JSON.stringify(rows)
const notes = (pane: Pane) => pane.lines.filter((line): line is Extract<Line, { kind: 'note' }> => line.kind === 'note')
function pathOf(pane: Pane, text: string): string {
  const found = notes(pane).find(line => line.text === text)
  if (found === undefined) throw new Error(`no row ${text} in ${JSON.stringify(texts(pane))}`)
  return found.path
}

const VAULT = {
  'notes/hub.md': 'links to [[spoke]] and [[Missing]] and [[deep/leaf|a leaf]]',
  'notes/spoke.md': 'back to [[hub]]',
  'deep/leaf.md': 'up to [[hub#Top]]',
  'other.md': 'nothing here',
}

describe("links' manifest", () => {
  it('asks for a read of the notes, the topics it follows, a view and its marks, and no write', async () => {
    const declared = JSON.parse(await readFile(manifest, 'utf8')) as Record<string, unknown>
    expect(declared).toEqual({
      id: 'links',
      name: 'Links',
      version: '0.1.0',
      api: '^3',
      entries: { worker: 'dist/worker.js', frames: { links: 'dist/links.html' } },
      requires: ['luoshu'],
      views: { links: { title: 'Links', kind: 'view', frame: 'links' } },
      capabilities: [
        { type: 'luoshu.read', paths: ['**'] },
        { type: 'events.subscribe', topics: ['luoshu.changed', 'luoshu.outside'] },
        { type: 'ui.view' },
        { type: 'ui.decoration' },
      ],
    })
  })

  it("passes the checks hetu's loader makes, built as its build script builds it", async () => {
    await bundleFrame(root, 'links')
    expect(await checkManifest(root, { built: true })).toEqual([])
  }, 15_000)

  // The frame's policy takes scripts and styles only from the plugin's own files, so the page holds none of its own, and
  // hetu-theme.css sits at the root of the frame's ticket, one folder above the page
  it("builds a page that loads its script, its stylesheet and hetu's theme from files, with nothing inline", async () => {
    await bundleFrame(root, 'links')
    const page = await readFile(path.join(root, 'dist', 'links.html'), 'utf8')
    for (const link of ['<link rel="stylesheet" href="../hetu-theme.css">', '<link rel="stylesheet" href="links.css">', '<script src="links.js"></script>']) expect(page).toContain(link)
    expect(page).not.toMatch(/style=|<style|<script>|on[a-z]+=/i)
    const script = await readFile(path.join(root, 'dist', 'links.js'), 'utf8')
    // A view's frame runs classic scripts only, and nothing a note holds is ever read as markup
    expect(script).not.toMatch(/^\s*(?:import|export)\s/m)
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|setHTML/)
  }, 15_000)
})

describe('the links view', () => {
  it('asks the human to open a note while none is open', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { pane } = await mount(drawer)
    await until(() => texts(pane).includes('Open a note to see its links'))
    expect(notes(pane)).toEqual([])
  })

  it('lists the notes linking to the open note and its links, a link to no note drawn as text', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'outgoing', ['Links (3)', 'spoke · notes', 'Missing (no note)', 'leaf · deep']))
    expect(section(pane, 'backlinks')).toEqual(['Linked from (2)', 'leaf · deep', 'spoke · notes'])
    expect(pane.lines.find(line => line.text === 'Missing (no note)')?.kind).toBe('missing')
  })

  // T-32b: an image that is there read as a link to nothing
  it('says a linked image is a file and follows it as it goes and comes back', async () => {
    const { fake, drawer } = core({ notes: { 'n.md': '![[pic.png]] ![[gone.png]]', 'media/pic.png': 'x' } })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('n.md', '')
    await until(() => has(pane, 'outgoing', ['Links (2)', 'pic.png (file)', 'gone.png (no note)']))
    expect(notes(pane)).toEqual([])
    await fake.luoshu.remove('media/pic.png', { outside: true })
    await until(() => has(pane, 'outgoing', ['Links (2)', 'pic.png (no note)', 'gone.png (no note)']))
    await fake.luoshu.write('gone.png', 'x', { outside: true })
    await until(() => has(pane, 'outgoing', ['Links (2)', 'pic.png (no note)', 'gone.png (file)']))
  })

  // What was listed is still the best word on the files, a short listing says nothing of the rest
  it('keeps the files it knew when a listing after a change is refused', async () => {
    let refuse = false
    const slow = slowListing(0, (_, fake) => {
      if (refuse) fake.luoshu.refuseNext('unavailable')
      refuse = false
    })
    const { fake, drawer } = core({ notes: { 'n.md': '![[pic.png]] ![[new.png]]', 'pic.png': 'x' } })
    slow.on(fake)
    await fake.start(slow.plugin)
    const { pane } = await mount(drawer)
    drawer.openNote('n.md', '')
    await until(() => has(pane, 'outgoing', ['Links (2)', 'pic.png (file)', 'new.png (no note)']))
    const before = slow.ended
    refuse = true
    await fake.luoshu.write('new.png', 'x', { outside: true })
    await until(() => slow.ended > before)
    expect(section(pane, 'outgoing')).toEqual(['Links (2)', 'pic.png (file)', 'new.png (no note)'])
    await fake.luoshu.write('other.png', 'x', { outside: true })
    await until(() => has(pane, 'outgoing', ['Links (2)', 'pic.png (file)', 'new.png (file)']))
  })

  // Changes go on until three listings began and the first linked file shows, each listing longer than the changes are apart
  it('lists one at a time while files keep changing under a slow listing, and shows what it listed meanwhile', async () => {
    const slow = slowListing(800)
    const { fake, drawer } = core({ notes: { 'n.md': '![[pic.png]]' } })
    await fake.start(slow.plugin)
    const { pane } = await mount(drawer)
    drawer.openNote('n.md', '')
    await until(() => has(pane, 'outgoing', ['Links (1)', 'pic.png (no note)']))
    await fake.luoshu.write('pic.png', 'x', { outside: true })
    let at = 0
    for (const end = Date.now() + 10_000; slow.started < 3 || !has(pane, 'outgoing', ['Links (1)', 'pic.png (file)']);) {
      if (Date.now() > end) break
      await fake.luoshu.write(`more${at++}.png`, 'x', { outside: true })
      await tick(100)
    }
    expect(slow.most).toBe(1)
    expect(section(pane, 'outgoing')).toEqual(['Links (1)', 'pic.png (file)'])
  }, 15_000)

  it('shows the last change of a burst made while a slow listing runs', async () => {
    const slow = slowListing(800)
    const { fake, drawer } = core({ notes: { 'n.md': '![[last.png]]' } })
    await fake.start(slow.plugin)
    const { pane } = await mount(drawer)
    drawer.openNote('n.md', '')
    await until(() => has(pane, 'outgoing', ['Links (1)', 'last.png (no note)']))
    const before = slow.started
    for (let at = 0; at < 20; at++) await fake.luoshu.write(`burst${at}.png`, 'x', { outside: true })
    await until(() => slow.started > before)
    // That listing has its names already, so only a later one holds this file
    await fake.luoshu.write('last.png', 'x', { outside: true })
    await until(() => has(pane, 'outgoing', ['Links (1)', 'last.png (file)']), 8000)
    expect(slow.most).toBe(1)
  }, 15_000)

  it('keeps the listing at start when one asked for while it ran is refused', async () => {
    const slow = slowListing(800, (call, fake) => {
      if (call === 2) fake.luoshu.refuseNext('unavailable')
    })
    const { fake, drawer } = core({ notes: { 'n.md': '![[pic.png]]', 'pic.png': 'x' } })
    slow.on(fake)
    await fake.start(slow.plugin)
    const { pane } = await mount(drawer)
    drawer.openNote('n.md', '')
    await until(() => slow.started === 1)
    await fake.luoshu.write('other.png', 'x', { outside: true })
    await until(() => slow.ended === 2 && !texts(pane).includes('Reading the notes'), 8000)
    await until(() => has(pane, 'outgoing', ['Links (1)', 'pic.png (file)']))
  }, 15_000)

  it('says None for a list with no note in it', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('other.md', VAULT['other.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (0)', 'None']))
    expect(section(pane, 'outgoing')).toEqual(['Links (0)', 'None'])
  })

  it('follows the note last opened, typed in or scrolled', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { pane } = await mount(drawer)
    const hub = drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    drawer.openNote('notes/spoke.md', VAULT['notes/spoke.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (1)', 'hub · notes']))
    drawer.type(hub, { from: 0, insert: 'x' })
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    drawer.viewport(hub, 0, 1)
    await tick(30)
    expect(section(pane, 'backlinks')).toEqual(['Linked from (2)', 'leaf · deep', 'spoke · notes'])
  })

  it('gives each row the path of its note and a link to no note none', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    expect(notes(pane).map(row => [row.list, row.text, row.path])).toEqual([
      ['in', 'leaf · deep', 'deep/leaf.md'],
      ['in', 'spoke · notes', 'notes/spoke.md'],
      ['out', 'spoke · notes', 'notes/spoke.md'],
      ['out', 'leaf · deep', 'deep/leaf.md'],
    ])
    expect(pane.lines.find(line => line.text === 'Missing (no note)')).toEqual({ kind: 'missing', text: 'Missing (no note)' })
  })

  // A press in the frame lets it open one note in front as the human's, any other open is the plugin's
  it("opens a clicked row's note in front as the human's, by a press or Enter, and with no press behind it in the background", async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { frame, pane, opened } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'outgoing', ['Links (3)', 'spoke · notes', 'Missing (no note)', 'leaf · deep']))
    frame.pressed()
    pane.activate(pathOf(pane, 'spoke · notes'))
    expect(drawer.isHuman(opened[0]!)).toBe(true)
    expect(drawer.opened).toEqual([])
    expect(frame.keyed()).toBe(true)
    pane.activate(pathOf(pane, 'leaf · deep'))
    expect(drawer.isHuman(opened[1]!)).toBe(true)
    expect(drawer.opened).toEqual([])
    pane.activate('other.md')
    expect(opened).toHaveLength(2)
    // With no press behind it the open waits for one and then is the plugin's
    pane.activate(pathOf(pane, 'spoke · notes'))
    expect(drawer.opened).toEqual([])
    await until(() => drawer.opened.length === 1)
    expect(drawer.opened).toEqual(['notes/spoke.md'])
    await tick(30)
    expect(drawer.calls).not.toContain('editor.open')
    expect(drawer.calls).not.toContain('view.draw')
  })

  it("carries a row's note dragged out of the frame on a token that opens it as the human's once", async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { frame, pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => notes(pane).length === 4)
    const token = frame.dragToken(pathOf(pane, 'spoke · notes'))
    expect(token).toMatch(/^[0-9a-f]{32}$/)
    const opened = drawer.drop(`${DRAG_PREFIX}${token}`)
    expect(drawer.isHuman(opened!)).toBe(true)
    expect(drawer.drop(`${DRAG_PREFIX}${token}`)).toBeNull()
  })

  it('takes nothing from its frame but ready', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { frame, pane } = await mount(drawer)
    await until(() => texts(pane).includes('Open a note to see its links'))
    const before = frame.received.length
    for (const bad of [null, 'ready', { type: 'open', path: 'other.md' }, { type: 'nope' }]) expect(frame.post(bad)).toBe(true)
    await tick(30)
    expect(frame.received.length).toBe(before)
    expect(drawer.opened).toEqual([])
    frame.post({ type: 'ready' })
    await until(() => frame.received.length === before + 1)
  })

  it('cuts a link to no note far past what one message holds', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': `[[${'x'.repeat(100_000)}]]` } })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('a.md', '')
    await until(() => section(pane, 'outgoing')[0] === 'Links (1)')
    expect(section(pane, 'outgoing')[1]!.length).toBeLessThanOrEqual(4000)
  })

  it('updates on luoshu.changed: a note written, made and removed', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    await fake.luoshu.write('other.md', 'now [[hub]]')
    await until(() => has(pane, 'backlinks', ['Linked from (3)', 'leaf · deep', 'spoke · notes', 'other']))
    await fake.luoshu.write('Missing.md', 'made')
    await until(() => has(pane, 'outgoing', ['Links (3)', 'spoke · notes', 'Missing', 'leaf · deep']))
    await fake.luoshu.remove('notes/spoke.md')
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'other']))
    expect(section(pane, 'outgoing')).toEqual(['Links (3)', 'spoke (no note)', 'Missing', 'leaf · deep'])
  })

  it('updates on luoshu.outside: a note changed and removed outside hetu', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    await fake.luoshu.write('other.md', 'pulled [[hub]]', { outside: true })
    await until(() => has(pane, 'backlinks', ['Linked from (3)', 'leaf · deep', 'spoke · notes', 'other']))
    await fake.luoshu.remove('deep/leaf.md', { outside: true })
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'spoke · notes', 'other']))
  })

  // One credit, so every event after the first of a burst is dropped and events.dropped follows. The first change here
  // is to a note nothing looks at
  async function burst(fake: FakeCore, changes: () => Promise<unknown>[]): Promise<void> {
    fake.limits.eventCredits = 1
    await Promise.all([fake.luoshu.write('first.md', 'x', { outside: true }), ...changes()])
  }

  // links open on a hub two notes link to, the start over
  async function onHub(plugin = links, made = core({ notes: VAULT })) {
    const { fake, drawer } = made
    await fake.start(plugin)
    const { pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']) && !texts(pane).includes('Reading the notes'))
    return { fake, pane }
  }

  it('reads a note made while events were dropped, and lets one removed then go', async () => {
    const { fake, pane } = await onHub()
    await burst(fake, () => [fake.luoshu.write('made.md', '[[hub]]', { outside: true }), fake.luoshu.remove('deep/leaf.md', { outside: true })])
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'made', 'spoke · notes']))
  })

  it('reads a note made after a listing under way at the drop had its names', async () => {
    const slow = slowListing(800)
    const { fake, pane } = await onHub(slow.plugin)
    const before = slow.started
    await fake.luoshu.write('pic.png', 'x', { outside: true })
    await until(() => slow.started > before)
    await burst(fake, () => [fake.luoshu.write('made.md', '[[hub]]', { outside: true })])
    await until(() => has(pane, 'backlinks', ['Linked from (3)', 'leaf · deep', 'made', 'spoke · notes']), 8000)
    expect(slow.most).toBe(1)
  }, 15_000)

  it('reads the notes it holds again when the listing after a drop is refused, and the new one after a later listing', async () => {
    let refuse = false
    const slow = slowListing(0, (_, fake) => {
      if (refuse) fake.luoshu.refuseNext('unavailable')
      refuse = false
    })
    const made = core({ notes: VAULT })
    slow.on(made.fake)
    const { fake, pane } = await onHub(slow.plugin, made)
    const before = slow.ended
    refuse = true
    await burst(fake, () => [fake.luoshu.write('other.md', '[[hub]]', { outside: true }), fake.luoshu.write('made.md', '[[hub]]', { outside: true })])
    await until(() => slow.ended > before && has(pane, 'backlinks', ['Linked from (3)', 'leaf · deep', 'spoke · notes', 'other']))
    await fake.luoshu.write('pic.png', 'x', { outside: true })
    await until(() => has(pane, 'backlinks', ['Linked from (4)', 'leaf · deep', 'made', 'spoke · notes', 'other']), 8000)
  }, 15_000)

  it('reads no note for a change to a file that is none', async () => {
    const read: string[] = []
    const counted = definePlugin({
      start: ctx => {
        const seen: typeof ctx.luoshu.read = (...args) => {
          read.push(args[0].path)
          return ctx.luoshu.read(...args)
        }
        return links.spec.start(Object.create(ctx, { luoshu: { value: { ...ctx.luoshu, read: seen } } }) as PluginContext)
      },
    })
    const { fake, pane } = await onHub(counted)
    const before = read.length
    await fake.luoshu.write('notes/pic.png', 'x', { outside: true })
    await tick(200)
    expect(read.slice(before)).toEqual([])
    expect(section(pane, 'backlinks')).toEqual(['Linked from (2)', 'leaf · deep', 'spoke · notes'])
  })

  it('counts Markdown links beside wikilinks', async () => {
    const { fake, drawer } = core({ notes: { ...VAULT, 'deep/md.md': 'see [the hub](../notes/hub.md#Top) and [spoke]\n\n[spoke]: <../notes/spoke.md>' } })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (3)', 'leaf · deep', 'md · deep', 'spoke · notes']))
    drawer.openNote('deep/md.md', '')
    await until(() => has(pane, 'outgoing', ['Links (2)', 'hub · notes', 'spoke · notes']))
  })

  // A move as hetu makes one for a plugin that writes notes
  async function move(fake: FakeCore, from: string, to: string): Promise<void> {
    const grants = [{ type: 'luoshu.read' as const, paths: ['**'] }, { type: 'luoshu.write' as const, paths: ['**'] }]
    expect(await fake.call('luoshu.move', { from, to }, { as: 'mover', grants })).toMatchObject({ ok: true })
  }
  // The words under the old names' header, and that list with them left out
  const words = (pane: Pane) => pane.lines[pane.lines.findIndex(line => line.text.startsWith(TITLES.old)) + 1]!
  const oldIs = (pane: Pane, rows: string[]) => JSON.stringify(section(pane, 'old').filter(text => text !== words(pane).text)) === JSON.stringify(rows)

  it('follows the open note to its new path and lists the notes that still name the old one, no note rewritten', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    await move(fake, 'notes/hub.md', 'notes/centre.md')
    await until(() => oldIs(pane, ['Old name still used (2)', 'leaf · deep', 'spoke · notes']))
    // Which name, that nothing was changed and both ways to fix a link
    expect(words(pane).kind).toBe('words')
    for (const said of ['notes/hub', 'nothing in them was changed', 'fix its link', 'agent to fix it']) expect(words(pane).text).toContain(said)
    expect(section(pane, 'backlinks')).toEqual(['Linked from (0)', 'None'])
    expect(section(pane, 'outgoing')).toEqual(['Links (3)', 'spoke · notes', 'Missing (no note)', 'leaf · deep'])
    expect(notes(pane).filter(row => row.list === 'old').map(row => row.path)).toEqual(['deep/leaf.md', 'notes/spoke.md'])
    expect(fake.luoshu.read('notes/spoke.md')).toBe(VAULT['notes/spoke.md'])
    expect(fake.luoshu.read('deep/leaf.md')).toBe(VAULT['deep/leaf.md'])
    await fake.luoshu.write('deep/leaf.md', 'up to [[centre]]')
    await until(() => oldIs(pane, ['Old name still used (1)', 'spoke · notes']))
    expect(section(pane, 'backlinks')).toEqual(['Linked from (1)', 'leaf · deep'])
    await fake.luoshu.write('notes/spoke.md', 'back to [hub](centre.md)')
    await until(() => has(pane, 'old', []) && has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
  })

  it('lists nothing for a move by another program, which names no old path', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    await fake.luoshu.remove('notes/hub.md', { outside: true })
    await fake.luoshu.write('notes/centre.md', VAULT['notes/hub.md'], { outside: true })
    drawer.openNote('notes/centre.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (0)', 'None']) && has(pane, 'outgoing', ['Links (3)', 'spoke · notes', 'Missing (no note)', 'leaf · deep']))
    expect(section(pane, 'old')).toEqual([])
  })

  // The fake luoshu knows a note by one spelling alone, so its read of the old one is played here as a disk that knows
  // no case answers it
  it('drops the old spelling of a note whose case alone changed, on a disk that knows no case', async () => {
    const { fake, drawer } = core({ notes: { 'Note.md': 'to [[t]]', 't.md': '', 'n.md': '[[note]]' } })
    type Read = (call: { action: string }, prepared: { scope: { paths?: string[] } }) => Promise<unknown>
    const { memory } = fake as unknown as { memory: { perform: Read } }
    const perform = memory.perform.bind(memory)
    memory.perform = (call, prepared) => {
      const gone = call.action === 'luoshu.read' && prepared.scope.paths?.[0] === 'Note.md' && fake.luoshu.read('Note.md') === undefined
      return perform(call, gone ? { scope: { paths: ['note.md'] } } : prepared)
    }
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('t.md', '')
    await until(() => has(pane, 'backlinks', ['Linked from (1)', 'Note']))
    await move(fake, 'Note.md', 'note.md')
    await until(() => has(pane, 'backlinks', ['Linked from (1)', 'note']))
    await tick(50)
    expect(section(pane, 'backlinks')).toEqual(['Linked from (1)', 'note'])
  })

  it('reads every other note at start when the parse of one throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const real = MarkdownParser.prototype.createParse
    vi.spyOn(MarkdownParser.prototype, 'createParse').mockImplementation(function (this: MarkdownParser, input, ...rest) {
      if (input.read(0, 4) === 'deep') throw new RangeError('Maximum call stack size exceeded')
      return real.call(this, input, ...rest)
    })
    const { fake, drawer } = core({ notes: { ...VAULT, 'a-first.md': 'deep [hub](notes/hub.md)' } })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(pane, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']) && !texts(pane).includes('Reading the notes'))
  })

  it('lists a move made while the notes are still read at start', async () => {
    const { fake, drawer } = core({ notes: VAULT, latencyMs: 60 })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => texts(pane).includes('Reading the notes'))
    await move(fake, 'notes/hub.md', 'notes/centre.md')
    await until(() => oldIs(pane, ['Old name still used (2)', 'leaf · deep', 'spoke · notes']))
  })

  it('reads every page of the listing at start', async () => {
    const notes: Record<string, string> = { 'hub.md': '' }
    for (let at = 0; at < 300; at++) notes[`n/${String(at).padStart(3, '0')}.md`] = '[[hub]]'
    const { fake, drawer } = core({ notes })
    await fake.start(links)
    const { pane } = await mount(drawer)
    drawer.openNote('hub.md', '')
    await until(() => section(pane, 'backlinks')[0] === 'Linked from (first 200 of 300)', 5000)
    expect(section(pane, 'backlinks')).toHaveLength(MAX_ROWS + 1)
    expect(section(pane, 'backlinks')[0]).toBe('Linked from (first 200 of 300)')
  })

  it('lists more rows than one message holds, each whole', async () => {
    const folder = 'f'.repeat(200)
    const many: Record<string, string> = { 'hub.md': '' }
    for (let at = 0; at < 200; at++) many[`${folder}/${'n'.repeat(90)}${at}.md`] = '[[hub]]'
    const { fake, drawer } = core({ notes: many })
    await fake.start(links)
    const { frame, pane } = await mount(drawer)
    drawer.openNote('hub.md', '')
    await until(() => section(pane, 'backlinks')[0] === 'Linked from (200)', 5000)
    expect(notes(pane).map(row => row.path).sort()).toEqual(Object.keys(many).filter(each => each !== 'hub.md').sort())
    expect(frame.received.some(data => (data as { last: boolean }).last === false)).toBe(true)
  })

  it("says what a note's old names were, one or more, within what one line draws", () => {
    const said = (names: string[]) => linesOf({ note: 'n.md', old: { names, notes: ['z.md'] }, backlinks: [], outgoing: [], status: null })[1]!.text
    expect(said(['a.md', 'x/b.md'])).toMatch(/^This note was a, then x\/b\. The notes below/)
    expect(said(Array.from({ length: 200 }, (_, at) => `${'x'.repeat(400)}${at}.md`)).length).toBeLessThanOrEqual(MAX_TEXT)
  })

  it('draws a path with a control character as U+FFFD', () => {
    expect(label('a‮b/c\u0007.md')).toBe('c� · a�b')
  })
})

describe('the current note', () => {
  type Open = { instance: string, path: string, version: number }
  async function current(open: Open[]): Promise<Current> {
    const made = new Current({ instances: async () => open, on: () => {}, viewports: async () => {} } as never, () => {})
    await made.refresh()
    return made
  }

  it('is named by its new path once moved, and no other note is', async () => {
    const made = await current([{ instance: 'n1', path: 'other.md', version: 0 }, { instance: 'n2', path: 'a.md', version: 0 }])
    made.moved('b.md', 'c.md')
    expect(made.get()).toEqual({ instance: 'n2', path: 'a.md' })
    made.moved('a.md', 'b.md')
    expect(made.get()).toEqual({ instance: 'n2', path: 'b.md' })
  })

  it("keeps its path when another open note is at the new one, as hetu's editor keeps it", async () => {
    const made = await current([{ instance: 'n1', path: 'b.md', version: 0 }, { instance: 'n2', path: 'a.md', version: 0 }])
    made.moved('a.md', 'b.md')
    expect(made.get()).toEqual({ instance: 'n2', path: 'a.md' })
  })
})
