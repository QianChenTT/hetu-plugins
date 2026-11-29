import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FrameInbox, MAX_FRAME_MESSAGE } from '../../hetu/core/api/ui-limits.ts'
import { keepFocus, neighbour, poster } from '../page.ts'

// Whether hetu takes the message from a frame, as JSON text
const taken = (data: unknown) => new FrameInbox(Date.now).take(JSON.stringify(data)).ok

afterEach(() => void vi.unstubAllGlobals())

describe('the neighbour of a row gone', () => {
  it.each<[string, string[], string | null]>([
    ['the row itself while it is there', ['a', 'b', 'c'], 'b'],
    ['itself wherever it went', ['c', 'a', 'b'], 'b'],
    ['the row now in its place', ['a', 'c', 'd'], 'c'],
    ['the last when its place is past the end', ['a'], 'a'],
    ['none with no row left', [], null],
  ])('is %s', (_, after, place) => {
    expect(neighbour('b', ['a', 'b', 'c'], after)).toBe(place)
  })
})

describe('the focus of a list across a draw', () => {
  // A page of rows whose focus the test holds, as the browser gives body the focus of an element taken out
  function page(hasFocus = true) {
    const body = { focus: () => {} } as HTMLElement
    const doc = { activeElement: body, body, hasFocus: () => hasFocus }
    vi.stubGlobal('document', doc)
    const focused: string[] = []
    const row = (name: string) => {
      const made = {
        focus: () => {
          focused.push(name)
          doc.activeElement = made as HTMLElement
        },
      } as HTMLElement
      return made
    }
    const before = new Map(['a', 'b', 'c'].map(name => [name, row(name)]))
    const draws = (after: Map<string, HTMLElement>) => () => {
      if (![...after.values()].includes(doc.activeElement)) doc.activeElement = body
      return after
    }
    return { doc, focused, before, row, draws }
  }
  const without = (rows: Map<string, HTMLElement>, gone: string) => new Map([...rows].filter(([key]) => key !== gone))

  it("goes to the neighbour when the focused row goes, as place says", () => {
    const { doc, focused, before, draws } = page()
    doc.activeElement = before.get('b')!
    const asked: unknown[] = []
    keepFocus(before, draws(without(before, 'b')), (key, was, now) => {
      asked.push([key, was, now])
      return 'c'
    })
    expect(asked).toEqual([['b', ['a', 'b', 'c'], ['a', 'c']]])
    expect(focused).toEqual(['c'])
  })

  it('is left alone while its row is there', () => {
    const { doc, focused, before, draws } = page()
    doc.activeElement = before.get('b')!
    keepFocus(before, draws(without(before, 'a')), key => key)
    expect(focused).toEqual([])
    expect(doc.activeElement).toBe(before.get('b'))
  })

  it.each(['footnotes', 'links'])("is kept by the rows of %s's page", async name => {
    expect(await readFile(path.join(import.meta.dirname, '..', '..', name, 'src', 'frame', `${name}.ts`), 'utf8')).toContain('keepFocus(')
  })

  it('goes nowhere when no row held it, when no place is named and while the frame does not hold it', () => {
    const none = page()
    keepFocus(none.before, none.draws(without(none.before, 'b')), () => 'a')
    expect(none.focused).toEqual([])
    const nowhere = page()
    nowhere.doc.activeElement = nowhere.before.get('b')!
    keepFocus(nowhere.before, nowhere.draws(without(nowhere.before, 'b')), () => null)
    expect(nowhere.focused).toEqual([])
    const elsewhere = page(false)
    elsewhere.doc.activeElement = elsewhere.before.get('b')!
    keepFocus(elsewhere.before, elsewhere.draws(without(elsewhere.before, 'b')), () => 'a')
    expect(elsewhere.focused).toEqual([])
  })
})

describe('a message posted by a frame', () => {
  const posted: unknown[] = []
  const post = poster({ post: data => posted.push(data) })

  it('goes out when hetu takes it and is answered as not sent when hetu would drop it', () => {
    posted.length = 0
    expect(post({ type: 'ready' })).toBe(true)
    expect(post({ type: 'define', value: 'x'.repeat(MAX_FRAME_MESSAGE) })).toBe(false)
    expect(posted).toEqual([{ type: 'ready' }])
  })

  // A letter is one unit of JSON and one byte. A control character, a lone surrogate and a quote are more units in JSON,
  // a Chinese character more bytes than units
  it.each([['a letter', 'x'], ['a control character', '\u0001'], ['a lone surrogate', '\ud800'], ['a quote', '"'], ['a Chinese character', '河'], ['a pair of surrogates', '\u{1f98a}']])('is measured as hetu measures it, to the last %s', (_, one) => {
    const message = (count: number) => ({ type: 'define', key: 'a-1', value: one.repeat(count) })
    let [fits, over] = [0, MAX_FRAME_MESSAGE + 1]
    while (over - fits > 1) {
      const middle = (fits + over) >> 1
      if (taken(message(middle))) fits = middle
      else over = middle
    }
    expect(post(message(fits))).toBe(true)
    expect(post(message(over))).toBe(false)
  })

  it.each(['footnotes', 'links', 'search'])('of %s goes only this way', async name => {
    const script = await readFile(path.join(import.meta.dirname, '..', '..', name, 'src', 'frame', `${name}.ts`), 'utf8')
    expect(script).toContain('poster(view)')
    expect(script).not.toMatch(/\.post\(/)
  })

  it('is measured as hetu measures it, a list in it too', () => {
    const message = (count: number) => ({ type: 'x', list: Array.from({ length: count }, (_, at) => at) })
    const sizes = Array.from({ length: 80 }, (_, at) => at * 50)
    expect(sizes.map(count => post(message(count)))).toEqual(sizes.map(count => taken(message(count))))
  })
})
