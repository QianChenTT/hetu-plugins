import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { FrameInbox, MAX_FRAME_MESSAGE } from '../../hetu/core/api/ui-limits.ts'
import { poster } from '../page.ts'

// Whether hetu takes the message from a frame, as JSON text
const taken = (data: unknown) => new FrameInbox(Date.now).take(JSON.stringify(data)).ok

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
