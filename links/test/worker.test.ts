import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { DRAG_PREFIX } from '@hetu/sdk/frame'
import { type FakeCore, fakeCore, type FakeCoreOptions, FakeDrawer, type FakeFrame } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { bundleFrame } from '../../shared/bundle.ts'
import { Pane } from '../src/frame/pane.ts'
import type { Line } from '../src/protocol.ts'
import { label, MAX_ROWS } from '../src/view.ts'
import links from '../src/worker.ts'

const root = path.join(import.meta.dirname, '..')
const manifest = path.join(root, 'hetu-plugin.json')
const cores: FakeCore[] = []
const pumps: ReturnType<typeof setInterval>[] = []

afterEach(async () => {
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

type Mounted = { frame: FakeFrame, pane: Pane, opened: (string | null)[] }

// The view's frame loaded with a pane on it as the frame's script holds one, what the worker posts fed to it as it
// comes. opened holds the note instance each open of the frame's answered, null when nothing opened
async function mount(drawer: FakeDrawer): Promise<Mounted> {
  await until(() => drawer.instances().length > 0)
  const frame = drawer.mountFrame(drawer.instances().at(-1)!.instance)
  const opened: (string | null)[] = []
  const pane = new Pane({ post: data => void frame.post(data), open: path => void opened.push(frame.open(path)) })
  let fed = 0
  pumps.push(setInterval(() => {
    while (fed < frame.received.length) pane.receive(frame.received[fed++])
  }, 2))
  pane.ready()
  return { frame, pane, opened }
}

const texts = (pane: Pane) => pane.lines.map(line => line.text)
// The header of a list and each line after it up to the next header, the rows of that list
function section(pane: Pane, id: 'backlinks' | 'outgoing'): string[] {
  const at = pane.lines.findIndex(line => line.kind === 'header' && line.text.startsWith(id === 'backlinks' ? 'Linked from' : 'Links'))
  if (at === -1) return []
  const rows = [pane.lines[at]!]
  for (const line of pane.lines.slice(at + 1)) {
    if (line.kind === 'header') break
    rows.push(line)
  }
  return rows.map(line => line.text)
}
const has = (pane: Pane, id: 'backlinks' | 'outgoing', rows: string[]) => JSON.stringify(section(pane, id)) === JSON.stringify(rows)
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
  it('asks for a read of the notes, the one topic it follows and a view, and no write', async () => {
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

  it('draws a path with a control character as U+FFFD', () => {
    expect(label('a‮b/c\u0007.md')).toBe('c� · a�b')
  })
})
