import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { buildPlugin } from '@hetu/sdk/esbuild'
import { definePlugin, type UiNode } from '@hetu/sdk'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_TEXT } from '../src/view.ts'
import footnotesPlugin, { type Footnotes, INSERT_KEY, startFootnotes } from '../src/worker.ts'

const root = path.join(import.meta.dirname, '..')
const manifest = path.join(root, 'hetu-plugin.json')
const cores: FakeCore[] = []

afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

// The plugin on the fake core with its drawer, and the view the plugin made, for the seam
async function started(): Promise<{ fake: FakeCore, drawer: FakeDrawer, view: () => Footnotes }> {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer })
  cores.push(fake)
  let made: Footnotes | null = null
  expect(await fake.start(definePlugin({ start: async ctx => void (made = await startFootnotes(ctx)) }))).toEqual({ state: 'ready' })
  return { fake, drawer, view: () => made! }
}

function nodes(tree: UiNode | null): UiNode[] {
  if (tree === null) return []
  return [tree, ...((tree as { children?: UiNode[] }).children ?? []).flatMap(nodes)]
}

const instance = (drawer: FakeDrawer) => drawer.instances()[0]!.instance
const tree = (drawer: FakeDrawer) => (drawer.instances().length === 0 ? null : drawer.tree(instance(drawer)))
// Each row as its label and the text in its input
function rows(drawer: FakeDrawer): string[] {
  return nodes(tree(drawer)).filter(node => node.id.startsWith('row-')).map(row => {
    const [label, input] = (row as { children: UiNode[] }).children as unknown as [{ text: string }, { value: string }]
    return `${label.text} = ${input.value}`
  })
}
const texts = (drawer: FakeDrawer) => nodes(tree(drawer)).flatMap(node => ('text' in node ? [node.text] : []))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
// The input node of the row whose label is label
function input(drawer: FakeDrawer, label: string): UiNode {
  const row = nodes(tree(drawer)).find(node => node.id.startsWith('row-') && (node as { children: { text?: string }[] }).children[0]!.text === label)
  if (row === undefined) throw new Error(`no row ${label} in ${JSON.stringify(rows(drawer))}`)
  return (row as { children: UiNode[] }).children[1]!
}
function rowOf(drawer: FakeDrawer, label: string): UiNode {
  return nodes(tree(drawer)).find(node => node.id === input(drawer, label).id.replace(/^def-/, 'row-'))!
}
const send = (drawer: FakeDrawer, node: string, type: 'input' | 'change' | 'submit', value?: string) =>
  drawer.emit({ topic: 'view.event', instance: instance(drawer), node, type, ...(value === undefined ? {} : { value }) })

const NOTE = 'First[^1] and second[^2].\n\n[^1]: One\n[^2]: Two'

describe("footnotes' manifest", () => {
  it('asks to read and edit the notes the human opens, a key and a view, and nothing of the luoshu', async () => {
    const declared = JSON.parse(await readFile(manifest, 'utf8')) as Record<string, unknown>
    expect(declared).toEqual({
      id: 'footnotes',
      name: 'Footnotes',
      version: '0.1.0',
      api: '^3',
      entries: { worker: 'dist/worker.js' },
      views: { footnotes: { title: 'Footnotes', kind: 'view' } },
      capabilities: [
        { type: 'ui.read', paths: ['**'] },
        { type: 'ui.edit', paths: ['**'] },
        { type: 'ui.decoration' },
        { type: 'ui.command' },
        { type: 'ui.view' },
      ],
    })
  })

  it("passes the checks hetu's loader makes, built as its build script builds it", async () => {
    await buildPlugin(root, { entries: { 'dist/worker.js': 'src/worker.ts' }, workers: ['dist/worker.js'] })
    expect(await checkManifest(root, { built: true })).toEqual([])
  }, 15_000)

  it('starts as the default export', async () => {
    const drawer = new FakeDrawer()
    const fake = fakeCore({ manifest, drawer })
    cores.push(fake)
    expect(await fake.start(footnotesPlugin)).toEqual({ state: 'ready' })
    await until(() => texts(drawer).includes('Open a note to see its footnotes'))
  })
})

describe('the footnotes view', () => {
  it("lists the open note's footnotes with their definitions", async () => {
    const { drawer } = await started()
    drawer.openNote('a.md', NOTE)
    await until(() => same(rows(drawer), ['[^1] = One', '[^2] = Two']))
  })

  it('says so for a note with none and follows the note last opened or typed in', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(drawer).length === 2)
    drawer.openNote('b.md', 'plain')
    await until(() => texts(drawer).includes('No footnotes in this note'))
    drawer.type(a, { from: 0, insert: 'x' })
    await until(() => rows(drawer).length === 2)
  })

  it('keeps the list in step with what the human types', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(drawer).length === 2)
    drawer.type(a, { from: NOTE.length, insert: ' more' })
    await until(() => same(rows(drawer), ['[^1] = One', '[^2] = Two more']))
    drawer.type(a, { from: 5, insert: '[^3]' })
    await until(() => same(rows(drawer), ['[^3] = ', '[^1] = One', '[^2] = Two more']))
    drawer.type(a, { from: 0, to: 9 + 4 })
    await until(() => same(rows(drawer), ['[^2] = Two more', '[^1] not in the text = One']))
  })

  it('reads the note again when a change was lost on the way', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(drawer).length === 2)
    drawer.type(a, { from: NOTE.length, insert: ' lost' }, false)
    drawer.type(a, { from: NOTE.length + 5, insert: '!' })
    await until(() => same(rows(drawer), ['[^1] = One', '[^2] = Two lost!']))
  })

  it("changes a definition from the view through the editor, the note's file left to the human's save", async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(drawer).length === 2)
    const id = input(drawer, '[^2]').id
    send(drawer, id, 'input', 'Dos')
    send(drawer, id, 'change', 'Dos')
    await until(() => drawer.text(a) === 'First[^1] and second[^2].\n\n[^1]: One\n[^2]: Dos')
    await until(() => same(rows(drawer), ['[^1] = One', '[^2] = Dos']))
    expect(drawer.calls).toContain('editor.edit')
  })

  it('takes the text typed so far on a submit that carries none', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(drawer).length === 2)
    const id = input(drawer, '[^1]').id
    send(drawer, id, 'input', 'Uno')
    send(drawer, id, 'submit')
    await until(() => drawer.text(a) === 'First[^1] and second[^2].\n\n[^1]: Uno\n[^2]: Two')
  })

  it('puts a definition at the end for a footnote with none', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', 'x[^n]')
    await until(() => same(rows(drawer), ['[^n] = ']))
    send(drawer, input(drawer, '[^n]').id, 'change', 'made')
    await until(() => drawer.text(a) === 'x[^n]\n\n[^n]: made')
  })

  it('says why a change was refused and reads the note again', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(drawer).length === 2)
    drawer.refuseNext('editor.edit', 'stale')
    send(drawer, input(drawer, '[^1]').id, 'change', 'Uno')
    await until(() => texts(drawer).includes('Can’t change [^1]: stale'))
    expect(drawer.text(a)).toBe(NOTE)
  })

  it('changes nothing for an event on a node that is no input', async () => {
    const { drawer } = await started()
    drawer.openNote('a.md', NOTE)
    await until(() => rows(drawer).length === 2)
    send(drawer, input(drawer, '[^1]').id.replace('def-', 'label-'), 'change', 'x')
    send(drawer, 'def-f999', 'change', 'x')
    await tick(30)
    expect(drawer.calls).not.toContain('editor.edit')
  })

  it("draws a definition past the node's cap cut and refuses to change it there", async () => {
    const { drawer } = await started()
    drawer.openNote('a.md', `x[^1]\n\n[^1]: ${'y'.repeat(MAX_TEXT + 10)}`)
    await until(() => rows(drawer).length === 1)
    const field = input(drawer, '[^1]') as { value: string, disabled?: boolean }
    expect(field.value).toHaveLength(MAX_TEXT)
    expect(field.disabled).toBe(true)
  })
})

describe('the key', () => {
  it(`binds ${INSERT_KEY} and puts a numbered footnote at the cursor and its definition at the end, the cursor after the reference and its row marked`, async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(drawer).length === 2)
    expect(drawer.command('insert', a, [{ anchor: 5, head: 5 }])).toBe(true)
    const after = 'First[^3][^1] and second[^2].\n\n[^1]: One\n[^2]: Two\n[^3]: '
    await until(() => drawer.text(a) === after)
    expect(drawer.selection(a)).toEqual({ anchor: 9, head: 9 })
    await until(() => rows(drawer).length === 3)
    expect(rows(drawer)[0]).toBe('[^3] = ')
    await until(() => JSON.stringify(rowOf(drawer, '[^3]').style) !== JSON.stringify(rowOf(drawer, '[^1]').style))
  })

  it('puts the first footnote of a note after a blank line', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', 'Some text')
    await until(() => texts(drawer).includes('No footnotes in this note'))
    drawer.command('insert', a, [{ anchor: 4, head: 4 }])
    await until(() => drawer.text(a) === 'Some[^1] text\n\n[^1]: ')
  })

  // The edit made for the key's version, which the drawer refuses as stale once the human typed there
  it('puts nothing in once the human typed on since the key', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', 'text')
    await until(() => texts(drawer).includes('No footnotes in this note'))
    drawer.command('insert', a, [{ anchor: 4, head: 4 }])
    drawer.type(a, { from: 4, insert: '!' })
    await tick(50)
    expect(drawer.text(a)).toBe('text!')
  })
})

describe('the seam for the link mark', () => {
  it("highlights the footnote's row, until another note is open", async () => {
    const { drawer, view } = await started()
    drawer.openNote('a.md', NOTE)
    await until(() => rows(drawer).length === 2)
    const plain = JSON.stringify(rowOf(drawer, '[^1]').style)
    view().highlight('2')
    await until(() => JSON.stringify(rowOf(drawer, '[^2]').style) !== plain)
    expect(JSON.stringify(rowOf(drawer, '[^1]').style)).toBe(plain)
    drawer.openNote('b.md', 'x[^2]\n\n[^2]: b')
    await until(() => same(rows(drawer), ['[^2] = b']))
    expect(JSON.stringify(rowOf(drawer, '[^2]').style)).toBe(plain)
  })
})

describe('the reference links', () => {
  const links = (drawer: FakeDrawer, at: string) => drawer.marks.get(`${at} references`)

  it('marks each reference outside the hidden definitions as a link named fn and its id', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => links(drawer, a) !== undefined)
    expect(links(drawer, a)).toEqual([{ kind: 'link', from: 5, to: 9, id: 'fn1' }, { kind: 'link', from: 20, to: 24, id: 'fn2' }])
  })

  it("marks the footnote's row on a Ctrl+click on its reference and no other", async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(drawer).length === 2 && links(drawer, a) !== undefined)
    const plain = JSON.stringify(rowOf(drawer, '[^1]').style)
    expect(drawer.clickLink(a, 'fn2')).toBe(true)
    await until(() => JSON.stringify(rowOf(drawer, '[^2]').style) !== plain)
    expect(JSON.stringify(rowOf(drawer, '[^1]').style)).toBe(plain)
    // A click on the text around a reference is no link and goes on as a plain one
    expect(drawer.clickLink(a, 0)).toBe(false)
  })

  it('reads back an id that is not letters and digits from its link', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', 'x[^my-note]\n\n[^my-note]: d')
    await until(() => rows(drawer).length === 1 && links(drawer, a) !== undefined)
    expect(links(drawer, a)).toEqual([{ kind: 'link', from: 1, to: 11, id: 'fx6d792d6e6f7465' }])
    const plain = JSON.stringify(rowOf(drawer, '[^my-note]').style)
    drawer.clickLink(a, 'fx6d792d6e6f7465')
    await until(() => JSON.stringify(rowOf(drawer, '[^my-note]').style) !== plain)
  })

  // The view follows the note last opened, so a click in an older note makes it the one listed before marking the row
  it('lists the clicked note when another was opened since and marks the row there', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => links(drawer, a) !== undefined)
    drawer.openNote('b.md', 'b[^9]\n\n[^9]: nine')
    await until(() => same(rows(drawer), ['[^9] = nine']))
    drawer.clickLink(a, 'fn2')
    await until(() => rows(drawer).length === 2 && JSON.stringify(rowOf(drawer, '[^2]').style) !== JSON.stringify(rowOf(drawer, '[^1]').style))
  })

  it('marks the references again for a version the human typed, a new one among them', async () => {
    const { drawer } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => links(drawer, a) !== undefined)
    drawer.type(a, { from: 0, insert: 'Zero[^3] ' })
    await until(() => links(drawer, a)?.length === 3)
    expect(links(drawer, a)).toEqual([
      { kind: 'link', from: 4, to: 8, id: 'fn3' },
      { kind: 'link', from: 14, to: 18, id: 'fn1' },
      { kind: 'link', from: 29, to: 33, id: 'fn2' },
    ])
  })
})
