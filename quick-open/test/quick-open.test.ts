import path from 'node:path'
import { definePlugin, type PluginContext, Refused, type UiNode } from '@hetu/sdk'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rankPaths, type Lister, listPaths, type Page, RETRY_MS, WAIT_MS } from '../src/notes.ts'
import { GAP_MS } from '../../shared/refresh.ts'
import quickOpen, { OPEN_KEY } from '../src/worker.ts'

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
  await fake.start(definePlugin({
    start(given) {
      ctx = given
      const bind = vi.spyOn(given.ui.views, 'bind')
      if (listing !== undefined) {
        const list = given.luoshu.list.bind(given.luoshu)
        vi.spyOn(given.luoshu, 'list').mockImplementation(args => listing(list, args ?? {}))
      }
      void quickOpen.spec.start(given)
      bound = bind.mock.calls.flatMap(call => call[0])
    },
  }))
  await until(() => drawer.instances().length === 1 && drawer.tree(drawer.instances()[0]!.instance) !== null)
  const instance = () => drawer.instances().at(-1)!.instance
  // Each row is a box holding the name's button and, below the top folder, the folder's text
  const rows = (): Row[] => {
    const list = nodes(drawer.tree(instance())).find(node => node.id === 'rows') as (UiNode & { rows: UiNode[] }) | undefined
    return (list?.rows ?? []).map(box => {
      const [button, folder] = (box as { children: UiNode[] }).children as [UiNode & { text: string }, (UiNode & { text: string })?]
      expect([box.kind, button.kind, folder?.kind ?? 'text']).toEqual(['box', 'button', 'text'])
      return { box: box.id, id: button.id, folderId: folder?.id ?? null, name: button.text, folder: folder?.text ?? null, drags: [box.drag, button.drag] }
    })
  }
  const type = (value: string) => drawer.emit({ topic: 'view.event', instance: instance(), node: 'filter', type: 'input', value })
  const status = () => (nodes(drawer.tree(instance())).find(node => node.id === 'status') as { text: string } | undefined)?.text ?? null
  const close = async () => {
    drawer.emit({ topic: 'view.command', instance: instance(), command: 'close' })
    await until(() => drawer.instances().length === 0)
  }
  // Mod-p, then its fresh view open and drawn
  const modP = async () => {
    const before = drawer.instances().at(-1)?.instance
    drawer.command('show')
    await until(() => drawer.instances().length === 1 && instance() !== before && drawer.tree(instance()) !== null, 1000)
  }
  return { fake, drawer, ctx, bound, instance, rows, type, status, close, modP }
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
    const { drawer, instance, rows, type } = await started({ 'x/alpha.md': '', 'x/beta.md': '', 'x/gamma.md': '' })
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
    await until(() => rows().length === 0)
    expect(nodes(drawer.tree(instance())).find(node => node.id === 'status')).toMatchObject({ text: 'No note name matches' })
  })

  it('draws the marks that reorder a name or a folder as U+FFFD, the payload keeping the path', async () => {
    const path = 'a\u202eb/c\u2066d.md'
    const { rows } = await started({ [path]: '' })
    await until(() => rows().length === 1)
    expect(rows()[0]).toMatchObject({ name: 'c\ufffdd', folder: 'a\ufffdb' })
    expect(rows()[0]!.drags[1]).toEqual({ type: 'note', value: path })
  })

  // It never reads a note and never opens one itself: the drawer opens the row's note as the human's
  it('asks for luoshu.list alone, with its view and its key', async () => {
    const { readFile } = await import('node:fs/promises')
    expect(JSON.parse(await readFile(manifest, 'utf8')).capabilities).toEqual([
      { type: 'luoshu.list', paths: ['**'] }, { type: 'ui.view' }, { type: 'ui.command' },
    ])
  })
})

describe('Ctrl+P', () => {
  it('binds Mod-p and on it opens a fresh view in place of the one open, listing the notes again', async () => {
    const { fake, drawer, rows } = await started({ 'a.md': '' })
    await until(() => rows().length === 1)
    const first = drawer.instances()[0]!.instance
    const luoshu = (fake as unknown as { memory: { notes: Map<string, string> } }).memory
    luoshu.notes.set('b.md', '')
    expect(drawer.command('show')).toBe(true)
    await until(() => drawer.instances().length === 1 && drawer.instances()[0]!.instance !== first)
    await until(() => rows().length === 2)
    expect(OPEN_KEY).toBe('Mod-p')
  })
})

describe('Esc', () => {
  // The drawer sends a view's bound key from any node of it, the input or a row
  it('is bound in the view and closes the view it was pressed in', async () => {
    const { drawer, bound, instance, rows } = await started({ 'a.md': '' })
    await until(() => rows().length === 1)
    expect(bound).toEqual([{ key: 'Escape', command: 'close' }])
    drawer.emit({ topic: 'view.command', instance: 'v999', command: 'close' })
    await tick(30)
    expect(drawer.instances()).toHaveLength(1)
    drawer.emit({ topic: 'view.command', instance: instance(), command: 'close' })
    await until(() => drawer.instances().length === 0)
  })

  it('leaves nothing typed for a view the layout opens afterwards, whose input is empty', async () => {
    const { drawer, ctx, instance, rows, type } = await started({ 'a.md': '', 'b.md': '' })
    await until(() => rows().length === 2)
    type('a')
    await until(() => rows().length === 1)
    drawer.emit({ topic: 'view.command', instance: instance(), command: 'close' })
    await until(() => drawer.instances().length === 0)
    const opened = await ctx.ui.views.open('open')
    drawer.emit({ topic: 'view.opened', instance: opened, view: 'open' })
    await until(() => drawer.tree(opened) !== null && rows().length > 0)
    await tick(50)
    expect(rows()).toHaveLength(2)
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

  it('opens a view on Mod-p while a listing runs', async () => {
    const hold = held()
    const { close, modP } = await started({ 'a.md': '' }, listings([hold.until]).listing)
    await modP()
    await close()
    await modP()
    hold.release()
  })

  it('draws a view opened during a listing at once and lists once more after it, one at a time', async () => {
    const hold = held()
    const { made, listing } = listings([hold.until])
    const { fake, rows, status, modP } = await started({ 'a.md': '' }, listing)
    await until(() => made.listed === 1)
    await fake.luoshu.write('b.md', '')
    await modP()
    expect(status()).toBe('Listing notes')
    await modP()
    await tick(50)
    expect(made.calls).toBe(1)
    hold.release()
    await until(() => rows().length === 2 && status() === null)
    expect(made.calls).toBe(2)
  })

  it('lists no more once every view is closed', async () => {
    const hold = held()
    const { made, listing } = listings([hold.until])
    const { close, modP } = await started({ 'a.md': '' }, listing)
    await modP()
    await close()
    hold.release()
    await tick(GAP_MS + 300)
    expect(made.calls).toBe(1)
  })

  // hetu tells view.opened of a view a plugin opens too, which the fake drawer doesn't
  it('lists once for a view Mod-p opened that hetu also tells it opened', async () => {
    const { made, listing } = listings([])
    const { drawer, instance, rows, status, modP } = await started({ 'a.md': '' }, listing)
    await until(() => rows().length === 1 && status() === null)
    await tick(GAP_MS + 100)
    await modP()
    drawer.emit({ topic: 'view.opened', instance: instance(), view: 'open' })
    await tick(GAP_MS + 300)
    expect(made.calls).toBe(2)
    expect(rows()).toHaveLength(1)
  })

  it('keeps the old rows until the new listing is whole', async () => {
    const hold = held()
    let again = false
    const { rows, status, modP } = await started({ 'a.md': '', 'b.md': '' }, async (list, args) => {
      if (!again) return list(args)
      // Now two pages of one note, the last one held
      if (args.after === undefined) return { paths: ['c.md'], next: 'c.md' }
      await hold.until
      return { paths: ['d.md'], next: null }
    })
    await until(() => rows().length === 2 && status() === null)
    again = true
    await modP()
    await until(() => status() === 'Listing notes')
    await tick(GAP_MS + 100)
    expect(rows().map(row => row.name)).toEqual(['a', 'b'])
    hold.release()
    await until(() => status() === null && rows().map(row => row.name).join() === 'c,d')
  })

  it('keeps the old rows when the new listing is cut short, saying so', async () => {
    let again = false
    const { rows, status, modP } = await started({ 'a.md': '', 'b.md': '' }, async (list, args) => {
      if (!again) return list(args)
      if (args.after !== undefined) throw new Refused('unavailable' as never, 'luoshu.list')
      return { paths: ['c.md'], next: 'c.md' }
    })
    await until(() => rows().length === 2 && status() === null)
    again = true
    await modP()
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

  it('lists again after it was hidden, keeping the rows meanwhile and what was typed', async () => {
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
    expect(rows().map(row => row.name)).toEqual(['a'])
    hold.release()
    await until(() => status() === null && rows().map(row => row.name).join() === 'a,ab')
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

  it('asks for no second listing when first shown while its own runs, or when Mod-p opened it', async () => {
    const hold = held()
    const { made, listing } = listings([hold.until])
    const { drawer, instance, rows, status, modP } = await started({ 'a.md': '' }, listing)
    onScreen(drawer, instance())
    hold.release()
    await until(() => rows().length === 1 && status() === null)
    await idle()
    expect(made.calls).toBe(1)
    await modP()
    await until(() => made.calls === 2 && status() === null)
    await idle()
    onScreen(drawer, instance())
    await idle()
    expect(made.calls).toBe(2)
  })
})

describe('the status while a listing is owed', () => {
  it('says it is listing, never that no name matches, while the wait after a listing holds the next one', async () => {
    const { fake, rows, status, type, modP } = await started({ 'a.md': '' })
    await until(() => rows().length === 1 && status() === null)
    await fake.luoshu.write('b.md', '')
    await modP()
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

describe('Ctrl+P twice at once', () => {
  // The second Mod-p could drop the view the first had just opened, leaving it never drawn nor closed
  it('leaves one view, drawn', async () => {
    const { drawer, rows } = await started({ 'a.md': '' })
    await until(() => rows().length === 1)
    drawer.command('show')
    drawer.command('show')
    await until(() => drawer.instances().length === 1 && rows().length === 1)
    await tick(50)
    expect(drawer.instances()).toHaveLength(1)
    expect(drawer.tree(drawer.instances()[0]!.instance)).not.toBeNull()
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
  it('leaves .md out of a note\'s name, keeping it in the path', () => {
    expect(found(['a.md', 'b/md.md', 'c.png'], 'md')).toEqual(['b/md.md', 'a.md'])
    expect(found(['x/plan.md', 'plan.mdx'], 'plan.md')).toEqual(['plan.mdx', 'x/plan.md'])
  })

  it('keeps name order for an empty query, at most max', () => {
    expect(rankPaths(['b', 'a', 'c'], ' ', 2)).toEqual(['b', 'a'])
  })
})
