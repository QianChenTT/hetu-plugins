import path from 'node:path'
import { Refused, type UiNode } from '@hetu/sdk'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { filterNames, listNames, PAGES, RETRY_MS, WAIT_MS } from '../src/notes.ts'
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

async function started(notes: Record<string, string>) {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer, notes })
  cores.push(fake)
  await fake.start(quickOpen)
  await until(() => drawer.instances().length === 1 && drawer.tree(drawer.instances()[0]!.instance) !== null)
  const instance = () => drawer.instances().at(-1)!.instance
  const rows = () => nodes(drawer.tree(instance())).filter(node => node.kind === 'button') as (UiNode & { text: string, drag?: { type: string, value: string } })[]
  return { fake, drawer, instance, rows }
}

describe('the view', () => {
  it('lists every note by name, each row carrying its note for the human to open', async () => {
    const { rows } = await started({ 'b.md': 'b', 'notes/a.md': 'a' })
    await until(() => rows().length === 2)
    expect(rows().map(row => [row.text, row.drag])).toEqual([
      ['b.md', { type: 'note', value: 'b.md' }],
      ['notes/a.md', { type: 'note', value: 'notes/a.md' }],
    ])
  })

  it('filters the rows as the human types, keeping a row\'s node id with its note', async () => {
    const { drawer, instance, rows } = await started({ 'alpha.md': '', 'beta.md': '', 'gamma.md': '' })
    await until(() => rows().length === 3)
    // The input is never drawn with what was typed, so a late draw can't put it back
    const filter = () => nodes(drawer.tree(instance())).find(node => node.id === 'filter') as { value?: string }
    const beta = rows().find(row => row.text === 'beta.md')!.id
    drawer.emit({ topic: 'view.event', instance: instance(), node: 'filter', type: 'input', value: 'eta' })
    await until(() => rows().length === 1)
    expect(rows()[0]).toMatchObject({ id: beta, text: 'beta.md' })
    expect(filter().value).toBe('')
    drawer.emit({ topic: 'view.event', instance: instance(), node: 'filter', type: 'input', value: 'zz' })
    await until(() => rows().length === 0)
    expect(nodes(drawer.tree(instance())).find(node => node.id === 'status')).toMatchObject({ text: 'No note name matches' })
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
    const throttled = pages(['a', 'b', 'c'], { b: ['throttled'] })
    expect(await listNames(throttled.list, wait)).toEqual({ names: ['a', 'b', 'c'], cut: false, refused: null })
    expect(waited).toEqual([RETRY_MS])
    expect(await listNames(pages(['a', 'b', 'c'], { b: ['unavailable'] }).list, wait)).toEqual({ names: ['a', 'b'], cut: false, refused: 'unavailable' })
    const stuck = pages(['a', 'b', 'c'], { b: Array(1000).fill('throttled') })
    expect((await listNames(stuck.list, wait)).refused).toBe('throttled')
    expect(waited.slice(1).reduce((sum, ms) => sum + ms, 0)).toBe(WAIT_MS)
  })

  it('stops after PAGES pages and says the list was cut', async () => {
    const many = Array.from({ length: PAGES * 2 + 4 }, (_, at) => `n${String(at).padStart(4, '0')}`)
    const listed = await listNames(pages(many).list)
    expect(listed.cut).toBe(true)
    expect(listed.names).toHaveLength(PAGES * 2)
  })

  it('ranks a whole match first, then letters in order, by where they start', () => {
    expect(filterNames(['xbeta.md', 'beta.md', 'b-e-t-a.md', 'alpha.md'], 'beta', 10)).toEqual(['beta.md', 'xbeta.md', 'b-e-t-a.md'])
    expect(filterNames(['b', 'a', 'c'], ' ', 2)).toEqual(['b', 'a'])
  })
})
