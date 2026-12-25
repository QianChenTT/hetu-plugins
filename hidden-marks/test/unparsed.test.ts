import { EditorState } from '@codemirror/state'
import { Tree } from '@lezer/common'
import { beforeEach, expect, it, vi } from 'vitest'
import { emptied, toggle } from '../src/format.ts'
import { markdownSupport } from '../src/marks.ts'

// A note whose parse is behind: asked for a tree past `reach`, the parser runs out of time `late` times
const parse = vi.hoisted(() => ({ reach: 0, late: 0, behind: false }))
vi.mock('@codemirror/language', async original => {
  const real = await original<typeof import('@codemirror/language')>()
  return {
    ...real,
    ensureSyntaxTree: (state: EditorState, upto: number, ms?: number) => {
      parse.behind = upto > parse.reach && parse.late-- > 0
      return parse.behind ? null : real.ensureSyntaxTree(state, upto, ms)
    },
    syntaxTree: (state: EditorState) => (parse.behind ? Tree.empty : real.syntaxTree(state)),
    syntaxTreeAvailable: (state: EditorState, upto = state.doc.length) => !(parse.behind && upto > parse.reach) && real.syntaxTreeAvailable(state, upto),
  }
})

beforeEach(() => Object.assign(parse, { reach: 0, late: 0, behind: false }))

const stateOf = (doc: string) => EditorState.create({ doc, extensions: [markdownSupport()] })

it("changes nothing in a link's name the parse reaches only at the second ask", () => {
  const state = stateOf('see [[note name]] now')
  parse.late = 1
  expect(toggle(state, 'bold', { anchor: 8, head: 8 })).toBeNull()
})

it('takes the markers of an emptied run though a later change is in text not parsed yet', () => {
  const state = stateOf(`**a** b\n\n${'c '.repeat(20)}`)
  Object.assign(parse, { reach: 10, late: Infinity })
  const changes = state.changes([{ from: 2, to: 3 }, { from: 20, to: 21 }])
  expect(emptied(state, changes)?.apply(changes.apply(state.doc)).toString().startsWith(' b')).toBe(true)
})
