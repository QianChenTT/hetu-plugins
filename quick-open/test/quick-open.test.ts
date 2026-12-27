import path from 'node:path'
import { definePlugin, type PluginContext, Refused, type UiNode } from '@hetu/sdk'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rankPaths, type Lister, listPaths, type Page, RETRY_MS, WAIT_MS } from '../src/notes.ts'
import { GAP_MS } from '../../shared/refresh.ts'
import quickOpen, { STALE_MS } from '../src/worker.ts'

// The real ranking, its calls counted
vi.mock('../src/notes.ts', async importOriginal => {
  const real = await importOriginal<typeof import('../src/notes.ts')>()
  return { ...real, rankPaths: vi.fn(real.rankPaths) }
})

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const cores: FakeCore[] = []
afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))
async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

function nodes(tree: UiNode | null): UiNode[] {
  if (tree === null) return []
  const kids = [...((tree as { children?: UiNode[] }).children ?? []), ...((tree as { rows?: UiNode[] }).rows ?? [])]
  return [tree, ...kids.flatMap(nodes)]
}

type Row = { box: string, id: string, folderId: string | null, name: string, folder: string | null, drags: unknown[] }

// A listing as the test answers it, list being the fake core's own
type Listing = (list: Lister, args: { after?: string }) => Promise<Page>

async function started(notes: Record<string, string>, listing?: Listing) {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer, notes })
  cores.push(fake)
  let ctx!: PluginContext
  let bound!: { key: string, command: string }[]
  const submitted: unknown[] = []
  await fake.start(definePlugin({
    start(given) {
      ctx = given
      const bind = vi.spyOn(given.ui.views, 'bind')
      if (listing !== undefined) {
        const list = given.luoshu.list.bind(given.luoshu)
        vi.spyOn(given.luoshu, 'list').mockImplementation(args => listing(list, args ?? {}))
      }
      given.ui.on('view.event', event => { if (event.type === 'submit') submitted.push(event.value) })
      void quickOpen.spec.start(given)
      bound = bind.mock.calls.flatMap(call => call[0])
    },
  }))
  await until(() => drawer.instances().length === 1 && drawer.tree(drawer.instances()[0]!.instance) !== null)
  const instance = () => drawer.instances().at(-1)!.instance
  const listOf = () => nodes(drawer.tree(instance())).find(node => node.kind === 'list') as (UiNode & { rows: UiNode[] }) | undefined
  // Each row is a box holding the name's button and, below the top folder, the folder's text
  const rows = (): Row[] => {
    const list = listOf()
    return (list?.rows ?? []).map(box => {
      const [button, folder] = (box as { children: UiNode[] }).children as [UiNode & { text: string }, (UiNode & { text: string })?]
      expect([box.kind, button.kind, folder?.kind ?? 'text']).toEqual(['box', 'button', 'text'])
      return { box: box.id, id: button.id, folderId: folder?.id ?? null, name: button.text, folder: folder?.text ?? null, drags: [box.drag, button.drag] }
    })
  }
  const type = (value: string) => drawer.emit({ topic: 'view.event', instance: instance(), node: 'filter', type: 'input', value })
  const status = () => (nodes(drawer.tree(instance())).find(node => node.id === 'status') as { text: string } | undefined)?.text ?? null
  // What hetu tells when the view leaves the screen and comes back, as at Esc and the next Ctrl+P
  const reopen = () => {
    drawer.emit({ topic: 'view.hidden', instance: instance() })
    drawer.emit({ topic: 'view.shown', instance: instance(), width: 200, height: 400 })
  }
  // The name of the row Enter opens as the view draws it, null when it marks none
  const marked = () => {
    const filled = (listOf()?.rows ?? []).filter(box => box.style?.['background-color'] !== undefined)
    expect(filled.length).toBeLessThan(2)
    return filled.length === 0 ? null : (filled[0] as { children: { text: string }[] }).children[0]!.text
  }
  const enterOf = () => (nodes(drawer.tree(instance())).find(node => node.id === 'filter') as { enter?: { node: string, typed: string } }).enter
  // Typed into the input itself, as the human does, so the drawer holds the text
  const into = (value: string) => expect(drawer.typeIn(instance(), 'filter', value)).toBe(true)
  const enter = () => drawer.enterIn(instance(), 'filter')
  const arrow = (command: 'up' | 'down') => drawer.emit({ topic: 'view.command', instance: instance(), command })
  return { fake, drawer, ctx, bound, submitted, instance, listOf, rows, type, status, reopen, marked, enterOf, into, enter, arrow }
}

function held() {
  let release!: () => void
  const until = new Promise<void>(resolve => { release = resolve })
  return { until, release }
}

// Each listing answered as the fake core lists when it was asked, after its turn's hold, and the calls counted
function listings(holds: (Promise<void> | undefined)[]) {
  const made = { calls: 0, listed: 0 }
  const listing: Listing = async (list, args) => {
    const hold = holds[made.calls++]
    const page = await list(args)
    made.listed++
    await hold
    return page
  }
  return { made, listing }
}

describe('the view', () => {
  it('lists each note by name with its folder after it, a note in the top folder having none', async () => {
    const { rows } = await started({ 'b.md': 'b', 'work/plans/a.md': 'a' })
    await until(() => rows().length === 2)
    expect(rows().map(row => [row.name, row.folder])).toEqual([['b', null], ['a', 'work/plans']])
    const drag = { type: 'note', value: 'work/plans/a.md' }
    expect(rows()[1]!.drags).toEqual([drag, drag])
  })

  // The files Files shows as notes
  it('has a row for a .md file alone and counts no other file', async () => {
    const { rows, type, status } = await started({ 'a.md': '', 'map.png': '', 'B.MD': '', 'c.mdx': '' })
    await until(() => rows().length > 0 && status() === null)
    expect(rows().map(row => row.name)).toEqual(['a'])
    type('map')
    await until(() => status() === 'No note name matches')
    expect(rows()).toEqual([])
  })

  it('finds a name stored decomposed by the composed letter typed and the other way, drawing it as stored', async () => {
    const stored = ['cafe\u0301.md', 'r\u00e9sum\u00e9.md']
    const { rows, type } = await started(Object.fromEntries(stored.map(name => [name, ''])))
    await until(() => rows().length === 2)
    type('caf\u00e9')
    await until(() => rows().length === 1)
    expect(rows()[0]).toMatchObject({ name: 'cafe\u0301', drags: [{ value: stored[0] }, { value: stored[0] }] })
    type('re\u0301sume\u0301')
    await until(() => rows().length === 1 && rows()[0]!.name === 'r\u00e9sum\u00e9')
  })

  it('tells a row\'s whole path in its tip, as shown and cut to 200', async () => {
    const long = `${'f'.repeat(150)}/${'n'.repeat(100)}.md`
    const { drawer, instance, rows } = await started({ 'a\u202eb/c.md': '', [long]: '' })
    await until(() => rows().length === 2)
    const tips = nodes(drawer.tree(instance())).filter(node => rows().some(row => row.box === node.id)).map(node => node.tip)
    expect(tips).toEqual(['a\ufffdb/c.md', long.slice(0, 200)])
  })

  // The box and the button carry the note each, so a press anywhere on the row opens it, and the drawer stops a press
  // on the button before the box, so one press opens once
  it('opens the row\'s note as the human\'s from the name and from the rest of the row', async () => {
    const { drawer, instance, rows } = await started({ 'work/a.md': 'a', 'work/b.md': 'b' })
    await until(() => rows().length === 2)
    const [a, b] = rows() as [Row, Row]
    const byName = drawer.press(instance(), a.id)
    const byRow = drawer.press(instance(), b.box)
    expect([drawer.isHuman(byName!), drawer.isHuman(byRow!)]).toEqual([true, true])
    expect(drawer.opened).toEqual([])
  })

  it('filters the rows as the human types, keeping a row\'s node ids with its note', async () => {
    const { drawer, instance, rows, type, status } = await started({ 'x/alpha.md': '', 'x/beta.md': '', 'x/gamma.md': '' })
    await until(() => rows().length === 3)
    // The input is never drawn with what was typed, so a late draw can't put it back
    const filter = () => nodes(drawer.tree(instance())).find(node => node.id === 'filter') as { value?: string }
    const before = rows().find(row => row.name === 'beta')!
    expect(new Set(rows().flatMap(row => [row.box, row.id, row.folderId])).size).toBe(9)
    type('eta')
    await until(() => rows().length === 1)
    expect(rows()[0]).toEqual(before)
    expect(filter().value).toBe('')
    type('zz')
    await until(() => rows().length === 0 && status() === 'No note name matches')
  })

  // Another plugin's rows and a dark theme would show the browser's own font, white box and second ring
  it('draws the box and the names in the page\'s font and colors, the ring on the row alone', async () => {
    const { drawer, instance, rows, listOf } = await started({ 'a.md': '' })
    await until(() => rows().length === 1)
    const own = { 'font-family': 'var(--hetu-font-ui)', 'font-size': 'var(--hetu-font-size)', color: 'var(--hetu-color-fg)' }
    expect(nodes(drawer.tree(instance())).find(node => node.id === 'filter')).toMatchObject({ style: { ...own, 'background-color': 'var(--hetu-color-bg)' } })
    const row = listOf()!.rows[0] as { focus?: object, children: UiNode[] }
    expect(row.children[0]).toMatchObject({ style: { ...own, outline: 'none' } })
    expect(row.focus).toMatchObject({ outline: '2px solid var(--hetu-color-accent)' })
  })

  // The first row is filled, and right under the box the two read as one
  it('leaves a small gap between the box and the first row', async () => {
    const { drawer, instance } = await started({ 'a.md': '' })
    expect(nodes(drawer.tree(instance())).find(node => node.id === 'filter')).toMatchObject({ style: { margin: '0 4px 6px' } })
  })

  it('draws the marks that reorder a name or a folder as U+FFFD, the payload keeping the path', async () => {
    const path = 'a\u202eb/c\u2066d.md'
    const { rows } = await started({ [path]: '' })
    await until(() => rows().length === 1)
    expect(rows()[0]).toMatchObject({ name: 'c\ufffdd', folder: 'a\ufffdb' })
    expect(rows()[0]!.drags[1]).toEqual({ type: 'note', value: path })
  })

  // It never reads a note and never opens one itself: the drawer opens the row's note as the human's
  it('asks for luoshu.list alone, with its view and its shortcut', async () => {
    const { readFile } = await import('node:fs/promises')
    expect(JSON.parse(await readFile(manifest, 'utf8')).capabilities).toEqual([
      { type: 'luoshu.list', paths: ['**'] }, { type: 'ui.view' }, { type: 'ui.command' },
    ])
  })
})

describe('Ctrl+P', () => {
  it('is declared for the view\'s box, the plugin binding no key of its own for it', async () => {
    const { readFile } = await import('node:fs/promises')
    expect(JSON.parse(await readFile(manifest, 'utf8')).views.open.opens).toEqual({ key: 'Mod-p', focus: 'filter' })
    const { drawer, rows } = await started({ 'a.md': '' })
    await until(() => rows().length === 1)
    expect(drawer.command('show')).toBe(false)
  })

  it('opens the one view with the cursor in its box, listing the notes again', async () => {
    const { fake, drawer, instance, rows, status } = await started({ 'a.md': '' })
    await until(() => rows().length === 1 && status() === null)
    const first = instance()
    await fake.luoshu.write('b.md', '')
    expect(drawer.shortcut('Mod-p')).toBe(true)
    await until(() => rows().length === 2 && status() === null)
    expect([instance(), drawer.focusInView()]).toEqual([first, 'input'])
    expect(drawer.instances()).toHaveLength(1)
  })
})

describe('Enter in the box', () => {
  const notes = { 'x/alpha.md': 'a', 'x/beta.md': 'b', 'x/gamma.md': 'g' }

  it('opens the first row as the human\'s, the row marked', async () => {
    const { drawer, rows, into, enter, enterOf, marked } = await started(notes)
    await until(() => rows().length === 3)
    expect([marked(), enterOf()]).toEqual(['alpha', { node: rows()[0]!.box, typed: '' }])
    into('eta')
    await until(() => rows().length === 1)
    expect([marked(), enterOf()]).toEqual(['beta', { node: rows()[0]!.box, typed: 'eta' }])
    expect(drawer.isHuman(enter()!)).toBe(true)
  })

  it('takes the text as typed, spaces kept, and opens nothing when no note matches', async () => {
    const { rows, into, enter, enterOf, marked, status } = await started(notes)
    await until(() => rows().length === 3)
    into(' Gam ')
    await until(() => rows().length === 1)
    expect(enterOf()).toEqual({ node: rows()[0]!.box, typed: ' Gam ' })
    into('zz')
    await until(() => status() === 'No note name matches')
    expect(enterOf()).toEqual({ node: 'none', typed: 'zz' })
    expect([marked(), enter()]).toEqual([null, null])
  })

  it('is drawn before any note is listed', async () => {
    const hold = held()
    const { enterOf, enter } = await started({ 'a.md': '' }, listings([hold.until]).listing)
    expect(enterOf()).toEqual({ node: 'none', typed: '' })
    expect(enter()).toBeNull()
    hold.release()
  })

  it('opens the note of the marked row, the one the arrows moved to', async () => {
    const { drawer, instance, rows, arrow, enter, marked } = await started(notes)
    await until(() => rows().length === 3)
    arrow('down')
    await until(() => marked() === 'beta')
    const opened = enter()
    // A press on a row answers the instance of its note, the same one for a note already open
    expect(opened).toBe(drawer.press(instance(), rows()[1]!.box))
    expect(opened).not.toBe(drawer.press(instance(), rows()[0]!.box))
  })

  it('opens the row of the text typed when pressed before its rows came', async () => {
    const { drawer, instance, rows, into, enter } = await started(notes)
    await until(() => rows().length === 3)
    into('eta')
    expect(enter()).toBeNull()
    await until(() => drawer.front() !== null)
    const opened = drawer.front()!
    expect(drawer.isHuman(opened)).toBe(true)
    expect(opened).toBe(drawer.press(instance(), rows()[0]!.box))
    expect(rows().map(row => row.name)).toEqual(['beta'])
  })

  // What is typed is cut to 1,000 characters, so the rows are never for the whole text the input holds. Spaces at the
  // end are left out of matching, and no path is long enough for 1,000 other characters to match one
  it('opens nothing for a text past 1,000 characters, though a note matches it', async () => {
    const { drawer, rows, into, enter, enterOf } = await started({ 'a.md': '', 'b.md': '' })
    await until(() => rows().length === 2)
    const fits = `b${' '.repeat(999)}`
    into(`${fits} `)
    await until(() => rows().length === 1)
    expect(enterOf()).toEqual({ node: rows()[0]!.box, typed: fits })
    expect(enter()).toBeNull()
    await tick(50)
    expect(drawer.front()).toBeNull()
    into(fits)
    await tick(30)
    expect(enter()).not.toBeNull()
  })

  // Submit carries the text too, and is no typing
  it('keeps the marked row when Enter is pressed', async () => {
    const { drawer, rows, arrow, enter, marked } = await started(notes)
    await until(() => rows().length === 3)
    arrow('down')
    await until(() => marked() === 'beta')
    expect(drawer.isHuman(enter()!)).toBe(true)
    await tick(30)
    expect(marked()).toBe('beta')
  })
})

describe('the arrows', () => {
  const notes = { 'alpha.md': '', 'beta.md': '', 'gamma.md': '' }

  it('are bound in the view and move the marked row, stopping at the ends', async () => {
    const { bound, rows, arrow, marked, enterOf } = await started(notes)
    await until(() => rows().length === 3)
    expect(bound).toEqual([{ key: 'ArrowDown', command: 'down' }, { key: 'ArrowUp', command: 'up' }])
    const at = async (name: string, row: number) => {
      await tick(20)
      expect([marked(), enterOf()!.node]).toEqual([name, rows()[row]!.box])
    }
    arrow('up')
    await at('alpha', 0)
    arrow('down')
    await at('beta', 1)
    arrow('down')
    arrow('down')
    await at('gamma', 2)
    arrow('up')
    await at('beta', 1)
  })

  it('move nothing from a view that is not the plugin\'s', async () => {
    const { drawer, rows, marked } = await started(notes)
    await until(() => rows().length === 3)
    drawer.emit({ topic: 'view.command', instance: 'v999', command: 'down' })
    await tick(30)
    expect(marked()).toBe('alpha')
  })

  it('leave the mark on the first row once the human types', async () => {
    const { rows, arrow, into, marked } = await started(notes)
    await until(() => rows().length === 3)
    arrow('down')
    arrow('down')
    await until(() => marked() === 'gamma')
    // Every name holds an a, the shortest first
    into('a')
    await until(() => rows()[0]!.name === 'beta')
    expect(marked()).toBe('beta')
  })

  it('keep the mark on its note when a new listing moves its row', async () => {
    const { fake, drawer, instance, rows, arrow, marked, status } = await started(notes)
    const onScreenOnce = () => drawer.emit({ topic: 'view.shown', instance: instance(), width: 200, height: 400 })
    await until(() => rows().length === 3 && status() === null)
    arrow('down')
    await until(() => marked() === 'beta')
    await fake.luoshu.write('aa.md', '')
    // Listed again with no hiding, which puts the mark back: the first time a view comes on screen
    onScreenOnce()
    await until(() => rows().length === 4 && status() === null)
    expect(marked()).toBe('beta')
  })
})

describe('the marked row', () => {
  it('has a background of its own and not the ring of a focused row, hovered too', async () => {
    const { listOf, rows } = await started({ 'x/a.md': '', 'x/b.md': '' })
    await until(() => rows().length === 2)
    const [first, second] = listOf()!.rows as [UiNode, UiNode]
    const selected = { 'background-color': 'var(--hetu-color-selection)' }
    expect(first.style).toMatchObject(selected)
    expect(first.style?.outline).toBeUndefined()
    expect(first.hover).toEqual(selected)
    expect(second.style?.['background-color']).toBeUndefined()
    expect(second.hover).not.toEqual(selected)
    const folderColor = (row: UiNode) => (row as { children: UiNode[] }).children[1]!.style?.color
    expect([folderColor(first), folderColor(second)]).toEqual(['var(--hetu-color-fg)', 'var(--hetu-color-muted)'])
    expect([first.focus?.outline, second.focus?.outline]).toEqual([expect.any(String), expect.any(String)])
  })

  // An arrow changes neither the text nor the listing
  it('is moved by an arrow with nothing ranked again', async () => {
    const { rows, arrow, into, marked } = await started({ 'a.md': '', 'ab.md': '', 'abc.md': '' })
    const ranked = vi.mocked(rankPaths)
    await until(() => rows().length === 3)
    into('a')
    await until(() => marked() === 'a')
    await tick(30)
    const before = ranked.mock.calls.length
    arrow('down')
    await until(() => marked() === 'ab')
    arrow('down')
    await until(() => marked() === 'abc')
    arrow('up')
    await until(() => marked() === 'ab')
    expect(ranked.mock.calls.length).toBe(before)
    into('ab')
    await until(() => marked() === 'ab' && rows().length === 2)
    expect(ranked.mock.calls.length).toBe(before + 1)
  })
})

// hetu scrolls no list to its top by itself, and a new node is at its top
describe('the list', () => {
  it('is a new one after each emptying, and the same one as the human types and moves the mark', async () => {
    const { drawer, listOf, rows, into, arrow, marked } = await started({ 'a.md': '', 'ab.md': '' })
    await until(() => rows().length === 2)
    const seen = [listOf()!.id]
    for (let at = 0; at < 2; at++) {
      drawer.shortcut('Mod-p')
      into('a')
      arrow('down')
      await until(() => marked() === 'ab')
      expect(listOf()!.id).toBe(seen.at(-1))
      expect(drawer.escape()).toBe(true)
      await until(() => marked() === 'a')
      await tick(30)
      seen.push(listOf()!.id)
    }
    expect(new Set(seen).size).toBe(3)
  })
})

// Enter leaves the view on screen, and hetu tells a view on screen nothing at the next Ctrl+P
// Each waits out the gap after a listing several times
describe('typing in a view left on screen', { timeout: 20_000 }, () => {
  // Date.now moved on by what a test passes, put back after each
  const realNow = Date.now.bind(Date)
  let restore = () => {}
  afterEach(() => restore())
  const clock = () => {
    let ahead = 0
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead)
    restore = () => spy.mockRestore()
    return (ms: number) => { ahead += ms }
  }
  const idle = () => tick(GAP_MS + 100)

  it('lists the notes again at the first input after Enter, once', async () => {
    const hold = held()
    // The view the layout opened lists again the first time it is shown, so the third listing is the one held
    const { made, listing } = listings([undefined, undefined, hold.until])
    const { fake, drawer, rows, status, into, enter } = await started({ 'a.md': '' }, listing)
    await until(() => rows().length === 1 && status() === null)
    await idle()
    drawer.shortcut('Mod-p')
    await until(() => made.calls === 2 && status() === null)
    await idle()
    expect(enter()).not.toBeNull()
    await fake.luoshu.write('anew.md', '')
    await idle()
    expect(made.calls).toBe(2)
    drawer.shortcut('Mod-p')
    into('a')
    await until(() => made.calls === 3)
    // The old rows stay up meanwhile
    expect(rows().map(row => row.name)).toEqual(['a'])
    // Added to, not typed anew, which would ask once more
    for (const text of ['an', 'ane']) into(text)
    hold.release()
    await until(() => status() === null && rows().map(row => row.name).join() === 'anew')
    await idle()
    expect(made.calls).toBe(3)
  })

  // The fake drawer's press opens the note and tells no click, which hetu does tell
  it.each(['the name', 'the rest of the row'])('lists the notes again at the first input after a click on %s, once', async part => {
    const { made, listing } = listings([])
    const { fake, drawer, instance, listOf, rows, status, into } = await started({ 'a.md': '' }, listing)
    await until(() => rows().length === 1 && status() === null)
    await idle()
    // hetu tells a button's click always, a box's only when it asks
    expect((listOf()!.rows[0] as { click?: boolean }).click).toBe(true)
    drawer.emit({ topic: 'view.event', instance: instance(), node: part === 'the name' ? rows()[0]!.id : rows()[0]!.box, type: 'click' })
    await fake.luoshu.write('new.md', '')
    await idle()
    expect(made.calls).toBe(1)
    into('new')
    await until(() => status() === null && rows().map(row => row.name).join() === 'new')
    await idle()
    into('ne')
    await idle()
    expect(made.calls).toBe(2)
  })

  // A search that opened nothing, a note made elsewhere, then Ctrl+P on the view still on screen
  it.each([
    ['one letter of it', 'old', 'o'], ['another letter', 'o', 'n'], ['another text', 'old', 'new'],
  ])('lists the notes again when the text is typed anew as %s', async (_, before, now) => {
    const { made, listing } = listings([])
    const { rows, status, into } = await started({ 'a.md': '' }, listing)
    await until(() => rows().length === 1 && status() === null)
    await idle()
    into(before)
    await idle()
    expect(made.calls).toBe(1)
    into(now)
    await idle()
    expect(made.calls).toBe(2)
  })

  it('lists nothing again for a character typed or deleted at the start, in the middle or at the end', async () => {
    const { made, listing } = listings([])
    const { rows, status, into } = await started({ 'a.md': '' }, listing)
    await until(() => rows().length === 1 && status() === null)
    await idle()
    for (const text of ['m', 'me', 'met', 'meet', 'ameet', 'meet', 'met', 'me', 'm']) into(text)
    await idle()
    expect(made.calls).toBe(1)
  })

  // Emptied by a key, as after a Ctrl+P that selected the text
  it('lists the notes again at the first letter once the box was emptied, not as it is', async () => {
    const { made, listing } = listings([])
    const { rows, status, into } = await started({ 'a.md': '' }, listing)
    await until(() => rows().length === 1 && status() === null)
    await idle()
    into('o')
    into('')
    await idle()
    expect(made.calls).toBe(1)
    for (const text of ['n', 'ne']) into(text)
    await idle()
    expect(made.calls).toBe(2)
  })

  it('asks for no listing beside one running when an input method puts its word in place of the letters', async () => {
    const hold = held()
    const { made, listing } = listings([undefined, hold.until])
    const { rows, status, into, reopen } = await started({ 'a.md': '' }, listing)
    await until(() => rows().length === 1 && status() === null)
    await idle()
    reopen()
    await until(() => made.calls === 2)
    for (const text of ['h', 'hu', 'hui', '会']) into(text)
    hold.release()
    await until(() => status() !== 'Listing notes')
    await idle()
    expect(made.calls).toBe(2)
  })

  it('counts STALE_MS from the end of a listing, however long it took', async () => {
    const pass = clock()
    const hold = held()
    const { made, listing } = listings([hold.until])
    const { rows, status, into } = await started({ 'a.md': '' }, listing)
    await until(() => made.calls === 1)
    pass(STALE_MS + 1)
    hold.release()
    await until(() => rows().length === 1 && status() === null)
    await idle()
    into('a')
    await idle()
    expect(made.calls).toBe(1)
  })

  it('lists again at an input once the last listing ended more than STALE_MS ago', async () => {
    const pass = clock()
    const { made, listing } = listings([])
    const { fake, rows, status, into } = await started({ 'a.md': '' }, listing)
    await until(() => rows().length === 1 && status() === null)
    await idle()
    await fake.luoshu.write('b.md', '')
    pass(STALE_MS - 5000)
    into('b')
    await idle()
    expect(made.calls).toBe(1)
    pass(5001)
    into('b ')
    await until(() => status() === null && rows().map(row => row.name).join() === 'b')
    expect(made.calls).toBe(2)
    await idle()
    into('b')
    await idle()
    expect(made.calls).toBe(2)
  })

  it('asks for no other listing while one runs, however old the last one', async () => {
    const pass = clock()
    const hold = held()
    const { made, listing } = listings([undefined, hold.until])
    const { rows, status, into } = await started({ 'a.md': '' }, listing)
    await until(() => rows().length === 1 && status() === null)
    await idle()
    pass(STALE_MS + 1)
    into('a')
    await until(() => made.calls === 2)
    into('a ')
    into('a')
    await tick(50)
    hold.release()
    await until(() => status() === null)
    await idle()
    expect(made.calls).toBe(2)
  })
})

describe('Esc', () => {
  it('leaves the box empty and the mark on the first row, for the next Ctrl+P', async () => {
    const { drawer, rows, into, arrow, marked, enter, enterOf, submitted } = await started({ 'a.md': '', 'ab.md': '', 'b.md': '' })
    await until(() => rows().length === 3)
    drawer.shortcut('Mod-p')
    into('b')
    await until(() => rows().length === 2)
    arrow('down')
    await until(() => marked() === 'ab')
    expect(drawer.escape()).toBe(true)
    await until(() => rows().length === 3)
    expect([marked(), enterOf()!.typed]).toEqual(['a', ''])
    drawer.shortcut('Mod-p')
    enter()
    await until(() => submitted.length === 1)
    expect(submitted).toEqual([''])
  })

  // hetu holds an input until it knows the plugin's reach and sends view.hidden at once, so a letter typed right before
  // Esc can come after it
  it('takes no letter that comes after its view was hidden', async () => {
    const { drawer, rows, type, marked, enterOf } = await started({ 'a.md': '', 'b.md': '' })
    await until(() => rows().length === 2)
    drawer.shortcut('Mod-p')
    expect(drawer.escape()).toBe(true)
    type('b')
    drawer.shortcut('Mod-p')
    await tick(50)
    expect([rows().map(row => row.name), marked(), enterOf()!.typed]).toEqual([['a', 'b'], 'a', ''])
    // The first letter of the view shown again is taken
    type('b')
    await until(() => rows().length === 1)
    expect(enterOf()!.typed).toBe('b')
  })

  // With no letter taken before Esc, the drawn value doesn't change at view.hidden, so the box still holds what was typed
  it('empties a box whose letters all come after its view was hidden', async () => {
    const { drawer, rows, into, enter, enterOf, submitted } = await started({ 'a.md': '', 'b.md': '' })
    await until(() => rows().length === 2)
    drawer.shortcut('Mod-p')
    expect(drawer.escape()).toBe(true)
    into('b')
    drawer.shortcut('Mod-p')
    await tick(50)
    enter()
    await until(() => submitted.length === 1)
    expect([submitted, rows().map(row => row.name), enterOf()!.typed]).toEqual([[''], ['a', 'b'], ''])
  })

  it('moves no mark for an arrow that comes after its view was hidden', async () => {
    const { drawer, rows, marked, arrow } = await started({ 'a.md': '', 'b.md': '' })
    await until(() => rows().length === 2)
    drawer.shortcut('Mod-p')
    expect(drawer.escape()).toBe(true)
    arrow('down')
    drawer.shortcut('Mod-p')
    await tick(50)
    expect(marked()).toBe('a')
    // An arrow in the view shown again is taken
    arrow('down')
    await until(() => marked() === 'b')
  })

  it('leaves nothing typed for a view hetu opens afterwards', async () => {
    const { drawer, ctx, instance, rows, type } = await started({ 'a.md': '', 'b.md': '' })
    await until(() => rows().length === 2)
    type('a')
    await until(() => rows().length === 1)
    const opened = await ctx.ui.views.open('open')
    drawer.emit({ topic: 'view.opened', instance: opened, view: 'open' })
    await until(() => instance() === opened && drawer.tree(opened) !== null && rows().length === 2)
  })
})

describe('listing while the view is used', () => {
  it('says it is listing from the first draw, before any page came', async () => {
    const hold = held()
    const { status, rows } = await started({ 'a.md': '' }, listings([hold.until]).listing)
    await until(() => status() === 'Listing notes')
    expect(rows()).toEqual([])
    hold.release()
    await until(() => rows().length === 1 && status() === null)
  })

  it('draws a view shown again during a listing and lists once more after it, one at a time', async () => {
    const hold = held()
    const { made, listing } = listings([hold.until])
    const { fake, rows, status, reopen } = await started({ 'a.md': '' }, listing)
    await until(() => made.listed === 1)
    await fake.luoshu.write('b.md', '')
    reopen()
    expect(status()).toBe('Listing notes')
    reopen()
    await tick(50)
    expect(made.calls).toBe(1)
    hold.release()
    await until(() => rows().length === 2 && status() === null)
    expect(made.calls).toBe(2)
  })

  it('lists no more once every view is closed', async () => {
    const hold = held()
    const { made, listing } = listings([hold.until])
    const { drawer, instance, reopen } = await started({ 'a.md': '' }, listing)
    reopen()
    drawer.emit({ topic: 'view.closed', instance: instance() })
    hold.release()
    await tick(GAP_MS + 300)
    expect(made.calls).toBe(1)
  })

  it('keeps the old rows until the new listing is whole', async () => {
    const hold = held()
    let again = false
    const { rows, status, reopen } = await started({ 'a.md': '', 'b.md': '' }, async (list, args) => {
      if (!again) return list(args)
      // Now two pages of one note, the last one held
      if (args.after === undefined) return { paths: ['c.md'], next: 'c.md' }
      await hold.until
      return { paths: ['d.md'], next: null }
    })
    await until(() => rows().length === 2 && status() === null)
    again = true
    reopen()
    await until(() => status() === 'Listing notes')
    await tick(GAP_MS + 100)
    expect(rows().map(row => row.name)).toEqual(['a', 'b'])
    hold.release()
    await until(() => status() === null && rows().map(row => row.name).join() === 'c,d')
  })

  it('keeps the old rows when the new listing is cut short, saying so', async () => {
    let again = false
    const { rows, status, reopen } = await started({ 'a.md': '', 'b.md': '' }, async (list, args) => {
      if (!again) return list(args)
      if (args.after !== undefined) throw new Refused('unavailable' as never, 'luoshu.list')
      return { paths: ['c.md'], next: 'c.md' }
    })
    await until(() => rows().length === 2 && status() === null)
    again = true
    reopen()
    await until(() => status() === 'Not every note could be listed: unavailable')
    expect(rows().map(row => row.name)).toEqual(['a', 'b'])
  })
})

// hetu tells view.hidden when the view leaves the screen, as when another tab of its column is picked, and view.shown
// when it comes on screen or changes size
describe('a view shown', () => {
  const onScreen = (drawer: FakeDrawer, instance: string) => drawer.emit({ topic: 'view.shown', instance, width: 200, height: 400 })
  const offScreen = (drawer: FakeDrawer, instance: string) => drawer.emit({ topic: 'view.hidden', instance })
  const idle = () => tick(GAP_MS + 100)

  it('lists again after it was hidden, what was typed gone and the old rows up meanwhile', async () => {
    const hold = held()
    const { made, listing } = listings([undefined, undefined, hold.until])
    const { fake, drawer, instance, rows, status, type } = await started({ 'a.md': '', 'b.md': '' }, listing)
    await until(() => rows().length === 2 && status() === null)
    onScreen(drawer, instance())
    await idle()
    type('a')
    await until(() => rows().length === 1)
    offScreen(drawer, instance())
    await idle()
    const calls = made.calls
    await fake.luoshu.write('ab.md', '')
    onScreen(drawer, instance())
    await until(() => made.calls === calls + 1)
    expect(rows().map(row => row.name)).toEqual(['a', 'b'])
    hold.release()
    await until(() => status() === null && rows().map(row => row.name).join() === 'a,ab,b')
  })

  // A tab not picked since it opened was never on screen, so hetu told no view.hidden of it
  it('lists again the first time, and not when it only changes size', async () => {
    const { made, listing } = listings([])
    const { fake, drawer, instance, rows, status } = await started({ 'a.md': '' }, listing)
    await until(() => rows().length === 1 && status() === null)
    await idle()
    await fake.luoshu.write('b.md', '')
    onScreen(drawer, instance())
    await until(() => rows().length === 2)
    await idle()
    onScreen(drawer, instance())
    await idle()
    expect(made.calls).toBe(2)
  })

  it('asks for no second listing when first shown while its own runs', async () => {
    const hold = held()
    const { made, listing } = listings([hold.until])
    const { drawer, instance, rows, status, reopen } = await started({ 'a.md': '' }, listing)
    onScreen(drawer, instance())
    hold.release()
    await until(() => rows().length === 1 && status() === null)
    await idle()
    expect(made.calls).toBe(1)
    onScreen(drawer, instance())
    await idle()
    expect(made.calls).toBe(1)
  })
})

describe('the status while a listing is owed', () => {
  it('says it is listing, never that no name matches, while the wait after a listing holds the next one', async () => {
    const { fake, rows, status, type, reopen } = await started({ 'a.md': '' })
    await until(() => rows().length === 1 && status() === null)
    await fake.luoshu.write('b.md', '')
    reopen()
    type('b')
    await until(() => rows().length === 0)
    expect(status()).toBe('Listing notes')
    await until(() => status() === null && rows().map(row => row.name).join() === 'b')
  })

  it('stops saying it is listing when the listing throws', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { status } = await started({ 'a.md': '' }, async () => { throw new Error('a bug') })
      await until(() => logged.mock.calls.length === 1)
      await until(() => status() === null, 500)
    } finally {
      logged.mockRestore()
    }
  })
})

describe('listing names', () => {
  const pages = (names: string[], refusals: Record<string, string[]> = {}) => {
    const asked: (string | undefined)[] = []
    const list = async ({ after }: { after?: string }) => {
      asked.push(after)
      const code = refusals[after ?? '']?.shift()
      if (code !== undefined) throw new Refused(code as never, 'luoshu.list')
      const from = after === undefined ? 0 : names.indexOf(after) + 1
      const paths = names.slice(from, from + 2)
      return { paths, next: from + 2 < names.length ? paths.at(-1)! : null }
    }
    return { list, asked }
  }

  it('asks for a throttled page again a second later, and ends at any other refusal with what it listed', async () => {
    const waited: number[] = []
    const wait = async (ms: number) => { waited.push(ms) }
    const abc = ['a.md', 'b.md', 'c.md']
    const throttled = pages(abc, { 'b.md': ['throttled'] })
    expect(await listPaths(throttled.list, wait)).toMatchObject({ paths: abc, refused: null })
    expect(waited).toEqual([RETRY_MS])
    expect(await listPaths(pages(abc, { 'b.md': ['unavailable'] }).list, wait)).toMatchObject({ paths: ['a.md', 'b.md'], refused: 'unavailable' })
    const stuck = pages(abc, { 'b.md': Array(1000).fill('throttled') })
    expect((await listPaths(stuck.list, wait)).refused).toBe('throttled')
    expect(waited.slice(1).reduce((sum, ms) => sum + ms, 0)).toBe(WAIT_MS)
  })

  it('lists every page, however many', async () => {
    const many = Array.from({ length: 64 }, (_, at) => `n${String(at).padStart(4, '0')}.md`)
    expect(await listPaths(pages(many).list)).toMatchObject({ paths: many, refused: null })
  })
})

describe('ranking', () => {
  const found = (names: string[], query: string) => rankPaths(names, query, 10)

  it('puts the whole text in the name first, then its letters in order there, then the same two through the path', () => {
    const names = ['meeting/agenda.md', 'm-x/e-e.md', 'x/m-e-e.md', 'Meeting with the design team.md', 'projects/Home lab network.md']
    expect(found(names, 'mee')).toEqual(['Meeting with the design team.md', 'x/m-e-e.md', 'projects/Home lab network.md', 'meeting/agenda.md', 'm-x/e-e.md'])
    expect(found(names, 'MEE ')).toEqual(found(names, 'mee'))
  })

  it('breaks a tie by the shorter name, then by path order', () => {
    expect(found(['z/plan.md', 'b/plans.md', 'a/the plan.md', 'a/plan.md'], 'plan')).toEqual(['a/plan.md', 'z/plan.md', 'b/plans.md', 'a/the plan.md'])
  })

  // Else every note would match "md" by its name
  it('leaves .md out of a note\'s name, and out of its path but for a text with a dot', () => {
    expect(found(['a.md', 'b/md.md', 'c.png'], 'md')).toEqual(['b/md.md'])
    expect(found(['x/plan.md', 'plan.mdx'], 'plan.md')).toEqual(['plan.mdx', 'x/plan.md'])
  })

  it('takes no letter of .md for one of a text whose letters are in order in the path', () => {
    expect(found(['b/old.md', 'b/ol.md', 'bold/x.md'], 'bod')).toEqual(['bold/x.md', 'b/old.md'])
  })

  it('keeps name order for an empty query, at most max', () => {
    expect(rankPaths(['b', 'a', 'c'], ' ', 2)).toEqual(['b', 'a'])
  })
})
