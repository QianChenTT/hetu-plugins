import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { buildPlugin } from '@hetu/sdk/esbuild'
import type { UiNode } from '@hetu/sdk'
import { type FakeCore, fakeCore, type FakeCoreOptions, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { label, MAX_ROWS } from '../src/view.ts'
import links from '../src/worker.ts'

const root = path.join(import.meta.dirname, '..')
const manifest = path.join(root, 'hetu-plugin.json')
const cores: FakeCore[] = []

afterEach(async () => {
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

function nodes(tree: UiNode | null): UiNode[] {
  if (tree === null) return []
  const kids = [...((tree as { children?: UiNode[] }).children ?? []), ...((tree as { rows?: UiNode[] }).rows ?? [])]
  return [tree, ...kids.flatMap(nodes)]
}

const instance = (drawer: FakeDrawer) => drawer.instances()[0]!.instance
const view = (drawer: FakeDrawer) => (drawer.instances().length === 0 ? null : drawer.tree(instance(drawer)))
const texts = (drawer: FakeDrawer) => nodes(view(drawer)).flatMap(node => ('text' in node ? [node.text] : []))
// The header with id and the text of each node after it up to the next header, the rows of that list
function section(drawer: FakeDrawer, id: 'backlinks' | 'outgoing'): string[] {
  const all = nodes(view(drawer))
  const at = all.findIndex(node => node.id === id)
  if (at === -1) return []
  const rows: string[] = [(all[at] as { text: string }).text]
  for (const node of all.slice(at + 1)) {
    if (node.id === 'backlinks' || node.id === 'outgoing') break
    if ('text' in node) rows.push(node.text)
  }
  return rows
}
const has = (drawer: FakeDrawer, id: 'backlinks' | 'outgoing', rows: string[]) => JSON.stringify(section(drawer, id)) === JSON.stringify(rows)
function rowId(drawer: FakeDrawer, text: string): string {
  const found = nodes(view(drawer)).find(node => node.kind === 'button' && node.text === text)
  if (found === undefined) throw new Error(`no row ${text} in ${JSON.stringify(texts(drawer))}`)
  return found.id
}
// What the row showing text carries for a drag or a click on it, the payload hetu opens as the human's
const payload = (drawer: FakeDrawer, text: string) => nodes(view(drawer)).find(node => node.id === rowId(drawer, text))?.drag
const click = (drawer: FakeDrawer, node: string) => drawer.emit({ topic: 'view.event', instance: instance(drawer), node, type: 'click' })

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
      entries: { worker: 'dist/worker.js' },
      requires: ['luoshu'],
      views: { links: { title: 'Links', kind: 'view' } },
      capabilities: [
        { type: 'luoshu.read', paths: ['**'] },
        { type: 'events.subscribe', topics: ['luoshu.changed', 'luoshu.outside'] },
        { type: 'ui.view' },
      ],
    })
  })

  it("passes the checks hetu's loader makes, built as its build script builds it", async () => {
    await buildPlugin(root, { entries: { 'dist/worker.js': 'src/worker.ts' }, workers: ['dist/worker.js'] })
    expect(await checkManifest(root, { built: true })).toEqual([])
  }, 15_000)
})

describe('the links view', () => {
  it('asks the human to open a note while none is open', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    await until(() => texts(drawer).includes('Open a note to see its links'))
    expect(nodes(view(drawer)).some(node => node.kind === 'button')).toBe(false)
  })

  it('lists the notes linking to the open note and its links, a link to no note drawn as text', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(drawer, 'outgoing', ['Links (3)', 'spoke · notes', 'Missing (no note)', 'leaf · deep']))
    expect(section(drawer, 'backlinks')).toEqual(['Linked from (2)', 'leaf · deep', 'spoke · notes'])
    const missing = nodes(view(drawer)).find(node => 'text' in node && node.text === 'Missing (no note)')
    expect(missing?.kind).toBe('text')
  })

  it('says None for a list with no note in it', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    drawer.openNote('other.md', VAULT['other.md'])
    await until(() => has(drawer, 'backlinks', ['Linked from (0)', 'None']))
    expect(section(drawer, 'outgoing')).toEqual(['Links (0)', 'None'])
  })

  it('follows the note last opened, typed in or scrolled', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    const hub = drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(drawer, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    drawer.openNote('notes/spoke.md', VAULT['notes/spoke.md'])
    await until(() => has(drawer, 'backlinks', ['Linked from (1)', 'hub · notes']))
    drawer.type(hub, { from: 0, insert: 'x' })
    await until(() => has(drawer, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    drawer.viewport(hub, 0, 1)
    await tick(30)
    expect(section(drawer, 'backlinks')).toEqual(['Linked from (2)', 'leaf · deep', 'spoke · notes'])
  })

  // hetu opens a note from a node carrying its path as the human's, on a click, on Enter or Space and on a drag into the
  // editor. A plugin's own editor.open stays in the background and never counts as the human's
  it('gives each row the path of its note as a note payload and a link to no note none', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(drawer, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    const rows = nodes(view(drawer)).filter(node => node.kind === 'button')
    expect(rows.map(node => [node.text, node.drag])).toEqual([
      ['leaf · deep', { type: 'note', value: 'deep/leaf.md' }],
      ['spoke · notes', { type: 'note', value: 'notes/spoke.md' }],
      ['spoke · notes', { type: 'note', value: 'notes/spoke.md' }],
      ['leaf · deep', { type: 'note', value: 'deep/leaf.md' }],
    ])
    const missing = nodes(view(drawer)).find(node => 'text' in node && node.text === 'Missing (no note)')
    expect(missing?.drag).toBeUndefined()
    expect(payload(drawer, 'spoke · notes')).toEqual({ type: 'note', value: 'notes/spoke.md' })
  })

  it('opens nothing itself on a click on a row or on any other node', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(drawer, 'outgoing', ['Links (3)', 'spoke · notes', 'Missing (no note)', 'leaf · deep']))
    click(drawer, rowId(drawer, 'spoke · notes'))
    click(drawer, 'backlinks')
    click(drawer, 'r999')
    await tick(30)
    expect(drawer.calls).not.toContain('editor.open')
    expect(drawer.opened).toEqual([])
  })

  it('updates on luoshu.changed: a note written, made and removed', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(drawer, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    await fake.luoshu.write('other.md', 'now [[hub]]')
    await until(() => has(drawer, 'backlinks', ['Linked from (3)', 'leaf · deep', 'spoke · notes', 'other']))
    await fake.luoshu.write('Missing.md', 'made')
    await until(() => has(drawer, 'outgoing', ['Links (3)', 'spoke · notes', 'Missing', 'leaf · deep']))
    await fake.luoshu.remove('notes/spoke.md')
    await until(() => has(drawer, 'backlinks', ['Linked from (2)', 'leaf · deep', 'other']))
    expect(section(drawer, 'outgoing')).toEqual(['Links (3)', 'spoke (no note)', 'Missing', 'leaf · deep'])
  })

  it('updates on luoshu.outside: a note changed and removed outside hetu', async () => {
    const { fake, drawer } = core({ notes: VAULT })
    await fake.start(links)
    drawer.openNote('notes/hub.md', VAULT['notes/hub.md'])
    await until(() => has(drawer, 'backlinks', ['Linked from (2)', 'leaf · deep', 'spoke · notes']))
    await fake.luoshu.write('other.md', 'pulled [[hub]]', { outside: true })
    await until(() => has(drawer, 'backlinks', ['Linked from (3)', 'leaf · deep', 'spoke · notes', 'other']))
    await fake.luoshu.remove('deep/leaf.md', { outside: true })
    await until(() => has(drawer, 'backlinks', ['Linked from (2)', 'spoke · notes', 'other']))
  })

  it('reads every page of the listing at start', async () => {
    const notes: Record<string, string> = { 'hub.md': '' }
    for (let at = 0; at < 300; at++) notes[`n/${String(at).padStart(3, '0')}.md`] = '[[hub]]'
    const { fake, drawer } = core({ notes })
    await fake.start(links)
    drawer.openNote('hub.md', '')
    await until(() => section(drawer, 'backlinks')[0] === 'Linked from (first 200 of 300)', 5000)
    expect(section(drawer, 'backlinks')).toHaveLength(MAX_ROWS + 1)
    expect(section(drawer, 'backlinks')[0]).toBe('Linked from (first 200 of 300)')
  })

  it('draws a path with a control character as U+FFFD', () => {
    expect(label('a‮b/c\u0007.md')).toBe('c� · a�b')
  })
})
