import { describe, expect, it } from 'vitest'
import { MAX_FRAME_MESSAGE } from '../../hetu/core/api/ui-limits.ts'
import { measurePlain, plainProblem } from '../../hetu/core/api/measure.ts'
import { MAX_MESSAGE_BYTES, sizeOf } from '../../shared/size.ts'
import { type Listed, piecesOf, toFrame, toWorker } from '../src/protocol.ts'
import { treeOf } from '../src/tree.ts'

const tree = treeOf([['a/1.md', 'a/b/2.md', 'a/b/c/3.md', 'd.md']])
const listings = (open: string[]) => piecesOf(tree, new Set(open), 'r1', 1).flatMap(piece => (piece.type === 'tree' ? piece.folders : []))

// Each folder's names put back together from every piece, as the frame takes them
function joined(pieces: ReturnType<typeof piecesOf>): Map<string, { folders: string[], notes: string[] }> {
  const folders = new Map<string, { folders: string[], notes: string[] }>()
  for (const piece of pieces) {
    if (piece.type !== 'tree') continue
    for (const listed of piece.folders) {
      const held = folders.get(listed.path) ?? { folders: [], notes: [] }
      held.folders.push(...listed.folders)
      held.notes.push(...listed.notes)
      folders.set(listed.path, held)
    }
  }
  return folders
}

describe('what the worker sends the frame', () => {
  it('holds hetu\'s cap on a frame\'s message', () => {
    expect(MAX_MESSAGE_BYTES).toBe(MAX_FRAME_MESSAGE)
  })

  it('measures a value as hetu measures a message', () => {
    for (const value of ['', 'abc', '河\u{1f600}é', [], [1, 'a', null], { a: 1, b: [true, { c: 'd' }] }, { type: 'tree', seq: 3, folders: [{ path: 'x', folders: [], notes: ['n.md'] }] }]) {
      expect(sizeOf(value), JSON.stringify(value)).toBe((measurePlain(value, 1e9) as { bytes: number }).bytes)
    }
  })

  it('sends the root and each open folder whose folders above are open too, never a closed one', () => {
    const root: Listed = { path: '', folders: ['a'], notes: ['d.md'] }
    expect(listings([])).toEqual([root])
    expect(listings(['a'])).toEqual([root, { path: 'a', folders: ['b'], notes: ['1.md'] }])
    expect(listings(['a', 'a/b'])).toEqual([root, { path: 'a', folders: ['b'], notes: ['1.md'] }, { path: 'a/b', folders: ['c'], notes: ['2.md'] }])
    // A folder open inside a closed one sends nothing until its parent opens
    expect(listings(['a/b'])).toEqual([root])
  })

  it('sends one piece for a small luoshu, the last, and an empty root for an empty one', () => {
    expect(piecesOf(tree, new Set(), 'r1', 7)).toEqual([{ type: 'tree', run: 'r1', seq: 7, part: 0, last: true, folders: [{ path: '', folders: ['a'], notes: ['d.md'] }] }])
    expect(piecesOf(treeOf([]), new Set(), 'r1', 1)).toEqual([{ type: 'tree', run: 'r1', seq: 1, part: 0, last: true, folders: [{ path: '', folders: [], notes: [] }] }])
  })

  // 10,000 notes of one folder are about 250 KB, past the 64 KiB hetu takes in one message
  it('splits a folder of 10,000 notes across pieces each within hetu\'s cap, which put back hold every note once in order', () => {
    const names = Array.from({ length: 10_000 }, (_, i) => `big/n${String(i).padStart(5, '0')} with a longer name 河.md`)
    const big = treeOf([[...names, 'top.md', 'big/sub/x.md']])
    const pieces = piecesOf(big, new Set(['big']), 'r1', 4)
    expect(pieces.length).toBeGreaterThan(3)
    expect(pieces.map(piece => (piece.type === 'tree' ? [piece.seq, piece.part, piece.last] : null))).toEqual(pieces.map((_, at) => [4, at, at === pieces.length - 1]))
    for (const piece of pieces) expect(plainProblem(piece, MAX_FRAME_MESSAGE)).toBeNull()
    const folders = joined(pieces)
    expect(folders.get('')).toEqual({ folders: ['big'], notes: ['top.md'] })
    expect(folders.get('big')!.folders).toEqual(['sub'])
    expect(folders.get('big')!.notes).toEqual(names.map(name => name.slice('big/'.length)).sort())
  })

  it('fills each piece close to the cap, so a big folder costs few messages', () => {
    const names = Array.from({ length: 10_000 }, (_, i) => `big/${String(i).padStart(5, '0')}.md`)
    const pieces = piecesOf(treeOf([names]), new Set(['big']), 'r1', 1)
    for (const piece of pieces.slice(0, -1)) expect(sizeOf(piece)).toBeGreaterThan(MAX_MESSAGE_BYTES - 200)
  })
})

describe('reading a message', () => {
  it('takes what the frame sends the worker and nothing else', () => {
    for (const good of [
      { type: 'ready' },
      { type: 'listen' },
      { type: 'fold', path: 'a/b', open: true },
      { type: 'question', question: 1, run: 'r1', path: 'a.md' },
      { type: 'create', ask: 1, run: 'r1', path: 'x' },
      { type: 'rename', ask: 2, question: 1, from: 'a.md', to: 'b' },
      { type: 'delete', ask: 3, question: 1, path: 'a.md' },
    ]) expect(toWorker(good)).toEqual(good)
    for (const bad of [
      null, 'ready', [], {}, { type: 'drop' }, { type: 'fold', path: 1, open: true }, { type: 'fold', path: 'a' },
      { type: 'create', ask: '1', run: 'r1', path: 'x' }, { type: 'create', ask: 1.5, run: 'r1', path: 'x' }, { type: 'create', ask: 1, path: 'x' },
      { type: 'rename', ask: 1, question: 1, from: 'a.md' }, { type: 'rename', ask: 1, from: 'a.md', to: 'b' }, { type: 'delete', ask: 1, question: 1 },
      { type: 'delete', ask: 1, path: 'a.md' }, { type: 'question', question: 1, path: 'a.md' }, { type: 'question', run: 'r1', path: 'a.md' }, { type: 'toString' },
    ]) expect(toWorker(bad), JSON.stringify(bad)).toBeNull()
  })

  it('takes what the worker sends the frame and nothing else', () => {
    for (const good of [
      { type: 'tree', run: 'a1', seq: 1, part: 0, last: true, folders: [{ path: '', folders: ['a'], notes: ['b.md'] }] },
      { type: 'status', text: null, blind: false },
      { type: 'resync' },
      { type: 'status', text: 'Listing refused: throttled', blind: true },
      { type: 'answer', ask: 1, ok: true, path: 'a.md' },
      { type: 'answer', ask: 1, ok: true, path: null },
      { type: 'answer', ask: 2, ok: false, text: 'That name is taken' },
    ]) expect(toFrame(good)).toEqual(good)
    for (const bad of [
      null, { type: 'tree', run: 'a1', seq: 1, part: 0, last: true, folders: [{ path: '', folders: [1], notes: [] }] },
      { type: 'tree', seq: 1, part: 0, last: true, folders: [] },
      { type: 'tree', run: 'a1', seq: 1, part: 0, folders: [] }, { type: 'status' }, { type: 'answer', ask: 1, ok: false },
      { type: 'answer', ask: 1, ok: true }, { type: 'draw' },
    ]) expect(toFrame(bad), JSON.stringify(bad)).toBeNull()
  })
})
