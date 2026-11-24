import { describe, expect, it } from 'vitest'
import { Pane, keyOf, labelOf, question, type Row } from '../src/frame/pane.ts'
import { piecesOf, type ToWorker } from '../src/protocol.ts'
import { shown } from '../src/shown.ts'
import { treeOf } from '../src/tree.ts'

// A pane with what it posts and opens written down, fed trees as the worker would send them
function pane() {
  const posted: ToWorker[] = []
  const opened: string[] = []
  const made = new Pane({ post: data => posted.push(data), open: path => opened.push(path) })
  let seq = 0
  const feed = (paths: string[], open: string[] = []) => {
    for (const piece of piecesOf(treeOf([paths]), new Set(open), ++seq)) made.receive(piece)
  }
  return { pane: made, posted, opened, feed }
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
    const pieces = piecesOf(treeOf([names]), new Set(['big']), 1)
    expect(pieces.length).toBeGreaterThan(1)
    for (const piece of pieces.slice(0, -1)) made.receive(piece)
    expect(rows(made)).toEqual([])
    const newer = piecesOf(treeOf([['x.md']]), new Set(), 2)
    made.receive(newer[0])
    made.receive(pieces.at(-1))
    expect(rows(made)).toEqual(['x'])
    for (const piece of pieces) made.receive(piece)
    expect(rows(made)).toEqual(['x'])
    for (const piece of piecesOf(treeOf([names]), new Set(['big']), 3)) made.receive(piece)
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

  it('moves to the row now in its place when its row went, and to none in an empty tree', () => {
    const { pane: made, feed } = pane()
    feed(['a.md', 'b.md', 'c.md'])
    made.select(at(made, 'b'))
    feed(['a.md', 'c.md'])
    expect(text(chosen(made)!)).toBe('c')
    made.select(at(made, 'c'))
    feed(['a.md'])
    expect(text(chosen(made)!)).toBe('a')
    feed([])
    expect(made.selected).toBeNull()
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
    made.key('Enter')
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'a', open: true })
    feed(['a/1.md', 'b.md'], ['a'])
    made.key(' ')
    expect(posted.at(-1)).toEqual({ type: 'fold', path: 'a', open: false })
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
    expect(made.status).toBe('That name is taken')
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
    expect(posted.slice(before)).toEqual([{ type: 'delete', ask: expect.any(Number) as number, path: 'a.md' }])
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

  it('words its question as the view\'s own, none of the trusted window\'s, naming the whole path', () => {
    expect(question('work/todo.md')).toBe('Move work/todo.md to the recycle bin?')
    expect(question('a.md')).not.toMatch(/confirm|allow|hetu|security/i)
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
    expect(made.status).toBe('That name is taken')
    made.cancel()
    expect(made.status).toBe('Listing refused: throttled')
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
