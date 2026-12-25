import { describe, expect, it } from 'vitest'
import { piecesOf } from '../../shared/lines.ts'
import { Pane, type Place } from '../src/frame/pane.ts'
import type { Line, ToWorker } from '../src/protocol.ts'

// A pane with what it posts and opens written down, fed lines as the worker would send them
function pane() {
  const posted: ToWorker[] = []
  const opened: string[] = []
  const made = new Pane({ post: data => posted.push(data) > 0, open: path => opened.push(path), dropTokens: () => {} })
  let seq = 0
  const feed = (typed: string, paths: string[], status: string | null = null, ask: string | null = 'another-1') => {
    const lines: Line[] = [{ kind: 'typed', text: typed, ask }, ...(status === null ? [] : [{ kind: 'status' as const, text: status }]), ...paths.map(path => ({ kind: 'note' as const, path }))]
    return piecesOf(lines, ++seq).map(piece => made.receive(piece)).at(-1)
  }
  // The number the pane gave the words it sent last
  const asked = () => (posted.at(-1) as { ask: string }).ask
  return { pane: made, posted, opened, feed, asked }
}

describe('the words typed', () => {
  it('are sent as they are typed and taken from the worker by a frame where none were', () => {
    const { pane: made, posted, feed } = pane()
    feed('fox', ['a.md'], '1 note')
    expect(made.typed).toBe('fox')
    made.type('fox o')
    expect(posted).toEqual([{ type: 'query', text: 'fox o', ask: expect.any(String) }])
    expect(made.typed).toBe('fox o')
  })

  it('are never put back by the answer to older ones, and follow another view of the plugin once answered', () => {
    const { pane: made, feed, asked } = pane()
    made.type('f')
    const first = asked()
    made.type('fo')
    feed('f', ['a.md'], null, first)
    expect(made.typed).toBe('fo')
    expect(made.paths).toEqual(['a.md'])
    feed('fo', ['b.md'], null, asked())
    expect(made.typed).toBe('fo')
    feed('heron', ['c.md'])
    expect(made.typed).toBe('heron')
  })

  // The first answer holds the same words as the last, so words alone don't tell which were answered
  it('are never put back by an answer between two to the same words', () => {
    const { pane: made, feed, asked } = pane()
    const asks = ['a', 'ab', 'a'].map(words => {
      made.type(words)
      return asked()
    })
    expect(new Set(asks).size).toBe(3)
    feed('a', [], null, asks[0])
    feed('ab', [], null, asks[1])
    expect(made.typed).toBe('a')
    made.type('abc')
    feed('a', [], null, asks[2])
    expect(made.typed).toBe('abc')
    feed('abc', [], null, asked())
    feed('heron', [])
    expect(made.typed).toBe('heron')
  })

  it('are never put back by the answer to another view whose numbers are as many', () => {
    const one = pane()
    const other = pane()
    one.pane.type('a')
    other.pane.type('b')
    expect(one.asked()).not.toBe(other.asked())
    one.feed('b', [], null, other.asked())
    expect(one.pane.typed).toBe('a')
  })

  // A worker started again has no words and no number of any frame's until one sends them
  it('stay with what they found when the worker starts again and are sent to it under the same number', () => {
    const { pane: made, posted, feed, asked } = pane()
    made.type('fox')
    const ask = asked()
    feed('fox', ['a.md'], '1 note', ask)
    posted.length = 0
    expect(feed('', [], null, null)).toBe(false)
    expect(made).toMatchObject({ typed: 'fox', paths: ['a.md'], status: '1 note' })
    expect(posted).toEqual([{ type: 'query', text: 'fox', ask }])
    feed('fox', ['b.md'], '1 note', ask)
    expect(made.paths).toEqual(['b.md'])
    feed('heron', [])
    expect(made.typed).toBe('heron')
  })

  it('are sent again when the worker they were sent to stopped before it answered', () => {
    const { pane: made, posted, feed, asked } = pane()
    made.type('fox')
    const ask = asked()
    feed('', [], null, null)
    expect(made.typed).toBe('fox')
    expect(posted).toEqual([{ type: 'query', text: 'fox', ask }, { type: 'query', text: 'fox', ask }])
  })

  it('taken from another view are sent under its number, so two views send a worker started again the same', () => {
    const { posted, feed } = pane()
    feed('heron', ['h.md'], '1 note', 'another-4')
    feed('', [], null, null)
    expect(posted).toEqual([{ type: 'query', text: 'heron', ask: 'another-4' }])
  })

  it('are none in a frame where none were, whose lines are taken from a worker with none', () => {
    const { pane: made, posted, feed } = pane()
    expect(feed('', [], null, null)).toBe(true)
    expect(made.typed).toBe('')
    expect(posted).toEqual([])
  })

  it('stay in the box with the status line saying so when they are too long to send', () => {
    const { pane: made, feed, asked } = pane()
    const sends = new Pane({ post: () => false, open: () => {}, dropTokens: () => {} })
    expect(sends.type('fox')).toBe(false)
    expect(sends.typed).toBe('fox')
    expect(sends.status).toBe('Too long to search for')
    expect(made.type('fox')).toBe(true)
    feed('fox', ['a.md'], '1 note', asked())
    expect(made.status).toBe('1 note')
  })

  it('come from no message that is no line of the worker', () => {
    const { pane: made } = pane()
    for (const bad of [null, { type: 'query', text: 'x' }, { type: 'lines', seq: 1, part: 0, last: true, lines: [{ kind: 'typed', ask: null }] }, { type: 'lines', seq: 1, part: 0, last: true, lines: [{ kind: 'typed', text: 'x' }] }, { type: 'lines', seq: 1, part: 0, last: true, lines: [{ kind: 'note', path: 1 }] }]) expect(made.receive(bad)).toBe(false)
    expect(made.typed).toBe('')
  })
})

describe('the keys through the results', () => {
  const { pane: made, feed } = pane()
  feed('fox', ['a.md', 'b.md', 'c.md'])
  it.each<[string, Place, string, Place | null]>([
    ['down from the box to the first result', null, 'ArrowDown', 'a.md'],
    ['down to the next', 'a.md', 'ArrowDown', 'b.md'],
    ['no further than the last', 'c.md', 'ArrowDown', 'c.md'],
    ['up to the one before', 'c.md', 'ArrowUp', 'b.md'],
    ['up from the first to the box', 'a.md', 'ArrowUp', null],
    ['to the first on Home', 'c.md', 'Home', 'a.md'],
    ['to the last on End', 'a.md', 'End', 'c.md'],
  ])('go %s', (_, from, key, to) => {
    expect(made.move(from, key)).toEqual({ to })
  })

  it.each<[string, Place, string]>([
    ['up in the box', null, 'ArrowUp'],
    ['Home in the box', null, 'Home'],
    ['End in the box', null, 'End'],
    ['Enter on a result, which opens it as a click does', 'a.md', 'Enter'],
    ['Enter in the box, which opens nothing', null, 'Enter'],
    ['a letter', 'a.md', 'x'],
    ['a key on a result gone', 'gone.md', 'ArrowDown'],
  ])('leave %s to the browser', (_, from, key) => {
    expect(made.move(from, key)).toBeNull()
  })

  it('go nowhere from the box with no result', () => {
    expect(pane().pane.move(null, 'ArrowDown')).toBeNull()
  })

  it('open nothing themselves', () => {
    const { pane: other, opened, feed: give } = pane()
    give('fox', ['a.md', 'b.md'])
    other.move(null, 'ArrowDown')
    other.move('a.md', 'ArrowDown')
    expect(opened).toEqual([])
    other.activate('b.md')
    other.activate('gone.md')
    expect(opened).toEqual(['b.md'])
  })

  // Lines that come while a result holds focus may take that result away
  it('stand on the result now in the place of one gone, else the last, else the box', () => {
    const { pane: other, feed: give } = pane()
    give('fox', ['a.md', 'b.md', 'c.md'])
    expect(other.placeAfter('b.md', ['a.md', 'b.md', 'c.md'])).toBe('b.md')
    give('fox', ['a.md', 'c.md'])
    expect(other.placeAfter('b.md', ['a.md', 'b.md', 'c.md'])).toBe('c.md')
    give('fox', ['a.md'])
    expect(other.placeAfter('c.md', ['a.md', 'b.md', 'c.md'])).toBe('a.md')
    give('fox', [])
    expect(other.placeAfter('a.md', ['a.md'])).toBeNull()
  })
})
