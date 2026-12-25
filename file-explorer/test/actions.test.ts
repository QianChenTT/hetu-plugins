import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { definePlugin, type PluginContext } from '@hetu/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { OPEN_GRACE_MS } from '../../hetu/core/api/ui-limits.ts'
import { Explorer } from '../src/explorer.ts'
import { deleteWords, keyOf } from '../src/frame/pane.ts'
import { click, close, core, manifest, type Mounted, QUICK_MS, row, rows, runOf, same, started, tick, until } from './helpers.ts'

afterEach(close)

const question = (path: string) => deleteWords(path, false).question
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

// The plugin with every luoshu call it makes written down and hooks run just before a remove or a write goes out
function counted() {
  const calls: string[] = []
  const hooks: { beforeRemove?: () => Promise<void>, beforeWrite?: () => Promise<void> } = {}
  const plugin = definePlugin({
    start: ctx => {
      const luoshu = new Proxy(ctx.luoshu, {
        get: (target, key) => {
          const method = (target as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[key as string]!
          return async (...args: unknown[]) => {
            calls.push(`${String(key)} ${JSON.stringify(args[0])}`)
            if (key === 'remove') await hooks.beforeRemove?.()
            if (key === 'write') await hooks.beforeWrite?.()
            return method(...args)
          }
        },
      })
      return new Explorer(Object.assign(Object.create(ctx) as PluginContext, { luoshu }), QUICK_MS).start()
    },
  })
  return { plugin, calls, hooks }
}

// A name typed in the bar's box and Enter pressed
function name(made: Mounted, typed: string): void {
  made.pane.typed(typed)
  made.pane.submit()
}

function select(made: Mounted, label: string): void {
  made.pane.select(row(made.pane, label))
}

function ask(made: Mounted, label: string): void {
  select(made, label)
  made.pane.asking()
  expect(made.pane.mode.kind).toBe('confirm')
}

const value = (made: Mounted) => (made.pane.mode.kind === 'create' || made.pane.mode.kind === 'rename' ? made.pane.mode.value : undefined)

describe('note rows', () => {
  it('selects a clicked note and opens it through hetu, never through the worker', async () => {
    const made = await started({ 'a.md': 'x', 'b.md': 'y' })
    click(made, 'a')
    expect(made.pane.selected).toBe(row(made.pane, 'a'))
    await tick(30)
    expect(made.drawer.calls).not.toContain('editor.open')
    expect(made.drawer.opened).toEqual([])
  })
})

describe('creating a note', () => {
  it('writes an empty note with no base version, .md added to the name typed, and shows it selected in its folder', async () => {
    const made = await started({ 'a.md': 'x' })
    made.pane.creating()
    name(made, 'ideas/first')
    await until(() => made.fake.luoshu.read('ideas/first.md') === '')
    // The new folder opened to show the note, selected
    await until(() => same(rows(made.pane), ['▾ ideas', 'first', 'a']) && made.pane.mode.kind === 'none')
    expect(made.pane.selected).toBe('note:ideas/first.md')
    await until(() => same(made.fake.stored('storage', 'open'), ['ideas']))
  })

  it('opens the note made in front as the human\'s, on the press that made it', async () => {
    const made = await started({ 'a.md': 'x' })
    made.pane.creating()
    made.frame.pressed()
    made.pane.pressed()
    name(made, 'b')
    await until(() => made.opened.length > 0)
    expect(made.drawer.isHuman(made.opened[0]!)).toBe(true)
    expect(made.drawer.opened).toEqual([])
    expect(made.fake.luoshu.read('b.md')).toBe('')
  })

  // hetu counts a press for OPEN_GRACE_MS, so a write slower than that has the note open behind the one in front
  it('opens a note whose write was slow in the background as the plugin\'s, and none once the human left the frame', async () => {
    const { plugin, hooks } = counted()
    hooks.beforeWrite = async () => void await tick(OPEN_GRACE_MS + 50)
    const made = await started({ 'a.md': 'x' }, core({ notes: { 'a.md': 'x' } }), plugin)
    const create = (typed: string) => {
      made.pane.creating()
      made.frame.pressed()
      made.pane.pressed()
      name(made, typed)
    }
    create('b')
    await until(() => made.drawer.opened.length > 0)
    expect(made.opened).toEqual([null])
    expect(made.drawer.opened).toEqual(['b.md'])
    expect(made.pane.selected).toBe('note:b.md')
    create('c')
    made.pane.left()
    await until(() => made.pane.selected === 'note:c.md')
    await tick(100)
    expect(made.drawer.opened).toEqual(['b.md'])
    expect(made.opened).toHaveLength(1)
    expect(made.drawer.calls).not.toContain('editor.open')
  })

  it('says a name is taken and leaves that note and the name box as they were', async () => {
    const made = await started({ 'a.md': 'x' })
    made.pane.creating()
    name(made, 'a.md')
    await until(() => made.pane.boxLine === 'That name is taken')
    expect(made.fake.luoshu.read('a.md')).toBe('x')
    expect(value(made)).toBe('a.md')
  })

  it('shows a create into a dot folder, which the contract refuses before any grant, as a line', async () => {
    const made = await started({ 'a.md': 'x' })
    made.pane.creating()
    name(made, '.obsidian/plugins/x')
    await until(() => made.pane.boxLine === 'Can’t create .obsidian/plugins/x.md: invalid')
    expect(made.fake.luoshu.read('.obsidian/plugins/x.md')).toBeUndefined()
  })
})

describe('renaming a note', () => {
  it('moves the selected note to the path typed, between folders too, and shows it selected in its folder', async () => {
    const made = await started({ 'a.md': 'x' })
    select(made, 'a')
    made.pane.renaming()
    expect(value(made)).toBe('a')
    name(made, 'b/a2')
    await until(() => made.fake.luoshu.read('b/a2.md') === 'x')
    expect(made.fake.luoshu.read('a.md')).toBeUndefined()
    // The folder it moved into opened to show it, selected
    await until(() => same(rows(made.pane), ['▾ b', 'a2']))
    expect(made.pane.selected).toBe('note:b/a2.md')
  })

  // New note's box holds a folder and no .md, so Rename's holds the note's path as its row names it
  // Enter on the name as it was filled moves nothing, though a note named notes.md.md is filled as notes.md
  it('fills the name box with the path less .md for a note in a folder too and keeps the .md on the move', async () => {
    const made = await started({ 'b/c.md': 'x', 'b/notes.md.md': 'y' })
    click(made, '▸ b')
    await until(() => rows(made.pane).includes('c'))
    select(made, 'c')
    made.pane.renaming()
    expect(value(made)).toBe('b/c')
    name(made, 'b/d')
    await until(() => made.fake.luoshu.read('b/d.md') === 'x' && rows(made.pane).includes('d'))
    select(made, 'notes.md')
    made.pane.renaming()
    expect(value(made)).toBe('b/notes.md')
    name(made, 'b/notes.md')
    await until(() => made.pane.mode.kind === 'none')
    expect(made.pane.status).toBeNull()
    expect(made.fake.luoshu.read('b/notes.md.md')).toBe('y')
    expect(made.fake.luoshu.read('b/notes.md')).toBeUndefined()
  })

  it('says a rename onto a note that exists is taken and shows a rename into a dot folder refused', async () => {
    const made = await started({ 'a.md': 'x', 'b.md': 'y' })
    select(made, 'a')
    made.pane.renaming()
    name(made, 'b.md')
    await until(() => made.pane.boxLine === 'That name is taken')
    name(made, '.github/a.md')
    await until(() => made.pane.boxLine === 'Can’t move a.md to .github/a.md: invalid')
    expect([made.fake.luoshu.read('a.md'), made.fake.luoshu.read('b.md')]).toEqual(['x', 'y'])
  })

  it('renames on F2 and asks before a delete on Delete, both for the selected row', async () => {
    const made = await started({ 'a.md': 'x', 'b.md': 'y' })
    select(made, 'a')
    made.pane.key('F2')
    expect(value(made)).toBe('a')
    made.pane.cancel()
    made.pane.key('Delete')
    expect(made.pane.mode).toEqual({ kind: 'confirm', path: 'a.md' })
  })

  it('keeps a name being typed while the tree changes under it', async () => {
    const made = await started({ 'a.md': 'x', 'b.md': 'y' })
    select(made, 'a')
    made.pane.renaming()
    made.pane.typed('b/a2')
    await made.fake.luoshu.write('d.md', '')
    await until(() => rows(made.pane).includes('d'))
    expect(value(made)).toBe('b/a2')
    made.pane.submit()
    await until(() => made.fake.luoshu.read('b/a2.md') === 'x')
  })
})

describe('deleting a note', () => {
  it('asks in the frame first, then moves the note to the recycle bin and leaves no row selected', async () => {
    const made = await started({ 'a.md': 'x', 'b.md': 'y' })
    ask(made, 'a')
    made.pane.cancel()
    await tick(30)
    expect(made.fake.luoshu.read('a.md')).toBe('x')
    made.pane.asking()
    made.pane.confirm()
    await until(() => made.fake.luoshu.read('a.md') === undefined)
    await until(() => same(rows(made.pane), ['b']) && made.pane.mode.kind === 'none')
    expect(made.pane.selected).toBeNull()
    expect(made.pane.resting).toBe(row(made.pane, 'b'))
  })

  // A dialog a plugin draws must not pass for hetu's trusted window. Two notes of one name in two folders ask two
  // questions
  it('words its question as the frame\'s own and names the note\'s whole path', async () => {
    const made = await started({ 'inbox/todo.md': '', 'work/todo.md': '' })
    click(made, '▸ inbox')
    await until(() => rows(made.pane).includes('▾ inbox'))
    click(made, '▸ work')
    await until(() => same(rows(made.pane), ['▾ inbox', 'todo', '▾ work', 'todo']))
    const asks = (at: number) => {
      made.pane.select(keyOf(made.pane.rows[at]!))
      made.pane.asking()
      const asked = made.pane.mode.kind === 'confirm' ? question(made.pane.mode.path) : null
      made.pane.cancel()
      return asked
    }
    expect([asks(1), asks(3)]).toEqual(['Move inbox/todo.md to the recycle bin?', 'Move work/todo.md to the recycle bin?'])
    expect(question('a.md')).not.toMatch(/confirm|allow|hetu|security/i)
  })

  it('says a refused create beside its box with the path as typed', async () => {
    const own = JSON.parse(readFileSync(manifest, 'utf8')) as { capabilities: { type: string, paths?: string[] }[] }
    const capabilities = own.capabilities.map(item => (item.type === 'luoshu.write' ? { ...item, paths: ['a.md'] } : item))
    const made = await started({ 'a.md': '' }, core({ notes: { 'a.md': '' }, manifest: { ...own, capabilities } }))
    made.pane.creating()
    name(made, 'evil\u202egnp')
    await until(() => made.pane.boxLine === 'Can’t create evil\u202egnp.md: not-granted')
  })

  it('leaves a note that changed between its read and its removal, says so and lists again', async () => {
    const { plugin, hooks } = counted()
    const made = await started({ 'a.md': 'x' }, core({ notes: { 'a.md': 'x' } }), plugin)
    hooks.beforeRemove = () => made.fake.luoshu.write('a.md', 'changed')
    ask(made, 'a')
    made.pane.confirm()
    await until(() => made.pane.status === 'a.md changed since it was read, look again')
    expect(made.fake.luoshu.read('a.md')).toBe('changed')
    expect(rows(made.pane)).toContain('a')
  })
})

describe('what the explorer reads', () => {
  it('reads a note once for each delete, as it asks, twice for a rename, as the box opens and right before the move, and never to list, select or create', async () => {
    const { plugin, calls } = counted()
    const made = await started({ 'a.md': 'x', 'b.md': 'y' }, core({ notes: { 'a.md': 'x', 'b.md': 'y' } }), plugin)
    select(made, 'a')
    made.pane.creating()
    name(made, 'n')
    await until(() => made.fake.luoshu.read('n.md') === '' && rows(made.pane).includes('n'))
    select(made, 'n')
    made.pane.renaming()
    name(made, 'm.md')
    await until(() => rows(made.pane).includes('m'))
    expect(calls.filter(call => /^(read|move)/.test(call))).toEqual(['read {"path":"n.md"}', 'read {"path":"n.md"}', 'move {"from":"n.md","to":"m.md"}'])
    calls.length = 0
    for (const label of ['a', 'm']) {
      ask(made, label)
      made.pane.confirm()
      await until(() => !rows(made.pane).includes(label))
    }
    const reads = calls.flatMap((call, at) => (call.startsWith('read') ? [[call, calls[at + 1]]] : []))
    expect(reads).toEqual([
      ['read {"path":"a.md"}', `remove {"path":"a.md","baseVersion":"${sha('x')}"}`],
      ['read {"path":"m.md"}', `remove {"path":"m.md","baseVersion":"${sha('')}"}`],
    ])
  })

  // The frame closes its question before it asks, and the worker takes one delete of a note at a time from a frame that
  // asks again anyway
  it('reads and removes once for a delete asked three times before the first read answers', async () => {
    const { plugin, calls } = counted()
    const made = await started({ 'a.md': 'x', 'b.md': 'y' }, core({ notes: { 'a.md': 'x', 'b.md': 'y' }, latencyMs: 20 }), plugin)
    const before = calls.length
    made.frame.post({ type: 'question', question: 1, run: runOf(made.frame), path: 'a.md' })
    for (let ask = 1; ask <= 3; ask++) made.frame.post({ type: 'delete', ask, question: 1, path: 'a.md' })
    await until(() => made.fake.luoshu.read('a.md') === undefined && same(rows(made.pane), ['b']))
    await tick(100)
    expect(calls.slice(before).filter(call => !call.startsWith('list'))).toEqual([
      'read {"path":"a.md"}',
      `remove {"path":"a.md","baseVersion":"${sha('x')}"}`,
    ])
    expect(made.pane.status).toBeNull()
  })
})

describe('paths the frame names', () => {
  // The frame is the plugin's own, but nothing it names goes further than the listing the worker made
  it('deletes or moves only a note its listing holds, never another file the grant reaches or a note gone', async () => {
    const made = await started({ 'a.md': 'x', 'img/p.png': 'png' })
    made.frame.post({ type: 'delete', ask: 1, question: 1, path: 'img/p.png' })
    made.frame.post({ type: 'rename', ask: 2, question: 1, from: 'img/p.png', to: 'q' })
    made.frame.post({ type: 'delete', ask: 3, question: 1, path: 'gone.md' })
    made.frame.post({ type: 'rename', ask: 4, question: 1, from: 'gone.md', to: 'q' })
    const answers = () => made.frame.received.filter(data => (data as { type: string }).type === 'answer')
    await until(() => answers().length === 4)
    expect([...answers()].sort((x, y) => (x as { ask: number }).ask - (y as { ask: number }).ask)).toEqual([
      { type: 'answer', ask: 1, ok: false, text: 'Can’t delete img/p.png: not-found' },
      { type: 'answer', ask: 2, ok: false, text: 'Can’t move img/p.png to q.md: not-found' },
      { type: 'answer', ask: 3, ok: false, text: 'Can’t delete gone.md: not-found' },
      { type: 'answer', ask: 4, ok: false, text: 'Can’t move gone.md to q.md: not-found' },
    ])
    expect(made.fake.luoshu.read('img/p.png')).toBe('png')
    expect(made.fake.luoshu.read('q.md')).toBeUndefined()
  })
})
