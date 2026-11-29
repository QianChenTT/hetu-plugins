import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { definePlugin } from '@hetu/sdk'
import { type FakeCore, fakeCore, FakeDrawer, type FakeFrame } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { bundleFrame } from '../../shared/bundle.ts'
import { poster } from '../../shared/page.ts'
import { Pane, placeAfter } from '../src/frame/pane.ts'
import type { Line } from '../src/protocol.ts'
import { MAX_TEXT } from '../src/view.ts'
import footnotesPlugin, { type Footnotes, INSERT_KEY, startFootnotes } from '../src/worker.ts'

const root = path.join(import.meta.dirname, '..')
const manifest = path.join(root, 'hetu-plugin.json')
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

// The view's frame loaded with a pane on it as the frame's script holds one, what the worker posts fed to it as it comes
async function mount(drawer: FakeDrawer): Promise<{ frame: FakeFrame, pane: Pane }> {
  await until(() => drawer.instances().length > 0)
  const frame = drawer.mountFrame(drawer.instances().at(-1)!.instance)
  const pane = new Pane(poster({ post: data => void frame.post(data) }))
  let fed = 0
  pumps.push(setInterval(() => {
    while (fed < frame.received.length) pane.receive(frame.received[fed++])
  }, 2))
  pane.ready()
  return { frame, pane }
}

// The plugin on the fake core with its drawer and its frame, and the view the plugin made, for the seam
async function started(): Promise<{ fake: FakeCore, drawer: FakeDrawer, frame: FakeFrame, pane: Pane, view: () => Footnotes }> {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer })
  cores.push(fake)
  let made: Footnotes | null = null
  expect(await fake.start(definePlugin({ start: async ctx => void (made = await startFootnotes(ctx)) }))).toEqual({ state: 'ready' })
  return { fake, drawer, ...await mount(drawer), view: () => made! }
}

type Row = Extract<Line, { kind: 'footnote' }>
const rowsOf = (pane: Pane): Row[] => pane.lines.filter(line => line.kind === 'footnote')
// Each row as its label and the text in its input
const rows = (pane: Pane): string[] => rowsOf(pane).map(row => `${row.label} = ${row.text}`)
const texts = (pane: Pane): string[] => pane.lines.flatMap(line => (line.kind === 'footnote' ? [] : [line.text]))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
function row(pane: Pane, label: string): Row {
  const found = rowsOf(pane).find(each => each.label === label)
  if (found === undefined) throw new Error(`no row ${label} in ${JSON.stringify(rows(pane))}`)
  return found
}
// The labels of the rows marked
const marked = (pane: Pane): string[] => rowsOf(pane).filter(each => each.marked).map(each => each.label)
// Text typed in a row's input, then the input left
function type(pane: Pane, label: string, value: string): void {
  pane.typed(row(pane, label).key, value)
  pane.left(row(pane, label).key)
}

const NOTE = 'First[^1] and second[^2].\n\n[^1]: One\n[^2]: Two'

describe("footnotes' manifest", () => {
  it('asks to read and edit the notes the human opens, a key and a view, and nothing of the luoshu', async () => {
    const declared = JSON.parse(await readFile(manifest, 'utf8')) as Record<string, unknown>
    expect(declared).toEqual({
      id: 'footnotes',
      name: 'Footnotes',
      version: '0.1.0',
      api: '^3',
      entries: { worker: 'dist/worker.js', frames: { footnotes: 'dist/footnotes.html' } },
      views: { footnotes: { title: 'Footnotes', kind: 'view', frame: 'footnotes' } },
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
    await bundleFrame(root, 'footnotes')
    expect(await checkManifest(root, { built: true })).toEqual([])
  }, 15_000)

  // The frame's policy takes scripts and styles only from the plugin's own files, so the page holds none of its own, and
  // hetu-theme.css sits at the root of the frame's ticket, one folder above the page
  it("builds a page that loads its script, its stylesheet and hetu's theme from files, with nothing inline", async () => {
    await bundleFrame(root, 'footnotes')
    const page = await readFile(path.join(root, 'dist', 'footnotes.html'), 'utf8')
    for (const link of ['<link rel="stylesheet" href="../hetu-theme.css">', '<link rel="stylesheet" href="footnotes.css">', '<script src="footnotes.js"></script>']) expect(page).toContain(link)
    expect(page).not.toMatch(/style=|<style|<script>|on[a-z]+=/i)
    const script = await readFile(path.join(root, 'dist', 'footnotes.js'), 'utf8')
    // A view's frame runs classic scripts only, and nothing a note holds is ever read as markup
    expect(script).not.toMatch(/^\s*(?:import|export)\s/m)
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|setHTML/)
  }, 15_000)

  it('starts as the default export', async () => {
    const drawer = new FakeDrawer()
    const fake = fakeCore({ manifest, drawer })
    cores.push(fake)
    expect(await fake.start(footnotesPlugin)).toEqual({ state: 'ready' })
    const { pane } = await mount(drawer)
    await until(() => texts(pane).includes('Open a note to see its footnotes'))
  })
})

describe('the footnotes view', () => {
  it("lists the open note's footnotes with their definitions", async () => {
    const { drawer, pane } = await started()
    drawer.openNote('a.md', NOTE)
    await until(() => same(rows(pane), ['[^1] = One', '[^2] = Two']))
  })

  it('says so for a note with none and follows the note last opened or typed in', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    drawer.openNote('b.md', 'plain')
    await until(() => texts(pane).includes('No footnotes in this note'))
    drawer.type(a, { from: 0, insert: 'x' })
    await until(() => rows(pane).length === 2)
  })

  it('keeps the list in step with what the human types', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    drawer.type(a, { from: NOTE.length, insert: ' more' })
    await until(() => same(rows(pane), ['[^1] = One', '[^2] = Two more']))
    drawer.type(a, { from: 5, insert: '[^3]' })
    await until(() => same(rows(pane), ['[^3] = ', '[^1] = One', '[^2] = Two more']))
    drawer.type(a, { from: 0, to: 9 + 4 })
    await until(() => same(rows(pane), ['[^2] = Two more', '[^1] not in the text = One']))
  })

  it('reads the note again when a change was lost on the way', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    drawer.type(a, { from: NOTE.length, insert: ' lost' }, false)
    drawer.type(a, { from: NOTE.length + 5, insert: '!' })
    await until(() => same(rows(pane), ['[^1] = One', '[^2] = Two lost!']))
  })

  it("changes a definition from the view through the editor, the note's file left to the human's save", async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    type(pane, '[^2]', 'Dos')
    await until(() => drawer.text(a) === 'First[^1] and second[^2].\n\n[^1]: One\n[^2]: Dos')
    await until(() => same(rows(pane), ['[^1] = One', '[^2] = Dos']))
    expect(drawer.calls).toContain('editor.edit')
  })

  it('sends what a row holds on Enter, changed or not, and once when the input is left after it', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    const { key } = row(pane, '[^1]')
    pane.typed(key, 'Uno')
    pane.entered(key, 'Uno')
    pane.left(key)
    await until(() => drawer.text(a) === 'First[^1] and second[^2].\n\n[^1]: Uno\n[^2]: Two')
    await tick(30)
    expect(drawer.calls.filter(verb => verb === 'editor.edit')).toHaveLength(1)
    await until(() => same(rows(pane), ['[^1] = Uno', '[^2] = Two']))
    expect(texts(pane)).toEqual([])
  })

  it('sends nothing for an input left as it was', async () => {
    const { drawer, pane } = await started()
    drawer.openNote('a.md', 'x[^n]')
    await until(() => rows(pane).length === 1)
    pane.left(row(pane, '[^n]').key)
    await tick(30)
    expect(drawer.calls).not.toContain('editor.edit')
  })

  it('puts a definition at the end for a footnote with none', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', 'x[^n]')
    await until(() => same(rows(pane), ['[^n] = ']))
    type(pane, '[^n]', 'made')
    await until(() => drawer.text(a) === 'x[^n]\n\n[^n]: made')
  })

  it('says why a change was refused and reads the note again', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    drawer.refuseNext('editor.edit', 'stale')
    type(pane, '[^1]', 'Uno')
    await until(() => texts(pane).includes('Can’t change [^1]: stale'))
    expect(drawer.text(a)).toBe(NOTE)
  })

  it('changes nothing for a message that names no row or is no message of the frame', async () => {
    const { drawer, frame, pane } = await started()
    drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    const { key } = row(pane, '[^1]')
    for (const bad of [null, 'define', { type: 'define', key: 'f999', value: 'x' }, { type: 'define', key: '1', value: 'x' }, { type: 'define', key, value: 1 }, { type: 'define', value: 'x' }, { type: 'nope', key, value: 'x' }]) {
      expect(frame.post(bad)).toBe(true)
    }
    await tick(50)
    expect(drawer.calls).not.toContain('editor.edit')
  })

  // A row's key is its note's and its run's, so text typed for one note never lands in another with the same footnotes
  it('changes nothing in the note open now for a row of a note open before', async () => {
    const { drawer, frame, pane } = await started()
    drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    const { key } = row(pane, '[^1]')
    drawer.openNote('b.md', 'x[^1]\n\n[^1]: b')
    await until(() => same(rows(pane), ['[^1] = b']))
    frame.post({ type: 'define', key, value: 'wrong' })
    await tick(50)
    expect(drawer.calls).not.toContain('editor.edit')
  })

  // The other note is the open one before its rows are drawn while a draw still waits on the editor for the note before
  it('changes nothing in a note just opened whose rows are not drawn yet, for a row of the note before', async () => {
    const { drawer, frame, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    await tick(30)
    const { key } = row(pane, '[^1]')
    const decorates = () => drawer.calls.filter(verb => verb === 'editor.decorate').length
    const before = decorates()
    const answer = drawer.delay('editor.decorate')
    drawer.type(a, { from: 0, insert: 'x' })
    await until(() => decorates() > before)
    const b = drawer.openNote('b.md', 'x[^1]\n\n[^1]: b')
    await tick(30)
    expect(drawer.calls.slice(drawer.calls.lastIndexOf('editor.decorate'))).toContain('editor.instances')
    frame.post({ type: 'define', key, value: 'wrong' })
    await tick(30)
    expect(drawer.text(b)).toBe('x[^1]\n\n[^1]: b')
    answer()
    await until(() => same(rows(pane), ['[^1] = b']))
    await tick(30)
    expect(drawer.text(b)).toBe('x[^1]\n\n[^1]: b')
    expect(drawer.calls).not.toContain('editor.edit')
  })

  it('changes nothing for a row of a run before', async () => {
    const { fake, drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    const { key } = row(pane, '[^1]')
    await fake.stop()
    await fake.start(footnotesPlugin)
    const again = await mount(drawer)
    drawer.viewport(a, 0, 1)
    await until(() => rows(again.pane).length === 2)
    again.frame.post({ type: 'define', key, value: 'wrong' })
    await tick(50)
    expect(drawer.calls).not.toContain('editor.edit')
  })

  it('sends nothing typed in a row gone since, as its input goes', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    const { key } = row(pane, '[^1]')
    pane.typed(key, 'late')
    expect(pane.drafting(key)).toBe(true)
    drawer.type(a, { from: 0, to: NOTE.length, insert: 'plain' })
    await until(() => texts(pane).includes('No footnotes in this note'))
    expect(pane.drafting(key)).toBe(false)
    pane.left(key)
    drawer.type(a, { from: 5, insert: '[^1]\n\n[^1]: One' })
    await until(() => rows(pane).length === 1)
    await tick(50)
    expect(drawer.calls).not.toContain('editor.edit')
  })

  // Each of these characters is six in the JSON the frame sends, so the text typed is within the input's own cap
  it('keeps text whose message hetu would drop in its row and says so, until what is sent fits', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    const { key } = row(pane, '[^1]')
    const long = '\ud800'.repeat(12_000)
    pane.typed(key, long)
    pane.left(key)
    expect(pane.drafting(key)).toBe(true)
    expect(pane.status).toBe('Can’t send [^1]: too long')
    drawer.type(a, { from: 0, insert: 'x' })
    await tick(50)
    expect(pane.drafting(key)).toBe(true)
    const other = row(pane, '[^2]').key
    pane.entered(other, long)
    expect(drawer.calls).not.toContain('editor.edit')
    pane.entered(other, 'Two')
    expect(pane.status).toBe('Can’t send [^1]: too long')
    pane.typed(key, 'Uno')
    pane.left(key)
    expect(pane.drafting(key)).toBe(false)
    expect(pane.status).toBeNull()
    await until(() => drawer.text(a) === 'xFirst[^1] and second[^2].\n\n[^1]: Uno\n[^2]: Two')
  })

  it('says nothing more of text too long to send once its row is gone', async () => {
    const { drawer, pane } = await started()
    drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    pane.entered(row(pane, '[^2]').key, '\u0001'.repeat(12_000))
    expect(pane.status).toBe('Can’t send [^2]: too long')
    drawer.openNote('b.md', 'plain')
    await until(() => texts(pane).includes('No footnotes in this note'))
    expect(pane.status).toBeNull()
  })

  it("draws a definition past the node's cap cut and refuses to change it there", async () => {
    const { drawer, pane } = await started()
    drawer.openNote('a.md', `x[^1]\n\n[^1]: ${'y'.repeat(MAX_TEXT + 10)}`)
    await until(() => rows(pane).length === 1)
    expect(row(pane, '[^1]').text).toHaveLength(MAX_TEXT)
    expect(row(pane, '[^1]').long).toBe(true)
  })

  it('refuses a change to a definition past the cap, whatever its frame sends', async () => {
    const { drawer, frame, pane } = await started()
    drawer.openNote('a.md', `x[^1]\n\n[^1]: ${'y'.repeat(MAX_TEXT + 10)}`)
    await until(() => rows(pane).length === 1)
    frame.post({ type: 'define', key: row(pane, '[^1]').key, value: 'y' })
    await tick(50)
    expect(drawer.calls).not.toContain('editor.edit')
  })

  // 500 definitions of 4000 characters are past hetu's cap on one message many times over
  it('lists a note with more text than one message holds', async () => {
    const { drawer, frame, pane } = await started()
    const many = Array.from({ length: 60 }, (_, at) => at)
    drawer.openNote('a.md', `${many.map(at => `[^${at}]`).join(' ')}\n\n${many.map(at => `[^${at}]: ${'z'.repeat(3000)}`).join('\n')}`)
    await until(() => rows(pane).length === 60)
    expect(frame.received.length).toBeGreaterThan(3)
  })

  it('draws a control or bidi character in a label or a status as U+FFFD', async () => {
    const { drawer, pane } = await started()
    drawer.openNote('a.md', 'x[^a\u202eb]')
    await until(() => same(rows(pane), ['[^a\ufffdb] = ']))
    drawer.refuseNext('editor.edit', 'stale')
    type(pane, '[^a\ufffdb]', 'y')
    await until(() => texts(pane).includes('Can\u2019t change [^a\ufffdb]: stale'))
  })

  it('draws no tree', async () => {
    const { drawer, pane } = await started()
    drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    expect(drawer.calls).not.toContain('view.draw')
  })
})

describe('the input the keyboard stands in', () => {
  it('is the neighbour of one gone and none of another note, where text typed on must not land', () => {
    expect(placeAfter('a-2', ['a-1', 'a-2', 'a-3'], ['a-1', 'a-3'])).toBe('a-3')
    expect(placeAfter('a-2', ['a-1', 'a-2'], ['a-1'])).toBe('a-1')
    expect(placeAfter('a-2', ['a-1', 'a-2'], ['a-2'])).toBe('a-2')
    expect(placeAfter('a-2', ['a-1', 'a-2'], ['a-4', 'a-5'])).toBeNull()
    expect(placeAfter('a-2', ['a-2'], [])).toBeNull()
  })
})

describe('the key', () => {
  it(`binds ${INSERT_KEY} and puts a numbered footnote at the cursor and its definition at the end, the cursor after the reference and its row marked`, async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    expect(drawer.command('insert', a, [{ anchor: 5, head: 5 }])).toBe(true)
    const after = 'First[^3][^1] and second[^2].\n\n[^1]: One\n[^2]: Two\n[^3]: '
    await until(() => drawer.text(a) === after)
    expect(drawer.selection(a)).toEqual({ anchor: 9, head: 9 })
    await until(() => rows(pane).length === 3)
    expect(rows(pane)[0]).toBe('[^3] = ')
    await until(() => same(marked(pane), ['[^3]']))
  })

  it('puts the first footnote of a note after a blank line', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', 'Some text')
    await until(() => texts(pane).includes('No footnotes in this note'))
    drawer.command('insert', a, [{ anchor: 4, head: 4 }])
    await until(() => drawer.text(a) === 'Some[^1] text\n\n[^1]: ')
  })

  // The edit made for the key's version, which the drawer refuses as stale once the human typed there
  it('puts nothing in once the human typed on since the key', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', 'text')
    await until(() => texts(pane).includes('No footnotes in this note'))
    drawer.command('insert', a, [{ anchor: 4, head: 4 }])
    drawer.type(a, { from: 4, insert: '!' })
    await tick(50)
    expect(drawer.text(a)).toBe('text!')
  })
})

describe('the seam for the link mark', () => {
  it("highlights the footnote's row, until another note is open", async () => {
    const { drawer, pane, view } = await started()
    drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2)
    view().highlight('2')
    await until(() => same(marked(pane), ['[^2]']))
    drawer.openNote('b.md', 'x[^2]\n\n[^2]: b')
    await until(() => same(rows(pane), ['[^2] = b']))
    expect(marked(pane)).toEqual([])
  })
})

describe('the reference links', () => {
  const links = (drawer: FakeDrawer, at: string) => drawer.marks.get(`${at} references`)

  it('marks each reference outside the hidden definitions as a link named fn and its id', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => links(drawer, a) !== undefined)
    expect(links(drawer, a)).toEqual([{ kind: 'link', from: 5, to: 9, id: 'fn1' }, { kind: 'link', from: 20, to: 24, id: 'fn2' }])
  })

  it("marks the footnote's row on a Ctrl+click on its reference and no other", async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => rows(pane).length === 2 && links(drawer, a) !== undefined)
    expect(drawer.clickLink(a, 'fn2')).toBe(true)
    await until(() => same(marked(pane), ['[^2]']))
    // A click on the text around a reference is no link and goes on as a plain one
    expect(drawer.clickLink(a, 0)).toBe(false)
  })

  it('reads back an id that is not letters and digits from its link', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', 'x[^my-note]\n\n[^my-note]: d')
    await until(() => rows(pane).length === 1 && links(drawer, a) !== undefined)
    expect(links(drawer, a)).toEqual([{ kind: 'link', from: 1, to: 11, id: 'fx6d792d6e6f7465' }])
    drawer.clickLink(a, 'fx6d792d6e6f7465')
    await until(() => same(marked(pane), ['[^my-note]']))
  })

  // The view follows the note last opened, so a click in an older note makes it the one listed before marking the row
  it('lists the clicked note when another was opened since and marks the row there', async () => {
    const { drawer, pane } = await started()
    const a = drawer.openNote('a.md', NOTE)
    await until(() => links(drawer, a) !== undefined)
    drawer.openNote('b.md', 'b[^9]\n\n[^9]: nine')
    await until(() => same(rows(pane), ['[^9] = nine']))
    drawer.clickLink(a, 'fn2')
    await until(() => rows(pane).length === 2 && same(marked(pane), ['[^2]']))
  })

  it('marks the references again for a version the human typed, a new one among them', async () => {
    const { drawer, pane } = await started()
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
