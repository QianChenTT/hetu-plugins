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

  // hetu's drawer refuses a post to a frame that never loaded, and a frame that loads again starts with nothing
  it('sends a frame nothing before it says it is ready and the whole tree again to a frame loaded anew', async () => {
    const { fake, drawer } = core({ notes: { 'a.md': '' } })
    await fake.start(quick)
    const waiting = await mount(drawer, false)
    await fake.luoshu.write('b.md', '')
    await tick(60)
    expect(waiting.frame.received).toEqual([])
    waiting.pane.ready()
    await until(() => same(rows(waiting.pane), ['a', 'b']))
    const reloaded = await mount(drawer)
    await until(() => same(rows(reloaded.pane), ['a', 'b']))
    expect(drawer.calls).not.toContain('view.draw')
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
    made.pane.activate(row(made.pane, 'b'))
    expect(made.drawer.opened).toEqual(['b.md'])
    expect(made.drawer.isHuman(made.opened[1]!)).toBe(false)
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
