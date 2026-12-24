import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { buildPlugin } from '@hetu/sdk/esbuild'
import type { UiNode } from '@hetu/sdk'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { IMAGE_EXTENSIONS } from '../src/images.ts'
import images from '../src/worker.ts'

const root = path.join(import.meta.dirname, '..')
const manifest = path.join(root, 'hetu-plugin.json')
const cores: FakeCore[] = []

afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

function core(notes: Record<string, string> = VAULT): { fake: FakeCore, drawer: FakeDrawer } {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer, notes })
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
// The image nodes drawn, as path and alt
const drawn = (drawer: FakeDrawer) => nodes(view(drawer)).flatMap(node => (node.kind === 'image' ? [`${node.path} ${node.alt ?? ''}`.trim()] : []))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const VAULT = {
  'notes/trip.md': 'Day one ![[beach.png]] and ![a dog](pics/dog.jpg)\n![[gone.png]] ![](https://example.com/x.png) ![[other note]]',
  'notes/pics/dog.jpg': 'jpeg bytes',
  'media/beach.png': 'png bytes',
  'plain.md': 'no images',
}

describe("images' manifest", () => {
  it('asks to read the open note, read image files only, hear of changed files and a view', async () => {
    const declared = JSON.parse(await readFile(manifest, 'utf8')) as Record<string, unknown>
    const types = [...IMAGE_EXTENSIONS, ...IMAGE_EXTENSIONS.map(ext => ext.toUpperCase())]
    expect(declared).toEqual({
      id: 'images',
      name: 'Images',
      version: '0.1.0',
      api: '^3',
      entries: { worker: 'dist/worker.js' },
      requires: ['luoshu'],
      views: { images: { title: 'Images', kind: 'view' } },
      capabilities: [
        { type: 'ui.read', paths: ['**'] },
        { type: 'luoshu.read', paths: types.map(ext => `**/*.${ext}`) },
        { type: 'events.subscribe', topics: ['luoshu.changed', 'luoshu.outside'] },
        { type: 'ui.view' },
      ],
    })
  })

  it("passes the checks hetu's loader makes, built as its build script builds it", async () => {
    await buildPlugin(root, { entries: { 'dist/worker.js': 'src/worker.ts' }, workers: ['dist/worker.js'], sources: ['../shared'] })
    expect(await checkManifest(root, { built: true })).toEqual([])
  }, 15_000)

  it('starts as the default export', async () => {
    const { fake, drawer } = core()
    expect(await fake.start(images)).toEqual({ state: 'ready' })
    await until(() => texts(drawer).includes('Open a note to see its images'))
  })
})

describe('the images view', () => {
  it("draws the open note's images in the order written, one not found and a web image as text", async () => {
    const { fake, drawer } = core()
    await fake.start(images)
    drawer.openNote('notes/trip.md', VAULT['notes/trip.md'])
    await until(() => drawn(drawer).length === 2)
    expect(drawn(drawer)).toEqual(['media/beach.png beach.png · media', 'notes/pics/dog.jpg a dog'])
    expect(texts(drawer)).toContain('Images (4)')
    expect(texts(drawer)).toContain('gone.png (no image)')
    expect(texts(drawer)).toContain('https://example.com/x.png (not in the notes folder)')
  })

  // The card is a column, which stretches a child as wide as itself unless the child says otherwise
  it('draws a small image no larger than it is, kept from the stretch of the column it stands in', async () => {
    const { fake, drawer } = core()
    await fake.start(images)
    drawer.openNote('notes/trip.md', VAULT['notes/trip.md'])
    await until(() => drawn(drawer).length === 2)
    for (const node of nodes(view(drawer)).filter(node => node.kind === 'image')) {
      expect(node.style).toMatchObject({ width: 'auto', height: 'auto', 'max-width': '100%', 'align-self': 'flex-start' })
    }
  })

  it('says None for a note with no images', async () => {
    const { fake, drawer } = core()
    await fake.start(images)
    drawer.openNote('plain.md', VAULT['plain.md'])
    await until(() => texts(drawer).includes('None'))
    expect(texts(drawer)).toContain('Images (0)')
  })

  it('follows what the human types, before the note is saved', async () => {
    const { fake, drawer } = core()
    await fake.start(images)
    const note = drawer.openNote('plain.md', VAULT['plain.md'])
    await until(() => texts(drawer).includes('Images (0)'))
    drawer.type(note, { from: 0, insert: '![[beach.png]] ' })
    await until(() => same(drawn(drawer), ['media/beach.png beach.png · media']))
  })

  it('follows the note last opened', async () => {
    const { fake, drawer } = core()
    await fake.start(images)
    drawer.openNote('notes/trip.md', VAULT['notes/trip.md'])
    await until(() => drawn(drawer).length === 2)
    drawer.openNote('plain.md', VAULT['plain.md'])
    await until(() => texts(drawer).includes('Images (0)'))
    expect(drawn(drawer)).toEqual([])
  })

  it('keeps an image node under the same id across keystrokes, so the drawer keeps what it loaded', async () => {
    const { fake, drawer } = core()
    await fake.start(images)
    const note = drawer.openNote('notes/trip.md', VAULT['notes/trip.md'])
    await until(() => drawn(drawer).length === 2)
    const idOf = () => nodes(view(drawer)).find(node => node.kind === 'image' && node.path === 'media/beach.png')?.id
    const before = idOf()
    drawer.type(note, { from: 0, insert: 'More ' })
    await tick(50)
    expect(idOf()).toBe(before)
  })

  it('shows an image added to the notes folder after the start', async () => {
    const { fake, drawer } = core()
    await fake.start(images)
    drawer.openNote('notes/trip.md', VAULT['notes/trip.md'])
    await until(() => texts(drawer).includes('gone.png (no image)'))
    const wrote = await fake.call('luoshu.write', { path: 'gone.png', text: 'png bytes' }, { grants: [{ type: 'luoshu.write', paths: ['**'] }] })
    expect(wrote.ok).toBe(true)
    await until(() => drawn(drawer).length === 3)
    expect(drawn(drawer)[2]).toBe('gone.png gone.png')
  })

  it('lists no file outside its grant, so an image of mixed case resolves to nothing', async () => {
    const { fake, drawer } = core({ ...VAULT, 'shot.Png': 'png bytes' })
    await fake.start(images)
    drawer.openNote('plain.md', '![[shot.Png]] ![[beach.png]]')
    await until(() => drawn(drawer).length === 1)
    expect(texts(drawer)).toContain('shot.Png (no image)')
  })

  it('draws an image two embeds resolve to once and counts it once', async () => {
    const { fake, drawer } = core()
    await fake.start(images)
    drawer.openNote('plain.md', '![[beach.png]] ![[media/beach.png]] ![](media/beach.png)')
    await until(() => drawn(drawer).length === 1)
    expect(texts(drawer)).toContain('Images (1)')
  })

  it('gives an image a new node id when its file changes, so the drawer loads it again', async () => {
    const { fake, drawer } = core()
    await fake.start(images)
    drawer.openNote('notes/trip.md', VAULT['notes/trip.md'])
    await until(() => drawn(drawer).length === 2)
    const idOf = () => nodes(view(drawer)).find(node => node.kind === 'image' && node.path === 'media/beach.png')?.id
    const before = idOf()
    await fake.luoshu.write('media/beach.png', 'new png bytes')
    await until(() => idOf() !== before)
    expect(idOf()).toBeDefined()
  })

  it('says why the images could not be listed', async () => {
    const { fake, drawer } = core()
    fake.luoshu.refuseNext('failed')
    await fake.start(images)
    drawer.openNote('notes/trip.md', VAULT['notes/trip.md'])
    await until(() => texts(drawer).includes('Can’t list the images: failed'))
    expect(drawn(drawer)).toEqual([])
  })
})
