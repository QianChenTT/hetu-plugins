import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPEN_GRACE_MS } from '../../hetu/core/api/ui-limits.ts'
import { deleteWords, Pane, keyOf, labelOf, type Row } from '../src/frame/pane.ts'
import { piecesOf, type ToWorker } from '../src/protocol.ts'
import { shown } from '../../shared/shown.ts'
import { treeOf } from '../src/tree.ts'

const question = (path: string) => deleteWords(path, false).question

// A pane with what it posts and opens written down, fed trees as the worker would send them.
function pane(mac = false) {
  const posted: ToWorker[] = []
  const opened: string[] = []
  const drops = { count: 0 }
  const made = new Pane({ post: data => posted.push(data), open: path => opened.push(path), dropTokens: () => drops.count++ }, { mac })
  let seq = 0
  const feed = (paths: string[], open: string[] = []) => {
    for (const piece of piecesOf(treeOf([paths]), new Set(open), 'r1', ++seq)) made.receive(piece)
  }
  return { pane: made, posted, opened, drops, feed }
}

const text = (row: Row) => (row.kind === 'folder' ? `${row.open ? '▾' : '▸'} ${labelOf(row)}` : labelOf(row))
const rows = (made: Pane) => made.rows.map(text)
const chosen = (made: Pane) => made.rows.find(row => keyOf(row) === made.selected)
const at = (made: Pane, label: string) => {
  const found = made.rows.find(row => text(row) === label)
  if (found === undefined) throw new Error(`no row ${label} in ${JSON.stringify(rows(made))}`)
  return keyOf(found)
}

describe('the frame\'s rows', () => {
  it('asks for the tree when ready and shows the root, open folders and nothing under a closed one', () => {
    const { pane: made, posted, feed } = pane()
    made.ready()
    expect(posted).toEqual([{ type: 'ready' }])
    feed(['a/1.md', 'a/b/2.md', 'c.md', 'img/x.png'])
    expect(rows(made)).toEqual(['▸ a', 'c'])
    feed(['a/1.md', 'a/b/2.md', 'c.md'], ['a'])
    expect(rows(made)).toEqual(['▾ a', '▸ b', '1', 'c'])
    expect(made.rows.map(row => row.depth)).toEqual([0, 1, 1, 0])
  })

  it('shows a tree only once its last piece came and drops a tree whose pieces a newer one overtook', () => {
    const { pane: made } = pane()
    const names = Array.from({ length: 5000 }, (_, i) => `big/${String(i).padStart(5, '0')}.md`)
    const pieces = piecesOf(treeOf([names]), new Set(['big']), 'r1', 1)
    expect(pieces.length).toBeGreaterThan(1)
    for (const piece of pieces.slice(0, -1)) made.receive(piece)
    expect(rows(made)).toEqual([])
    const newer = piecesOf(treeOf([['x.md']]), new Set(), 'r1', 2)
    made.receive(newer[0])
    made.receive(pieces.at(-1))
    expect(rows(made)).toEqual(['x'])
    for (const piece of pieces) made.receive(piece)
    expect(rows(made)).toEqual(['x'])
    for (const piece of piecesOf(treeOf([names]), new Set(['big']), 'r1', 3)) made.receive(piece)
    expect(rows(made)).toHaveLength(5001)
  })

  it('takes nothing that is no message of the worker\'s', () => {
    const { pane: made, feed } = pane()
    feed(['a.md'])
    for (const bad of [null, 'tree', { type: 'tree' }, { type: 'answer', ask: 'x' }, { type: 'status', text: 1 }]) made.receive(bad)
    expect(rows(made)).toEqual(['a'])
    expect(made.status).toBeNull()
  })

  it('draws control and bidi characters in a name and a question as U+FFFD, a name made only of them included', () => {
    const { pane: made, feed } = pane()
    feed(['evil\u202egnp.md', '\u2067\u2069.md', 'a\u200eb.md', 'x\u202b/n.md', 'emoji\u200d.md'])
    expect(rows(made)).toEqual(['▸ x\ufffd', 'a\ufffdb', 'emoji\u200d', 'evil\ufffdgnp', '\ufffd\ufffd'])
    expect(made.rows.find(row => row.name === 'evil\u202egnp')?.path).toBe('evil\u202egnp.md')
    expect(question('evil\u202egnp.md')).toBe('Move evil\ufffdgnp.md to the recycle bin?')
  })

  it('draws every control and bidi character Unicode names as U+FFFD and leaves joiners and zero widths as they are', () => {
    const controls = [...Array.from({ length: 0x20 }, (_, at) => at), 0x7f, ...Array.from({ length: 0x20 }, (_, at) => 0x80 + at)]
    const bidi = [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]
    for (const unit of [...controls, ...bidi]) expect(shown(`a${String.fromCharCode(unit)}b`), unit.toString(16)).toBe('a\ufffdb')
    expect(shown('a\u200b\u200c\u200d\u2060\ufeffb ü 文 😀')).toBe('a\u200b\u200c\u200d\u2060\ufeffb ü 文 😀')
  })

  // A folder and a note may share a path, x.md the folder and x.md the note
  it('keys a folder and a note of one path apart', () => {
    const { pane: made, feed } = pane()
    feed(['x.md/y.md', 'x.md'])
    expect(rows(made)).toEqual(['▸ x.md', 'x'])
    expect(new Set(made.rows.map(keyOf)).size).toBe(2)
  })
})

describe('the selected row', () => {
  it('keeps its row by path across a tree that moved it', () => {
    const { pane: made, feed } = pane()
    feed(['b.md', 'c.md'])
    made.select(at(made, 'c'))
    feed(['a.md', 'b.md', 'c.md'])
    expect(text(chosen(made)!)).toBe('c')
    expect(made.rows.indexOf(chosen(made)!)).toBe(2)
  })

  it('moves to the row now in its place when its folder closed over it', () => {
    const { pane: made, feed } = pane()
    feed(['a/1.md', 'b.md', 'c.md'], ['a'])
    made.select(at(made, '1'))
    feed(['a/1.md', 'b.md', 'c.md'])
    expect(text(chosen(made)!)).toBe('b')
  })

  // A second Delete or Rename would otherwise be about a note never picked
  it('is none once its row went, the row now in its place kept for the keyboard', () => {
    const { pane: made, feed } = pane()
    feed(['a.md', 'b.md', 'c.md'])
    made.select(at(made, 'b'))
    feed(['a.md', 'c.md'])
    expect(made.selected).toBeNull()
    expect(made.resting).toBe(at(made, 'c'))
    made.key('Delete')
    made.key('F2')
    made.key('Enter')
    expect(made.mode).toEqual({ kind: 'none' })
    made.key('ArrowDown')
    expect(text(chosen(made)!)).toBe('c')
    feed(['a.md'])
    expect(made.resting).toBe(at(made, 'a'))
    made.key('ArrowUp')
    expect(text(chosen(made)!)).toBe('a')
    expect(made.resting).toBeNull()
    feed([])
    expect([made.selected, made.resting]).toEqual([null, null])
  })

  it('keeps the keyboard on its place while more trees come, and lets it go on a row picked', () => {
    const { pane: made, feed } = pane()
    feed(['a.md', 'b.md', 'c.md', 'd.md'])
    made.select(at(made, 'b'))
    feed(['a.md', 'c.md', 'd.md'])
    feed(['a.md', 'a2.md', 'c.md', 'd.md'])
    expect(made.resting).toBe(at(made, 'c'))
    feed(['a.md', 'a2.md', 'd.md'])
    expect(made.resting).toBe(at(made, 'd'))
    expect(made.selected).toBeNull()
    made.select(at(made, 'a'))
    expect(made.resting).toBeNull()
  })

  it('is the new path of a note renamed though the tree without its old row came before the answer', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md', 'b.md'])
    made.select(at(made, 'a'))
    made.renaming()
    made.typed('z')
    made.submit()
    feed(['b.md', 'z.md'])
    made.receive({ type: 'answer', ask: (posted.at(-1) as { ask: number }).ask, ok: true, path: 'z.md' })
    expect(text(chosen(made)!)).toBe('z')
    expect(made.resting).toBeNull()
  })

  it('moves with the arrow keys, Home and End, staying in the rows', () => {
    const { pane: made, feed } = pane()
    feed(['a.md', 'b.md', 'c.md'])
    expect(made.key('ArrowDown')).toBe(true)
    expect(text(chosen(made)!)).toBe('a')
    made.key('ArrowDown')
    made.key('ArrowDown')
    made.key('ArrowDown')
    expect(text(chosen(made)!)).toBe('c')
    made.key('Home')
    expect(text(chosen(made)!)).toBe('a')
    made.key('ArrowUp')
    expect(text(chosen(made)!)).toBe('a')
    made.key('End')
    expect(text(chosen(made)!)).toBe('c')
    expect(made.key('x')).toBe(false)
    expect(made.key('Tab')).toBe(false)
  })

  it('opens and closes a folder with the right and left keys and moves into it and back to it', () => {
    const { pane: made, posted, feed } = pane()
    const paths = ['a/b/1.md', 'a/2.md', 'c.md']
    feed(paths)
    made.select(at(made, '▸ a'))
    made.key('ArrowRight')
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'a', open: true })
    feed(paths, ['a'])
    made.key('ArrowRight')
    expect(text(chosen(made)!)).toBe('▸ b')
    made.key('ArrowDown')
    expect(text(chosen(made)!)).toBe('2')
    made.key('ArrowLeft')
    expect(text(chosen(made)!)).toBe('▾ a')
    const before = posted.length
    made.key('ArrowLeft')
    expect(posted.slice(before)).toEqual([{ type: 'fold', path: 'a', open: false }])
    feed(paths)
    expect(text(chosen(made)!)).toBe('▸ a')
    // A top row's left goes nowhere
    made.select(at(made, 'c'))
    made.key('ArrowLeft')
    expect(text(chosen(made)!)).toBe('c')
  })

  it('opens a note on Enter, Space or a click and folds a folder on each, selecting either', () => {
    const { pane: made, posted, opened, feed } = pane()
    feed(['a/1.md', 'b.md'])
    made.activate(at(made, 'b'))
    expect(opened).toEqual(['b.md'])
    expect(text(chosen(made)!)).toBe('b')
    made.key('Enter')
    made.key(' ')
    expect(opened).toEqual(['b.md', 'b.md', 'b.md'])
    made.activate(at(made, '▸ a'))
    expect(text(chosen(made)!)).toBe('▸ a')
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'a', open: true })
    feed(['a/1.md', 'b.md'], ['a'])
    made.key('Enter')
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'a', open: false })
    feed(['a/1.md', 'b.md'])
    made.key(' ')
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'a', open: true })
    expect(opened).toHaveLength(3)
  })
})

describe('naming a note', () => {
  it('starts a new note in the selected folder, the selected note\'s, or the root', () => {
    const { pane: made, feed } = pane()
    feed(['a/1.md', 'b.md'], ['a'])
    made.creating()
    expect(made.mode).toEqual({ kind: 'create', value: '' })
    made.cancel()
    made.select(at(made, '▾ a'))
    made.creating()
    expect(made.mode).toEqual({ kind: 'create', value: 'a/' })
    made.select(at(made, '1'))
    made.creating()
    expect(made.mode).toEqual({ kind: 'create', value: 'a/' })
  })

  // New note's box holds a folder and no .md, so Rename's holds the note's path as its row names it
  it('fills the rename box with the path less .md, on F2 too, and does nothing for a folder or no row', () => {
    const { pane: made, feed } = pane()
    feed(['b/c.md', 'b/notes.md.md'], ['b'])
    made.renaming()
    made.key('F2')
    expect(made.mode).toEqual({ kind: 'none' })
    made.select(at(made, '▾ b'))
    made.key('F2')
    expect(made.mode).toEqual({ kind: 'none' })
    made.select(at(made, 'notes.md'))
    made.key('F2')
    expect(made.mode).toEqual({ kind: 'rename', from: 'b/notes.md.md', value: 'b/notes.md' })
    made.cancel()
    made.select(at(made, 'c'))
    made.renaming()
    expect(made.mode).toEqual({ kind: 'rename', from: 'b/c.md', value: 'b/c' })
  })

  it('asks the worker for the name typed, keeps the box open on a refusal and selects the note made', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md'])
    made.creating()
    made.typed('ideas/first')
    made.submit()
    const asked = posted.at(-1) as Extract<ToWorker, { type: 'create' }>
    expect(asked).toMatchObject({ type: 'create', path: 'ideas/first' })
    made.receive({ type: 'answer', ask: asked.ask, ok: false, text: 'That name is taken' })
    expect([made.boxLine, made.status]).toEqual(['That name is taken', null])
    expect(made.mode).toEqual({ kind: 'create', value: 'ideas/first' })
    made.submit()
    const again = posted.at(-1) as Extract<ToWorker, { type: 'create' }>
    expect(again.ask).not.toBe(asked.ask)
    made.receive({ type: 'answer', ask: again.ask, ok: true, path: 'ideas/first.md' })
    expect([made.mode, made.status]).toEqual([{ kind: 'none' }, null])
    expect(made.selected).toBe('note:ideas/first.md')
    // A tree from before the note was made leaves the selection waiting for it
    feed(['a.md'])
    expect(made.selected).toBe('note:ideas/first.md')
    feed(['a.md', 'ideas/first.md'], ['ideas'])
    expect(text(chosen(made)!)).toBe('first')
  })

  // A note made or moved into a closed folder would never show, leaving nothing selected for F2 or Delete
  it('opens the folders down to a note made in a closed one, one each tree, and selects it once it shows', () => {
    const { pane: made, posted, feed } = pane()
    feed(['p/q/x.md', 'a.md'])
    made.creating()
    made.typed('p/q/new')
    made.submit()
    made.receive({ type: 'answer', ask: (posted.at(-1) as { ask: number }).ask, ok: true, path: 'p/q/new.md' })
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'p', open: true })
    const before = posted.length
    feed(['p/q/x.md', 'p/q/new.md', 'a.md'])
    expect(posted.slice(before)).toEqual([{ type: 'fold', path: 'p', open: true }])
    feed(['p/q/x.md', 'p/q/new.md', 'a.md'], ['p'])
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'p/q', open: true })
    feed(['p/q/x.md', 'p/q/new.md', 'a.md'], ['p', 'p/q'])
    expect(text(chosen(made)!)).toBe('new')
    const after = posted.length
    feed(['p/q/x.md', 'p/q/new.md', 'a.md'], ['p', 'p/q'])
    expect(posted.length).toBe(after)
  })

  it('asks for a rename from the selected note and sends nothing for an empty name', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md'])
    made.select(at(made, 'a'))
    made.renaming()
    made.typed('  ')
    const before = posted.length
    made.submit()
    expect(posted.length).toBe(before)
    made.typed('b/a2')
    made.submit()
    expect(posted.at(-1)).toMatchObject({ type: 'rename', from: 'a.md', to: 'b/a2' })
  })

  it('keeps the name typed on F2 or Delete and on a new tree', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md', 'b.md'])
    made.select(at(made, 'a'))
    made.creating()
    made.typed('half typed na')
    const before = posted.length
    made.key('F2')
    made.key('Delete')
    feed(['a.md', 'b.md', 'c.md'])
    expect(made.mode).toEqual({ kind: 'create', value: 'half typed na' })
    expect(posted.length).toBe(before)
    made.key('Escape')
    expect(made.mode).toEqual({ kind: 'none' })
  })
})

describe('deleting a note', () => {
  it('asks in the frame first on Delete, then asks the worker once however often Yes comes', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md', 'b.md'])
    made.key('Delete')
    expect(made.mode).toEqual({ kind: 'none' })
    made.select(at(made, 'a'))
    made.key('Delete')
    expect(made.mode).toEqual({ kind: 'confirm', path: 'a.md' })
    made.cancel()
    expect(made.mode).toEqual({ kind: 'none' })
    made.asking()
    const before = posted.length
    made.confirm()
    made.confirm()
    made.confirm()
    expect(posted.slice(before)).toEqual([{ type: 'delete', ask: expect.any(Number) as number, question: 2, path: 'a.md' }])
    expect(made.mode).toEqual({ kind: 'none' })
  })

  it('shows the worker\'s refusal and clears it on the next ask', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md'])
    made.select(at(made, 'a'))
    made.asking()
    made.confirm()
    const asked = posted.at(-1) as Extract<ToWorker, { type: 'delete' }>
    made.receive({ type: 'answer', ask: asked.ask, ok: false, text: 'a.md changed since it was read, look again' })
    expect(made.status).toBe('a.md changed since it was read, look again')
    made.creating()
    expect(made.status).toBeNull()
  })

  it('leaves nothing selected from the Yes on, before the next tree, and an arrow back on the row in its place', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md', 'b.md'])
    made.select(at(made, 'a'))
    made.key('Delete')
    made.confirm()
    const asked = posted.length
    expect(made.selected).toBeNull()
    made.key('Delete')
    expect(made.mode).toEqual({ kind: 'none' })
    expect(posted).toHaveLength(asked)
    feed(['b.md'])
    made.key('ArrowDown')
    expect(made.selected).toBe(at(made, 'b'))
  })

  it('words its question as the view\'s own, none of the trusted window\'s, naming the whole path', () => {
    expect(question('work/todo.md')).toBe('Move work/todo.md to the recycle bin?')
    expect(question('a.md')).not.toMatch(/confirm|allow|hetu|security/i)
    expect(deleteWords('a.md', false).yes).toBe('Move to recycle bin')
  })

  it('names the Trash on macOS, where no recycle bin is', () => {
    expect(deleteWords('work/todo.md', true)).toEqual({ question: 'Move work/todo.md to the Trash?', yes: 'Move to Trash' })
  })

  // The delete key of a Mac sends Backspace
  it('asks on Backspace on macOS alone, never while a name is typed', () => {
    const mac = pane(true)
    mac.feed(['a.md'])
    expect(mac.pane.key('Backspace')).toBe(true)
    expect(mac.pane.mode).toEqual({ kind: 'none' })
    mac.pane.select(at(mac.pane, 'a'))
    expect(mac.pane.key('Backspace')).toBe(true)
    expect(mac.pane.mode).toEqual({ kind: 'confirm', path: 'a.md' })
    mac.pane.cancel()
    for (const open of [() => mac.pane.creating(), () => mac.pane.renaming()]) {
      open()
      const { kind } = mac.pane.mode
      expect(mac.pane.key('Backspace')).toBe(false)
      expect(mac.pane.mode.kind).toBe(kind)
      mac.pane.cancel()
    }
    const other = pane()
    other.feed(['a.md'])
    other.pane.select(at(other.pane, 'a'))
    expect(other.pane.key('Backspace')).toBe(false)
    expect(other.pane.mode).toEqual({ kind: 'none' })
  })
})

describe('the status line', () => {
  it('shows the worker\'s listing line under an answer\'s', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md'])
    made.receive({ type: 'status', text: 'Listing refused: throttled' })
    expect(made.status).toBe('Listing refused: throttled')
    made.creating()
    made.typed('a')
    made.submit()
    made.receive({ type: 'answer', ask: (posted.at(-1) as { ask: number }).ask, ok: false, text: 'That name is taken' })
    expect([made.boxLine, made.status]).toEqual(['That name is taken', 'Listing refused: throttled'])
    made.cancel()
    expect([made.boxLine, made.status]).toEqual([null, 'Listing refused: throttled'])
    made.receive({ type: 'status', text: null })
    expect(made.status).toBeNull()
  })

  it('tells each change once to whoever draws it', () => {
    const { pane: made, feed } = pane()
    let told = 0
    made.onChange(() => told++)
    feed(['a.md'])
    expect(told).toBe(1)
    made.key('ArrowDown')
    expect(told).toBe(2)
    made.key('x')
    expect(told).toBe(2)
  })
})

describe('what can go astray between the worker and the frame', () => {
  // A piece the port refused leaves a gap, and a tree put together across it would show with notes missing
  it('drops a tree with a piece missing and asks for the tree again, once for that tree', () => {
    const { pane: made, posted, feed } = pane()
    feed(['x.md'])
    const names = Array.from({ length: 5000 }, (_, i) => `big/${String(i).padStart(5, '0')}.md`)
    const pieces = piecesOf(treeOf([names]), new Set(['big']), 'r1', 9)
    expect(pieces.length).toBeGreaterThan(2)
    const before = posted.length
    for (const piece of pieces.filter((_, at) => at !== 1)) made.receive(piece)
    expect(rows(made)).toEqual(['x'])
    expect(posted.slice(before)).toEqual([{ type: 'ready' }])
    // The first piece lost asks the same way
    for (const piece of piecesOf(treeOf([names]), new Set(['big']), 'r1', 10).slice(1)) made.receive(piece)
    expect(posted.slice(before)).toEqual([{ type: 'ready' }, { type: 'ready' }])
    for (const piece of piecesOf(treeOf([names]), new Set(['big']), 'r1', 11)) made.receive(piece)
    expect(rows(made)).toHaveLength(5001)
    // An older tree's piece after a newer one began is no gap
    const older = piecesOf(treeOf([names]), new Set(['big']), 'r1', 12)
    const newer = piecesOf(treeOf([['y.md']]), new Set(), 'r1', 13)
    made.receive(older[0])
    made.receive(newer[0])
    made.receive(older[1])
    expect(rows(made)).toEqual(['y'])
    expect(posted.slice(before)).toHaveLength(2)
  })

  // A worker run anew numbers its trees from 1 again
  it('takes a new run\'s trees whatever their number and says ready to it', () => {
    const { pane: made, posted } = pane()
    for (const piece of piecesOf(treeOf([['a.md']]), new Set(), 'old', 40)) made.receive(piece)
    expect(rows(made)).toEqual(['a'])
    const before = posted.length
    for (const piece of piecesOf(treeOf([['b.md']]), new Set(), 'new', 1)) made.receive(piece)
    expect(rows(made)).toEqual(['b'])
    expect(posted.slice(before)).toEqual([{ type: 'ready' }])
    for (const piece of piecesOf(treeOf([['c.md']]), new Set(), 'new', 2)) made.receive(piece)
    expect(rows(made)).toEqual(['c'])
    expect(posted.slice(before)).toEqual([{ type: 'ready' }])
  })

  // The run before took the ask with it, so Enter in the box would otherwise do nothing again
  it('lets a new run take the name box\'s ask again that the run before never answered', () => {
    const { pane: made, posted } = pane()
    for (const piece of piecesOf(treeOf([['a.md']]), new Set(), 'old', 3)) made.receive(piece)
    made.creating()
    made.typed('n')
    made.submit()
    const before = posted.length
    made.submit()
    expect(posted.length).toBe(before)
    for (const piece of piecesOf(treeOf([['a.md']]), new Set(), 'new', 1)) made.receive(piece)
    made.submit()
    expect(posted.slice(before)).toEqual([{ type: 'ready' }, { type: 'create', ask: expect.any(Number) as number, run: 'new', path: 'n' }])
  })

  it('sends one ask for Enter pressed twice in the name box while the first is out', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md'])
    made.creating()
    made.typed('n')
    const before = posted.length
    made.submit()
    made.submit()
    expect(posted.slice(before)).toHaveLength(1)
    made.receive({ type: 'answer', ask: (posted.at(-1) as { ask: number }).ask, ok: false, text: 'That name is taken' })
    made.submit()
    expect(posted.slice(before)).toHaveLength(2)
  })

  it('stops waiting for a note made then removed before any tree showed it, the selection on no row', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md', 'b.md'])
    made.creating()
    made.typed('n')
    made.submit()
    made.receive({ type: 'answer', ask: (posted.at(-1) as { ask: number }).ask, ok: true, path: 'n.md' })
    expect(made.selected).toBe('note:n.md')
    feed(['a.md', 'b.md'])
    feed(['a.md', 'b.md'])
    expect(made.selected).toBe('note:n.md')
    feed(['a.md', 'b.md'])
    expect(made.selected).toBeNull()
    // A tree then keeps the selection the human makes
    made.key('ArrowDown')
    feed(['a.md', 'b.md', 'c.md'])
    expect(text(chosen(made)!)).toBe('a')
  })

  // A double click on a folder opens it and closes it again, though no tree came between the two
  it('folds a folder twice clicked before a tree came back as the human meant, open then closed', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a/1.md'])
    const before = posted.length
    made.activate(at(made, '▸ a'))
    made.activate(at(made, '▸ a'))
    expect(posted.slice(before)).toEqual([{ type: 'fold', path: 'a', open: true }, { type: 'fold', path: 'a', open: false }])
    // The first fold's tree, then the second's
    feed(['a/1.md'], ['a'])
    expect(rows(made)).toEqual(['▾ a', '1'])
    feed(['a/1.md'])
    expect(rows(made)).toEqual(['▸ a'])
    made.key('ArrowRight')
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'a', open: true })
    made.key('ArrowLeft')
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'a', open: false })
    feed(['a/1.md'])
    made.activate(at(made, '▸ a'))
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'a', open: true })
  })

  // A bidi mark in a listed name hides or reorders the text around it in the box as in a row
  it('fills the name box as the rows draw the path and sends the path itself when the filled part is kept', () => {
    const RLO = String.fromCharCode(0x202e)
    const { pane: made, posted, feed } = pane()
    feed([`x${RLO}y/n${RLO}m.md`], [`x${RLO}y`])
    made.select(at(made, `n\ufffdm`))
    made.renaming()
    expect(made.mode).toMatchObject({ kind: 'rename', value: 'x\ufffdy/n\ufffdm' })
    made.submit()
    expect(posted.at(-1)).toMatchObject({ type: 'rename', from: `x${RLO}y/n${RLO}m.md`, to: `x${RLO}y/n${RLO}m` })
    made.cancel()
    made.select(at(made, `n\ufffdm`))
    made.creating()
    expect(made.mode).toEqual({ kind: 'create', value: 'x\ufffdy/' })
    made.typed('x\ufffdy/new')
    made.submit()
    expect(posted.at(-1)).toMatchObject({ type: 'create', path: `x${RLO}y/new` })
  })
})

describe('a resync', () => {
  const RELOADED = 'Your notes were reloaded or the folder changed'
  const READING = 'The notes are being read again, try in a moment'
  const resync = (made: Pane) => made.receive({ type: 'resync' })

  it('drops the drag tokens, the selection and the folds asked, the keyboard kept on its row', () => {
    const { pane: made, posted, drops, feed } = pane()
    feed(['a/1.md', 'b.md'])
    made.activate(at(made, '▸ a'))
    made.select(at(made, 'b'))
    resync(made)
    expect([drops.count, made.selected, made.resting]).toEqual([1, null, at(made, 'b')])
    made.activate(at(made, '▸ a'))
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'a', open: true })
  })

  // A create the core took just before a pick made its note in the folder before
  it('selects and opens no note of a create asked before it, and says it was saved', () => {
    const { pane: made, posted, opened, feed } = pane()
    feed(['a.md'])
    made.creating()
    made.typed('n')
    made.pressed()
    made.submit()
    const { ask } = posted.at(-1) as { ask: number }
    resync(made)
    made.receive({ type: 'answer', ask, ok: true, path: 'n.md' })
    expect([opened, made.selected, made.status]).toEqual([[], null, 'n.md was made'])
  })

  it('keeps the line of a box it closed when a delete asked before it answers', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md', 'b.md'])
    made.select(at(made, 'a'))
    made.asking()
    made.confirm()
    const { ask } = posted.at(-1) as { ask: number }
    made.select(at(made, 'b'))
    made.renaming()
    made.typed('long name')
    resync(made)
    made.receive({ type: 'answer', ask, ok: true, path: null })
    expect(made.status).toBe(`${RELOADED}, so the rename of b.md closed. You typed long name`)
  })

  // A worker started again after a pick made while it was down sends no resync, only trees of a new run
  it('is read from a new run\'s first tree too, which closes a question', () => {
    const { pane: made, posted, drops } = pane()
    for (const piece of piecesOf(treeOf([['a.md']]), new Set(), 'old', 1)) made.receive(piece)
    made.select(at(made, 'a'))
    made.asking()
    for (const piece of piecesOf(treeOf([['a.md']]), new Set(), 'new', 1)) made.receive(piece)
    const before = posted.length
    made.confirm()
    expect([made.mode, posted.length, drops.count]).toEqual([{ kind: 'none' }, before, 1])
  })

  // A tree over hetu's cap for one message comes in pieces, and the rows of the folder before show until the last
  const BIG = ['todo.md', ...Array.from({ length: 5000 }, (_, i) => `big/${String(i).padStart(5, '0')}.md`)]
  const bigTree = (run: string, seq = 1) => piecesOf(treeOf([BIG]), new Set(['big']), run, seq)

  it.each(['after a resync', 'of a new run with no resync heard'])('asks nothing about an old row between the pieces of the tree %s', how => {
    const { pane: made, posted, feed } = pane()
    feed(['todo.md'])
    if (how === 'after a resync') resync(made)
    const pieces = bigTree('r2')
    expect(pieces.length).toBeGreaterThan(2)
    for (const piece of pieces.slice(0, -1)) {
      made.receive(piece)
      expect(rows(made)).toEqual(['todo'])
      made.select(at(made, 'todo'))
      for (const key of ['Delete', 'F2']) made.key(key)
      made.creating()
      expect([made.mode, made.status]).toEqual([{ kind: 'none' }, READING])
    }
    expect(posted.filter(({ type }) => type !== 'ready')).toEqual([])
    made.receive(pieces.at(-1))
    expect([rows(made).length, made.selected, made.resting, made.status]).toEqual([BIG.length + 1, null, 'note:todo.md', null])
    made.select(at(made, 'todo'))
    made.key('Delete')
    expect(posted.at(-1)).toMatchObject({ type: 'question', run: 'r2', path: 'todo.md' })
  })

  it('goes on asking nothing when a piece of the new tree is lost, until a whole one comes', () => {
    const { pane: made, posted, feed } = pane()
    feed(['todo.md'])
    resync(made)
    for (const piece of bigTree('r2').filter((_, index) => index !== 1)) made.receive(piece)
    made.select(at(made, 'todo'))
    made.key('Delete')
    expect([made.mode, posted.some(({ type }) => type === 'question')]).toEqual([{ kind: 'none' }, false])
    for (const piece of bigTree('r2', 2)) made.receive(piece)
    made.select(at(made, 'todo'))
    made.key('Delete')
    expect(made.mode).toEqual({ kind: 'confirm', path: 'todo.md' })
  })

  it('asks for the tree again on a press while it waits for it, once a second at most', () => {
    vi.useFakeTimers()
    try {
      const { pane: made, posted, feed } = pane()
      feed(['a.md'])
      resync(made)
      made.select(at(made, 'a'))
      for (let i = 0; i < 5; i++) made.key('Delete')
      expect(posted).toEqual([{ type: 'ready' }])
      vi.advanceTimersByTime(1000)
      made.key('Delete')
      expect(posted).toEqual([{ type: 'ready' }, { type: 'ready' }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the name typed in a rename it closed until a box or a question opens', () => {
    const { pane: made, feed } = pane()
    feed(['a.md'])
    made.select(at(made, 'a'))
    made.renaming()
    made.typed('long name')
    resync(made)
    const closed = `${RELOADED}, so the rename of a.md closed. You typed long name`
    expect(made.status).toBe(closed)
    made.creating()
    expect(made.status).toBe(`${closed}. ${READING}`)
    made.receive({ type: 'status', text: 'Listing refused: unavailable' })
    made.creating()
    expect(made.status).toBe(`${closed}. Listing refused: unavailable`)
    made.receive({ type: 'status', text: null })
    for (const piece of piecesOf(treeOf([['a.md']]), new Set(), 'r2', 1)) made.receive(piece)
    expect(made.status).toBe(closed)
    made.creating()
    expect(made.status).toBeNull()
  })

  it('says of a question it closed only that its own note was not deleted, though a Yes before it did delete', () => {
    const { pane: made, posted, feed } = pane()
    feed(['a.md', 'b.md'])
    made.select(at(made, 'a'))
    made.asking()
    made.confirm()
    const { ask } = posted.at(-1) as { ask: number }
    made.select(at(made, 'b'))
    made.asking()
    resync(made)
    made.receive({ type: 'answer', ask, ok: true, path: null })
    expect(made.status).toBe(`${RELOADED}, so b.md was not deleted`)
  })

  it('says of a rename asked before it that the note was moved, and nothing when the name was the same', () => {
    for (const [typed, path, line] of [['done', 'done.md', '. You typed done. todo.md was moved to done.md'], ['todo', 'todo.md', '']] as const) {
      const { pane: made, posted, feed } = pane()
      feed(['todo.md'])
      made.select(at(made, 'todo'))
      made.renaming()
      made.typed(typed)
      made.submit()
      const { ask } = posted.at(-1) as { ask: number }
      resync(made)
      made.receive({ type: 'answer', ask, ok: true, path })
      expect(made.status).toBe(`${RELOADED}, so the rename of todo.md closed${line}`)
    }
  })
})

describe('a note just made', () => {
  // The clocks a page has, so a deadline by any of them shows
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  // Create asked by the human's press, then answered after ms
  function made(ms: number, meanwhile: (of: ReturnType<typeof pane>) => void = () => {}, kind: 'create' | 'rename' = 'create') {
    const of = pane()
    of.feed(['a.md'])
    of.pane.select(at(of.pane, 'a'))
    if (kind === 'create') of.pane.creating()
    else of.pane.renaming()
    of.pane.typed('n')
    of.pane.pressed()
    of.pane.submit()
    const { ask } = of.posted.at(-1) as { ask: number }
    vi.advanceTimersByTime(ms)
    meanwhile(of)
    of.pane.receive({ type: 'answer', ask, ok: true, path: 'n.md' })
    return of
  }

  // Past OPEN_GRACE_MS hetu opens it beside the note in front as the plugin's, which is hetu's to say and not the frame's
  it.each([0, OPEN_GRACE_MS, 60_000])('is opened and selected when its answer comes %i ms after the press', ms => {
    const { pane: after, opened } = made(ms)
    expect(opened).toEqual(['n.md'])
    expect(after.selected).toBe('note:n.md')
    expect(after.mode).toEqual({ kind: 'none' })
  })

  it.each<[string, (of: ReturnType<typeof pane>) => void]>([
    ['pressed again', of => of.pane.pressed()],
    ['opened another note', of => {
      of.pane.pressed()
      of.pane.activate(at(of.pane, 'a'))
      of.opened.length = 0
    }],
    ['left the frame', of => of.pane.left()],
    ['closed the box', of => of.pane.cancel()],
  ])('is not opened when the human has %s meanwhile, soon or late', (_, meanwhile) => {
    for (const ms of [10, 60_000]) expect(made(ms, meanwhile).opened).toEqual([])
  })

  // The same ask pressed again on a slow machine, which is no other thing done
  it('is opened once when Enter is pressed again in its box while the write is out', () => {
    const { opened } = made(2000, of => {
      of.pane.pressed()
      of.pane.submit()
    })
    expect(opened).toEqual(['n.md'])
  })

  it('is not opened with no press behind it or for a rename', () => {
    const { pane: plain, posted, opened, feed } = pane()
    feed([])
    plain.creating()
    plain.typed('n')
    plain.submit()
    plain.receive({ type: 'answer', ask: (posted.at(-1) as { ask: number }).ask, ok: true, path: 'n.md' })
    expect(opened).toEqual([])
    expect(made(10, () => {}, 'rename').opened).toEqual([])
  })
})

// A create's answer comes as late as its write takes, and the human works on in the rows meanwhile
describe('a row chosen while a new note or a new name is written', () => {
  function asked(kind: 'create' | 'rename' = 'create', typed = 'n') {
    const of = pane()
    of.feed(['a.md', 'b.md', 'p/x.md'])
    of.pane.select(at(of.pane, 'a'))
    if (kind === 'create') of.pane.creating()
    else of.pane.renaming()
    of.pane.typed(typed)
    of.pane.pressed()
    of.pane.submit()
    const { ask } = of.posted.at(-1) as { ask: number }
    const answer = (path = `${typed}.md`) => of.pane.receive({ type: 'answer', ask, ok: true, path })
    return { ...of, answer }
  }
  const after = ['a.md', 'b.md', 'n.md', 'p/x.md']

  it.each(['before', 'after'])('stays selected when the tree with the new note comes %s the answer', when => {
    const { pane: made, feed, answer } = asked()
    made.activate(at(made, 'b'))
    if (when === 'before') feed(after)
    answer()
    expect(made.selected).toBe('note:b.md')
    feed(after)
    expect(made.selected).toBe('note:b.md')
  })

  it('stays selected when it is the row that was selected already', () => {
    const { pane: made, feed, answer } = asked()
    made.activate(at(made, 'a'))
    answer()
    feed(after)
    expect(made.selected).toBe('note:a.md')
  })

  it('stays selected when chosen between the answer and the tree with the new note', () => {
    const { pane: made, feed, answer } = asked()
    answer()
    made.activate(at(made, 'b'))
    feed(after)
    expect(made.selected).toBe('note:b.md')
  })

  it('opens no folder toward the new note', () => {
    const { pane: made, posted, feed, answer } = asked('create', 'p/n')
    made.activate(at(made, 'b'))
    const before = posted.length
    answer()
    feed(['a.md', 'b.md', 'p/n.md', 'p/x.md'])
    expect(posted.slice(before)).toEqual([])
    expect(made.selected).toBe('note:b.md')
  })

  it('stays selected when the box was closed and a delete or a rename begun on the row already selected', () => {
    for (const begin of [(of: Pane) => of.asking(), (of: Pane) => of.renaming()]) {
      const { pane: made, feed, answer } = asked()
      made.cancel()
      begin(made)
      answer()
      feed(after)
      expect(made.selected).toBe('note:a.md')
    }
  })

  it('leaves no row selected when the chosen note was then deleted', () => {
    const { pane: made, feed, answer } = asked()
    made.cancel()
    made.select(at(made, 'b'))
    made.asking()
    made.confirm()
    answer()
    feed(['a.md', 'n.md', 'p/x.md'])
    expect(made.selected).toBeNull()
  })

  it('gives way to the new note chosen before the ask, or before Enter pressed again in the box', () => {
    const first = pane()
    first.feed(['a.md', 'b.md'])
    first.pane.creating()
    first.pane.typed('n')
    first.pane.select(at(first.pane, 'b'))
    first.pane.submit()
    first.pane.receive({ type: 'answer', ask: (first.posted.at(-1) as { ask: number }).ask, ok: true, path: 'n.md' })
    expect(first.pane.selected).toBe('note:n.md')
    const again = asked()
    again.pane.activate(at(again.pane, 'b'))
    again.pane.pressed()
    again.pane.submit()
    again.answer()
    expect(again.pane.selected).toBe('note:n.md')
    expect(again.opened).toEqual(['b.md', 'n.md'])
  })

  it.each(['before', 'after'])('stays selected over a renamed note too, its tree %s the answer', when => {
    const { pane: made, feed, answer } = asked('rename', 'z')
    made.activate(at(made, 'b'))
    if (when === 'before') feed(['b.md', 'p/x.md', 'z.md'])
    answer()
    feed(['b.md', 'p/x.md', 'z.md'])
    expect(made.selected).toBe('note:b.md')
  })

  it.each(['before', 'after'])('follows the renamed note picked again once the box was closed, its tree %s the answer', when => {
    const { pane: made, feed, answer } = asked('rename', 'z')
    made.cancel()
    made.activate(at(made, 'a'))
    if (when === 'before') feed(['b.md', 'p/x.md', 'z.md'])
    answer()
    feed(['b.md', 'p/x.md', 'z.md'])
    expect(made.selected).toBe('note:z.md')
  })

  it('follows the renamed note to its new name when that note is the one chosen', () => {
    const { pane: made, feed, answer } = asked('rename', 'z')
    made.activate(at(made, 'a'))
    feed(['b.md', 'p/x.md', 'z.md'])
    answer()
    expect(made.selected).toBe('note:z.md')
  })
})

describe("the frame's page", () => {
  const page = readFileSync(path.join(import.meta.dirname, '..', 'src', 'frame', 'files.html'), 'utf8')
  const at = (id: string) => page.indexOf(`id="${id}"`)

  it('puts the name box\'s line right after its bar, above the rows', () => {
    expect(at('boxline')).toBeGreaterThan(at('cancel'))
    expect(at('boxline')).toBeLessThan(at('tree'))
    expect(at('status')).toBeGreaterThan(at('tree'))
  })

  it('holds a button that makes the note, before Cancel', () => {
    expect(at('submit')).toBeGreaterThan(at('name'))
    expect(at('submit')).toBeLessThan(at('cancel'))
  })
})
