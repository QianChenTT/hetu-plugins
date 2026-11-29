import { describe, expect, it } from 'vitest'
import { plainProblem } from '../../hetu/core/api/measure.ts'
import { MAX_FRAME_MESSAGE } from '../../hetu/core/api/ui-limits.ts'
import { Joiner, piecesOf } from '../lines.ts'

const text = (data: unknown) => (typeof data === 'string' ? data : null)
const joiner = () => new Joiner(text)
// What the joiner answered for each piece, one after another
const take = (made: Joiner<string>, pieces: readonly unknown[]) => pieces.map(piece => made.take(piece))
const many = Array.from({ length: 500 }, (_, at) => `${at} ${'河'.repeat(400)}`)

describe('lines sent in pieces', () => {
  it('sends no line as one piece and a few lines as one piece', () => {
    expect(piecesOf([], 1)).toEqual([{ type: 'lines', seq: 1, part: 0, last: true, lines: [] }])
    expect(piecesOf(['a', 'b'], 7)).toEqual([{ type: 'lines', seq: 7, part: 0, last: true, lines: ['a', 'b'] }])
  })

  it("splits many lines across pieces each within hetu's cap, which put back hold every line once in order", () => {
    const pieces = piecesOf(many, 4)
    expect(pieces.length).toBeGreaterThan(3)
    expect(pieces.map(piece => [piece.seq, piece.part, piece.last])).toEqual(pieces.map((_, at) => [4, at, at === pieces.length - 1]))
    for (const piece of pieces) expect(plainProblem(piece, MAX_FRAME_MESSAGE)).toBeNull()
    const answers = take(joiner(), pieces)
    expect(answers.slice(0, -1).every(answer => answer === null)).toBe(true)
    expect(answers.at(-1)).toEqual(many)
  })

  it('fills each piece, so the pieces are as few as hold the lines', () => {
    const pieces = piecesOf(many, 1)
    for (const [at, piece] of pieces.slice(0, -1).entries()) {
      expect(plainProblem({ ...piece, lines: [...piece.lines, pieces[at + 1]!.lines[0]] }, MAX_FRAME_MESSAGE)).not.toBeNull()
    }
  })

  it('drops lines with a piece missing, whichever it is, and takes the next lines whole', () => {
    const pieces = piecesOf(many, 1)
    for (let gone = 0; gone < pieces.length; gone++) {
      const made = joiner()
      expect(take(made, pieces.filter((_, at) => at !== gone)).every(answer => answer === null), `piece ${gone}`).toBe(true)
      expect(take(made, piecesOf(['x'], 2))).toEqual([['x']])
    }
  })

  it('never joins the pieces of two sends', () => {
    const made = joiner()
    const [first] = piecesOf(many, 1)
    const second = piecesOf(many, 2)
    expect(take(made, [first, ...second.slice(1)]).every(answer => answer === null)).toBe(true)
  })

  it("takes a new run's lines, whose seq starts again", () => {
    const made = joiner()
    expect(take(made, piecesOf(['old'], 9))).toEqual([['old']])
    expect(take(made, piecesOf(['new'], 1))).toEqual([['new']])
  })

  it('takes nothing that is no piece of lines and no piece with a line it does not know', () => {
    const made = joiner()
    const piece = { type: 'lines', seq: 1, part: 0, last: true, lines: ['a'] }
    for (const bad of [null, 'lines', [], { ...piece, type: 'tree' }, { ...piece, seq: 'x' }, { ...piece, part: 0.5 }, { ...piece, last: 1 }, { ...piece, lines: 'a' }, { ...piece, lines: [1] }]) {
      expect(made.take(bad), JSON.stringify(bad)).toBeNull()
    }
    expect(made.take(piece)).toEqual(['a'])
  })
})
