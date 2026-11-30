import { DRAG_PREFIX } from '@hetu/sdk/frame'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_FRAME_MESSAGE } from '../../hetu/core/api/ui-limits.ts'
import { plainProblem } from '../../hetu/core/api/measure.ts'
import explorer from '../src/worker.ts'
import { click, close, core, mount, quick, row, rows, same, shown, started, tick, until } from './helpers.ts'

afterEach(close)

describe('the explorer\'s frame', () => {
  it('lists the luoshu into closed folders and opens one the frame folds, kept open across a restart', async () => {
    const { fake, drawer } = core({ notes: { 'a/1.md': '', 'a/b/2.md': '', 'c.md': '', 'img/x.png': '' } })
    expect(await fake.start(explorer)).toEqual({ state: 'ready' })
    const first = await mount(drawer)
    await until(() => same(rows(first.pane), ['▸ a', 'c']))
    click(first, '▸ a')
    await until(() => same(rows(first.pane), ['▾ a', '▸ b', '1', 'c']))
    await until(() => same(fake.stored('storage', 'open'), ['a']))
    await fake.stop()
    expect(await fake.start(explorer)).toEqual({ state: 'ready' })
    const again = await mount(drawer)
    await until(() => same(rows(again.pane), ['▾ a', '▸ b', '1', 'c']))
    click(again, '▾ a')
    await until(() => same(rows(again.pane), ['▸ a', 'c']))
    await until(() => same(fake.stored('storage', 'open'), []))
  })

  it('forgets a folder that is gone, so one made again under its name starts closed', async () => {
    const { fake, drawer } = core({ notes: { 'a/1.md': '', 'c.md': '' } })
    await fake.start(explorer)
    const first = await mount(drawer)
    await until(() => same(rows(first.pane), ['▸ a', 'c']))
    click(first, '▸ a')
    await until(() => same(fake.stored('storage', 'open'), ['a']))
    await fake.stop()
    await fake.luoshu.remove('a/1.md')
    await fake.start(explorer)
    const second = await mount(drawer)
    await until(() => same(rows(second.pane), ['c']))
    await until(() => same(fake.stored('storage', 'open'), []))
    await fake.stop()
    await fake.luoshu.write('a/2.md', '')
    await fake.start(explorer)
    const third = await mount(drawer)
    await until(() => same(rows(third.pane), ['▸ a', 'c']))
  })

  // hetu's drawer refuses a post to a frame that never loaded, which asks for the tree with ready once it loads
  it('sends a frame loaded after a tree went that tree when it says ready, each tree after and the whole tree to a frame loaded anew', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': '' } })
    await fake.start(quick)
    await tick(60)
    const late = await mount(drawer, false)
    await tick(60)
    expect(late.frame.received).toEqual([])
    late.pane.ready()
    await until(() => same(rows(late.pane), ['a']))
    await fake.luoshu.write('b.md', '')
    await until(() => same(rows(late.pane), ['a', 'b']))
    const reloaded = await mount(drawer)
    await until(() => same(rows(reloaded.pane), ['a', 'b']))
    expect(drawer.calls).not.toContain('view.draw')
  })

  // A refusal other than a frame not loaded, as the port's rate or bytes give, would leave the frame a tree behind
  it('sends a frame its tree again after hetu refused part of it, with no ask from the frame', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': '' } })
    await fake.start(quick)
    await until(() => drawer.instances().length > 0)
    const frame = drawer.mountFrame(drawer.instances()[0]!.instance)
    const notes = () => frame.received.filter(data => (data as { type: string }).type === 'tree').map(data => (data as { folders: { notes: string[] }[] }).folders[0]!.notes)
    frame.post({ type: 'ready' })
    await until(() => same(notes().at(-1), ['a.md']))
    drawer.refuseNext('view.post', 'throttled')
    const before = notes().length
    await fake.luoshu.write('b.md', '')
    await until(() => same(notes().at(-1), ['a.md', 'b.md']), 5000)
    expect(notes().length).toBe(before + 1)
  })

  // A worker run anew numbers its trees from 1 again, which a frame still open from the run before would take as old
  it('names each run in its trees, a new run under a new name', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': '' } })
    await fake.start(quick)
    const first = await mount(drawer)
    await until(() => shown(first))
    const runOf = (frame: { received: readonly unknown[] }) => (frame.received.find(data => (data as { type: string }).type === 'tree') as { run: string }).run
    await fake.stop()
    await fake.start(quick)
    const second = await mount(drawer)
    await until(() => shown(second))
    expect(runOf(first.frame)).toMatch(/^[0-9a-f]{16}$/)
    expect(runOf(second.frame)).toMatch(/^[0-9a-f]{16}$/)
    expect(runOf(second.frame)).not.toBe(runOf(first.frame))
  })

  it('shows 10,000 notes in one open folder, every one, each message within hetu\'s cap', async () => {
    const notes = Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`big/n${String(i).padStart(5, '0')}.md`, '']))
    const made = await started(notes)
    await until(() => same(rows(made.pane), ['▸ big']), 20_000)
    click(made, '▸ big')
    await until(() => made.pane.rows.length === 10_001, 20_000)
    expect(rows(made.pane).slice(0, 3)).toEqual(['▾ big', 'n00000', 'n00001'])
    expect(rows(made.pane).at(-1)).toBe('n09999')
    for (const data of made.frame.received) expect(plainProblem(data, MAX_FRAME_MESSAGE)).toBeNull()
    expect(made.frame.received.filter(data => (data as { type: string }).type === 'tree').length).toBeGreaterThan(3)
  }, 40_000)

  // X1: a note clicked in the frame comes to the front as the human's, not as the plugin's open in the background
  it('opens a clicked note in front as the human\'s and, with no press behind it, in the background as the plugin\'s', async () => {
    const made = await started({ 'a.md': 'x', 'b.md': 'y' })
    click(made, 'a')
    expect(made.opened).toHaveLength(1)
    expect(made.drawer.isHuman(made.opened[0]!)).toBe(true)
    expect(made.drawer.opened).toEqual([])
    // With no press behind it the open waits for one and then is the plugin's
    made.pane.activate(row(made.pane, 'b'))
    expect(made.opened[1]).toBeNull()
    expect(made.drawer.opened).toEqual([])
    await until(() => made.drawer.opened.length === 1)
    expect(made.drawer.opened).toEqual(['b.md'])
    await tick(30)
    expect(made.drawer.calls).not.toContain('editor.open')
  })

  it('carries a note dragged out of the frame on a token that opens it as the human\'s once', async () => {
    const made = await started({ 'a.md': 'x' })
    const token = made.frame.dragToken('a.md')
    expect(token).toMatch(/^[0-9a-f]{32}$/)
    const opened = made.drawer.drop(`${DRAG_PREFIX}${token}`)
    expect(opened).not.toBeNull()
    expect(made.drawer.isHuman(opened!)).toBe(true)
    expect(made.drawer.drop(`${DRAG_PREFIX}${token}`)).toBeNull()
  })

  // The bound keys of a view go to its worker and never reach its frame, so F2 and Delete are left to the frame
  it('binds no key, so F2 and Delete reach the frame', async () => {
    const made = await started({ 'a.md': 'x' })
    await tick(30)
    expect(made.drawer.calls).not.toContain('view.bind')
  })

  it('takes nothing from its frame that is no message of the frame\'s, and folds no folder the tree lacks', async () => {
    const made = await started({ 'a/1.md': '', 'c.md': '' })
    for (const bad of [null, 'ready', { type: 'fold', path: 1, open: true }, { type: 'create', path: 'x' }, { type: 'delete', ask: 1 }, { type: 'nope' }]) {
      expect(made.frame.post(bad)).toBe(true)
    }
    made.frame.post({ type: 'fold', path: 'zz', open: true })
    made.frame.post({ type: 'fold', path: 'a/1.md', open: true })
    await tick(60)
    expect(rows(made.pane)).toEqual(['▸ a', 'c'])
    expect(made.fake.stored('storage', 'open')).toBeUndefined()
    expect(made.fake.luoshu.read('x.md')).toBeUndefined()
    expect(shown(made)).toBe(true)
  })
})
