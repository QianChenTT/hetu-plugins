import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { DRAG_PREFIX } from '@hetu/sdk/frame'
import type { PluginContext } from '@hetu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bundleFrame } from '../../shared/bundle.ts'
import { MAX_ROWS, MAX_TEXT } from '../src/view.ts'
import search from '../src/worker.ts'
import { close, core, finds, manifest, mount, query, rows, same, tick, until, wrapped } from './helpers.ts'

afterEach(close)

const root = path.join(import.meta.dirname, '..')

describe('search\'s manifest', () => {
  // ui.view for the view. The read on every note fills the index and lets hetu open a row's note as the human's
  it('asks for a view and nothing more than search had', async () => {
    const declared = JSON.parse(await readFile(manifest, 'utf8')) as Record<string, unknown>
    expect(declared).toEqual({
      id: 'search',
      name: 'Search',
      version: '0.1.0',
      api: '^3',
      entries: { worker: 'dist/worker.js', frames: { search: 'dist/search.html' } },
      requires: ['luoshu'],
      views: { search: { title: 'Search', kind: 'view', frame: 'search' } },
      provides: { actions: { query: {} }, topics: ['indexed'] },
      capabilities: [
        { type: 'luoshu.read', paths: ['**'] },
        { type: 'events.subscribe', topics: ['luoshu.changed', 'luoshu.outside'] },
        { type: 'ui.view' },
      ],
    })
  })

  it('passes the checks hetu\'s loader makes, built as its build script builds it', async () => {
    await bundleFrame(root, 'search')
    expect(await checkManifest(root, { built: true })).toEqual([])
  }, 15_000)

  // The frame's policy takes scripts and styles only from the plugin's own files, so the page holds none of its own, and
  // hetu-theme.css sits at the root of the frame's ticket, one folder above the page
  it("builds a page that loads its script, its stylesheet and hetu's theme from files, with nothing inline", async () => {
    await bundleFrame(root, 'search')
    const page = await readFile(path.join(root, 'dist', 'search.html'), 'utf8')
    for (const link of ['<link rel="stylesheet" href="../hetu-theme.css">', '<link rel="stylesheet" href="search.css">', '<script src="search.js"></script>']) expect(page).toContain(link)
    expect(page).not.toMatch(/style=|<style|<script>|on[a-z]+=/i)
    const script = await readFile(path.join(root, 'dist', 'search.js'), 'utf8')
    // A view's frame runs classic scripts only, and no path is ever read as markup
    expect(script).not.toMatch(/^\s*(?:import|export)\s/m)
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|setHTML/)
  }, 15_000)
})

describe('the view', () => {
  it('lists the notes holding every word typed', async () => {
    const { fake, drawer } = core({ notes: { 'b.md': 'fox otter', 'a.md': 'fox', 'c.md': 'heron' } })
    await fake.start(search)
    const { pane } = await mount(drawer)
    await finds(fake, 'fox', ['a.md', 'b.md'])
    expect(rows(pane)).toEqual([])
    expect(pane.status).toBeNull()
    pane.type('fox')
    await until(() => same(rows(pane), ['a.md', 'b.md']))
    expect(pane.status).toBe('2 notes')
    pane.type('fox otter')
    await until(() => same(rows(pane), ['b.md']))
    pane.type('badger')
    await until(() => pane.status === 'No note holds every word')
    expect(rows(pane)).toEqual([])
    expect(drawer.calls).not.toContain('view.draw')
  })

  it("opens a row's note in front as the human's, by a press or Enter, and with no press behind it in the background", async () => {
    const { fake, drawer } = core({ notes: { 'a.md': 'fox', 'b.md': 'fox', 'c.md': 'heron' } })
    await fake.start(search)
    const { frame, pane, opened } = await mount(drawer)
    await finds(fake, 'fox', ['a.md', 'b.md'])
    pane.type('fox')
    await until(() => rows(pane).length === 2)
    frame.pressed()
    pane.activate('a.md')
    expect(drawer.isHuman(opened[0]!)).toBe(true)
    expect(frame.keyed()).toBe(true)
    pane.activate('b.md')
    expect(drawer.isHuman(opened[1]!)).toBe(true)
    expect(drawer.opened).toEqual([])
    pane.activate('c.md')
    expect(opened).toHaveLength(2)
    // With no press behind it the open waits for one and then is the plugin's
    pane.activate('a.md')
    expect(drawer.opened).toEqual([])
    await until(() => drawer.opened.length === 1)
    expect(drawer.opened).toEqual(['a.md'])
    await tick(30)
    expect(drawer.calls).not.toContain('editor.open')
  })

  it("carries a row's note dragged out of the frame on a token that opens it as the human's once", async () => {
    const { fake, drawer } = core({ notes: { 'a.md': 'fox' } })
    await fake.start(search)
    const { frame } = await mount(drawer)
    const token = frame.dragToken('a.md')
    expect(token).toMatch(/^[0-9a-f]{32}$/)
    expect(drawer.isHuman(drawer.drop(`${DRAG_PREFIX}${token}`)!)).toBe(true)
    expect(drawer.drop(`${DRAG_PREFIX}${token}`)).toBeNull()
  })

  it('draws a control or bidi character in a path as U+FFFD, the note still opened by its path', async () => {
    const { fake, drawer } = core({ notes: { 'notes/\u202egnp.md': 'fox' } })
    await fake.start(search)
    const { pane } = await mount(drawer)
    await finds(fake, 'fox', ['notes/\u202egnp.md'])
    pane.type('fox')
    await until(() => rows(pane).length === 1)
    expect(rows(pane)).toEqual(['notes/\ufffdgnp.md'])
    expect(pane.paths).toEqual(['notes/\u202egnp.md'])
  })

  it('gives a frame loaded anew, as on a new editor page, the words typed and what they found', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': 'fox' } })
    await fake.start(search)
    const first = await mount(drawer)
    await finds(fake, 'fox', ['a.md'])
    first.pane.type('fox')
    await until(() => rows(first.pane).length === 1)
    drawer.connect([{ type: 'ui.view' }, { type: 'luoshu.read', paths: ['**'] }], { search: { title: 'Search', kind: 'view', frame: 'search' } })
    const { pane } = await mount(drawer)
    await until(() => same(rows(pane), ['a.md']))
    expect(pane.typed).toBe('fox')
  })

  it('lists at most MAX_ROWS rows, all of them past what one message holds, and says how many it left out', async () => {
    const notes: Record<string, string> = {}
    for (let i = 0; i < MAX_ROWS + 50; i++) notes[`${'f'.repeat(200)}/${'n'.repeat(90)}${String(i).padStart(3, '0')}.md`] = 'fox'
    const { fake, drawer } = core({ notes })
    await fake.start(search)
    const { frame, pane } = await mount(drawer)
    await until(async () => (await query(fake, 'fox')).length === MAX_ROWS + 50, 5000)
    pane.type('fox')
    await until(() => rows(pane).length > 0 && pane.status === `First ${MAX_ROWS} of ${MAX_ROWS + 50} notes`, 5000)
    expect(pane.paths).toEqual(Object.keys(notes).slice(0, MAX_ROWS))
    expect(frame.received.some(data => (data as { last: boolean }).last === false)).toBe(true)
  }, 10_000)

  it('lists again once the reads at start end, for words typed while they ran', async () => {
    const notes: Record<string, string> = {}
    for (let i = 0; i < 50; i++) notes[`notes/${i}.md`] = 'fox'
    const { fake, drawer } = core({ notes, latencyMs: 20 })
    await fake.start(search)
    const { pane } = await mount(drawer)
    pane.type('fox')
    await until(() => pane.status !== null)
    expect(rows(pane).length).toBeLessThan(50)
    await until(() => rows(pane).length === 50)
    expect(pane.status).toBe('50 notes')
  })

  it('keeps the words typed and finds them again when its worker starts again under an open frame', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': 'fox' } })
    await fake.start(search)
    const first = await mount(drawer)
    await finds(fake, 'fox', ['a.md'])
    first.pane.type('fox')
    await until(() => same(rows(first.pane), ['a.md']))
    await fake.stop()
    await fake.start(search)
    // The page stays, its pane's messages going to the worker of the new run
    const { frame } = await mount(drawer, first)
    await until(() => frame.received.length >= 2)
    await tick(30)
    expect(first.pane.typed).toBe('fox')
    expect(rows(first.pane)).toEqual(['a.md'])
    expect((frame.received.at(-1) as { lines: unknown[] }).lines).toEqual([{ kind: 'typed', text: 'fox', ask: expect.any(String) }, { kind: 'status', text: '1 note' }, { kind: 'note', path: 'a.md' }])
  })

  it('answers each query under its number, the same words typed again too', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': 'fox' } })
    await fake.start(search)
    const { frame } = await mount(drawer)
    await finds(fake, 'fox', ['a.md'])
    const answered = () => ((frame.received.at(-1) as { lines: unknown[] } | undefined)?.lines[0])
    for (const ask of ['x-1', 'x-2']) {
      frame.post({ type: 'query', text: 'fox', ask })
      await until(() => same(answered(), { kind: 'typed', text: 'fox', ask }))
    }
  })

  it('cuts what its frame sends to MAX_TEXT and takes nothing else from it', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': 'fox' } })
    await fake.start(search)
    const { frame, pane } = await mount(drawer)
    await finds(fake, 'fox', ['a.md'])
    await until(() => frame.received.length > 0)
    await tick(50)
    const sent = frame.received.length
    for (const bad of [null, 'fox', { type: 'query' }, { type: 'query', text: 1, ask: 'x-1' }, { type: 'query', text: 'fox' }, { type: 'query', text: 'fox', ask: 1 }, { type: 'open', path: 'a.md' }]) expect(frame.post(bad)).toBe(true)
    await tick(50)
    expect(pane.status).toBeNull()
    expect(frame.received).toHaveLength(sent)
    frame.post({ type: 'query', text: `fox${' '.repeat(MAX_TEXT)}x`, ask: 'x-1' })
    await until(() => same(rows(pane), ['a.md']))
    expect(pane.typed).toHaveLength(MAX_TEXT)
  })
})

describe('a throw that is no refusal', () => {
  const unhandled: unknown[] = []
  const heard = (err: unknown) => void unhandled.push(err)
  beforeEach(() => {
    unhandled.length = 0
    process.on('unhandledRejection', heard)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    process.off('unhandledRejection', heard)
    vi.restoreAllMocks()
  })
  const broken = () => Promise.reject(new TypeError('broken'))

  it('in the listing is logged and not left unhandled', async () => {
    const { fake } = core({ notes: { 'a.md': 'fox' } })
    expect(await fake.start(wrapped(ctx => ({ luoshu: { ...ctx.luoshu, list: broken } })))).toEqual({ state: 'ready' })
    await tick(100)
    expect(unhandled).toEqual([])
    expect(console.error).toHaveBeenCalledWith('search: a task threw', expect.any(TypeError))
  })

  it('in lines sent is logged and not left unhandled', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': 'fox' } })
    const ui = (ctx: PluginContext) => ({ ...ctx.ui, on: ctx.ui.on.bind(ctx.ui), views: { ...ctx.ui.views, post: broken } })
    await fake.start(wrapped(ctx => ({ ui: ui(ctx) })))
    await finds(fake, 'fox', ['a.md'])
    const { pane } = await mount(drawer)
    pane.type('fox')
    await tick(100)
    expect(unhandled).toEqual([])
    expect(vi.mocked(console.error).mock.calls.length).toBeGreaterThanOrEqual(2)
  })
})
