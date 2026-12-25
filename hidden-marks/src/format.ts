import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from '@codemirror/language'
import { ChangeSet, EditorState, type Line } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { formatKeys as additionKeys, formats as additionFormats } from './additions/highlight.ts'
import { namesIn } from './marks.ts'
import { BLOCK, codeNodes, formatKeys as standardKeys, formats as standardFormats } from './standard/formats.ts'
import { frontmatterEnd } from './standard/frontmatter.ts'
import type { Range } from './syntax.ts'

// The format keys as changes to the markdown: a key wraps the selection in its format's markers or takes them off and
// a run the human empties loses its markers. The drawer rebases each change over what the human typed since its
// version and refuses one touching that text as stale, so neither ever undoes the human's typing

const formats = Object.freeze({ ...standardFormats, ...additionFormats })
export type Format = keyof typeof formats
export const formatKeys: Readonly<Record<Format, string>> = Object.freeze({ ...standardKeys, ...additionKeys })
const runNodes = new Set(Object.values(formats).map(format => format.node))

const PARSE_MS = 50
// How far each way a cursor's word is looked for, as finding where a letter with many marks starts takes the square of them
const WORD = 1000
// The most a change of many ranges may parse, PARSE_MS for each range up to this
const MAX_PARSE_MS = 1000

type Run = { from: number, to: number, open: Range, close: Range }

// The index of the first of a list in order that is as far as asked, its length when none is
function firstFrom<T>(list: readonly T[], reached: (one: T) => boolean): number {
  let low = 0
  let high = list.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (reached(list[middle]!)) high = middle
    else low = middle + 1
  }
  return low
}

// A formatted run with its markers, null for any other node
function runOf(node: SyntaxNode): Run | null {
  const open = node.firstChild
  const close = node.lastChild
  if (!runNodes.has(node.name) || open === null || close === null || open === close || open.from !== node.from || close.to !== node.to) return null
  return { from: node.from, to: node.to, open: { from: open.from, to: open.to }, close: { from: close.from, to: close.to } }
}

function treeOf(state: EditorState, to: number) {
  return ensureSyntaxTree(state, to, PARSE_MS) ?? syntaxTree(state)
}

// The runs of the nodes named on the line from..to lies in that overlap it or touch it
function runsAt(state: EditorState, inLinkName: (pos: number) => boolean, named: (name: string) => boolean, from: number, to: number): Run[] {
  const line = state.doc.lineAt(from)
  const runs: Run[] = []
  treeOf(state, line.to).iterate({
    from: line.from,
    to: line.to,
    enter: ref => {
      const run = named(ref.name) ? runOf(ref.node) : null
      // A * in a name can parse as a run, which is none
      if (run !== null && run.from <= to && run.to >= from && !inLinkName(run.open.from) && !inLinkName(run.close.from)) runs.push(run)
    },
  })
  return runs
}

type Cursor = { anchor: number, head: number }

// Whether pos lies inside code, past its first character and before its last
function inCode(state: EditorState, pos: number): boolean {
  for (let node: SyntaxNode | null = treeOf(state, pos).resolveInner(pos, 1); node !== null; node = node.parent) {
    if (codeNodes.has(node.name) && node.from < pos && pos < node.to) return true
  }
  return false
}

// Tells whether a place lies in a link's name, where no marker goes. A key asks it of every run of a selection, so a
// line's names are found once, in order and apart. Those of a line not parsed yet are found again the next time
function inLinkNames(state: EditorState): (pos: number) => boolean {
  const known = new Map<number, Range[]>()
  const namesOn = (line: Line): Range[] => {
    const all: Range[] = []
    treeOf(state, line.to).iterate({
      from: line.from,
      to: line.to,
      enter: ref => {
        if (ref.from >= line.from) all.push(...namesIn(ref, line))
      },
    })
    const names: Range[] = []
    for (const { from, to } of all.sort((a, b) => a.from - b.from)) {
      const last = names.at(-1)
      if (last !== undefined && from <= last.to) names[names.length - 1] = { from: last.from, to: Math.max(last.to, to) }
      else names.push({ from, to })
    }
    return names
  }
  return pos => {
    const line = state.doc.lineAt(pos)
    let names = known.get(line.from)
    if (names === undefined) {
      names = namesOn(line)
      if (syntaxTreeAvailable(state, line.to)) known.set(line.from, names)
    }
    const name = names[firstFrom(names, one => one.to >= pos)]
    return name !== undefined && name.from <= pos
  }
}

// The word around a place, null when it is longer than is looked for
function wordAt(state: EditorState, pos: number): Range | null {
  const line = state.doc.lineAt(pos)
  const from = Math.max(line.from, pos - WORD)
  const to = Math.min(line.to, pos + WORD)
  const near = state.sliceDoc(from, to)
  const word = EditorState.create({ doc: near }).wordAt(pos - from)
  if (word === null) return null
  // At either end one character may be cut in two, at the start a letter from its marks, skin tones and joiners too
  if ((from > line.from && /^.?[\p{M}\p{Grapheme_Extend}\u{1f3fb}-\u{1f3ff}\u200d]*$/su.test(near.slice(0, word.from))) || (to < line.to && word.to >= near.length - 1)) return null
  return { from: from + word.from, to: from + word.to }
}

// The changes a format key makes at a selection on one line: the run around it taken off, or the part of the run it
// holds, else the selection wrapped with the runs it crosses joined into one. A cursor takes its run or the word it is
// inside. Nothing changes where an end of the selection lies in a link's name. At a run's end the cursor steps out past the closing marker, which is put back so the edit's range holds the
// cursor. The same key past it steps back in. A line's block markers are never wrapped and nothing is wrapped inside
// code or frontmatter. A run of another format the selection partly holds is taken whole, so the runs nest. Null when
// the key changes nothing
export function toggle(state: EditorState, format: Format, range: Cursor): { changes: ChangeSet, selection?: Cursor } | null {
  const { node, marker } = formats[format]
  let from = Math.min(range.anchor, range.head)
  let to = Math.max(range.anchor, range.head)
  const line = state.doc.lineAt(from)
  if (line.number !== state.doc.lineAt(to).number || line.from <= frontmatterEnd(state.doc)) return null
  const textFrom = line.from + (BLOCK.exec(line.text)?.[0].length ?? 0)
  if (to < textFrom || (from === to && from < textFrom)) return null
  from = Math.max(from, textFrom)
  const text = (at: number) => state.sliceDoc(at, at + 1)
  while (from < to && /\s/.test(text(from))) from++
  while (to > from && /\s/.test(text(to - 1))) to--
  if (from === to && range.anchor !== range.head) return null
  const inLinkName = inLinkNames(state)
  if (inLinkName(from) || inLinkName(to)) return null
  const runs = runsAt(state, inLinkName, name => name === node, from, to)
  const off = (run: Run, at: number, end: number) => ({
    changes: ChangeSet.of([
      at <= run.open.to ? run.open : { from: at, insert: state.sliceDoc(run.close.from, run.close.to) },
      end >= run.close.from ? run.close : { from: end, insert: state.sliceDoc(run.open.from, run.open.to) },
    ], state.doc.length),
  })
  const around = runs.find(run => run.from <= from && to <= run.to)
  if (around !== undefined && range.anchor === range.head && from >= around.close.from) {
    const { close } = around
    const at = from > close.from ? close.from : close.to
    return { changes: ChangeSet.of({ ...close, insert: state.sliceDoc(close.from, close.to) }, state.doc.length), selection: { anchor: at, head: at } }
  }
  if (around !== undefined) {
    const [at, end] = [Math.max(from, around.open.to), Math.min(to, around.close.from)]
    return at < end ? off(around, at, end) : off(around, around.open.to, around.close.from)
  }
  if (inCode(state, from) || inCode(state, to)) return null
  if (from === to) {
    const word = wordAt(state, from)
    if (word === null || word.from === from || word.to === from) return null
    ;[from, to] = [word.from, word.to]
  }
  const others = runsAt(state, inLinkName, name => name !== node, from, to)
  for (let grew = true; grew;) {
    grew = false
    for (const run of others) {
      if ((run.from < from && from < run.to && run.to < to) || (from < run.from && run.from < to && to < run.to)) {
        ;[from, to, grew] = [Math.min(from, run.from), Math.max(to, run.to), true]
      }
    }
  }
  const joined = runsAt(state, inLinkName, name => name === node, from, to)
  // Folded, as a long line's runs are more than one call takes
  const start = joined.reduce((least, run) => Math.min(least, run.from), from)
  const end = joined.reduce((most, run) => Math.max(most, run.to), to)
  // In order, as a change set composes a step back as a set of its own
  const markers = joined.flatMap(run => [run.open, run.close]).sort((a, b) => a.from - b.from)
  return { changes: ChangeSet.of([{ from: start, insert: marker }, ...markers, { from: end, insert: marker }], state.doc.length) }
}

// Where a place ends up after the changes, as ChangeSet.mapPos says it. That walks every change for one place and this
// finds the ones there, as a change with many ranges is asked about many runs
export function mapper(changes: ChangeSet): (pos: number, side: -1 | 1) => number {
  const all: { fromA: number, toA: number, fromB: number, toB: number }[] = []
  changes.iterChanges((fromA, toA, fromB, toB) => void all.push({ fromA, toA, fromB, toB }), true)
  return (pos, side) => {
    for (let at = firstFrom(all, change => change.toA >= pos); at < all.length; at++) {
      const { fromA, toA, fromB, toB } = all[at]!
      if (pos < fromA) return pos + fromB - fromA
      if (toA > pos || (side < 0 && fromA === toA)) return pos === fromA || side < 0 ? fromB : toB
    }
    const last = all.at(-1)
    return last === undefined ? pos : pos + last.toB - last.toA
  }
}

// The markers of each run a change left with nothing between them, a run inside another taken with it, as changes to
// the text after it. A run that was empty before the change is the human's own and stays, and so is all of frontmatter
export function emptied(before: EditorState, changes: ChangeSet): ChangeSet | null {
  const changed: Range[] = []
  changes.iterChangedRanges((from, to) => void changed.push({ from, to }))
  const runs: Run[] = []
  const frontmatter = frontmatterEnd(before.doc)
  const touched = (node: Range) => {
    const range = changed[firstFrom(changed, one => one.to >= node.from)]
    return range !== undefined && range.from <= node.to
  }
  const walk = (tree: Tree, from: number, to: number) => tree.iterate({
    from,
    to,
    enter: ref => {
      if (!touched(ref)) return false
      const run = runOf(ref.node)
      if (run !== null && run.from > frontmatter && run.open.to < run.close.from) runs.push(run)
      return undefined
    },
  })
  // One parse for all the ranges, as one for each starts the parser again at each. One walk over the ranges a tree
  // holds, into the nodes a range touches alone. When the parse doesn't reach the last, the first range not known to be
  // reached asks once more, which takes up what was parsed meanwhile, and those reached are still read
  const last = changed.at(-1)?.to ?? 0
  const whole = ensureSyntaxTree(before, last, Math.min(PARSE_MS * changed.length, MAX_PARSE_MS))
  let asked = false
  let held: { tree: Tree, from: number, to: number } | null = null
  for (const { from, to } of changed) {
    const reached = syntaxTreeAvailable(before, to)
    const tree = whole ?? (reached || !asked ? treeOf(before, to) : syntaxTree(before))
    asked ||= !reached
    if (held !== null && held.tree === tree) held.to = to
    else {
      if (held !== null) walk(held.tree, held.from, held.to)
      held = { tree, from, to }
    }
  }
  if (held !== null) walk(held.tree, held.from, held.to)
  const markers: Range[] = []
  // Where each run already gone starts, to where it ends
  const gone = new Map<number, number>()
  const mapPos = mapper(changes)
  const mapped = (range: Range) => ({ from: mapPos(range.from, 1), to: mapPos(range.to, -1) })
  for (const run of runs.sort((a, b) => (a.to - a.from) - (b.to - b.from))) {
    const open = mapped(run.open)
    const close = mapped(run.close)
    if (open.to - open.from !== run.open.to - run.open.from || close.to - close.from !== run.close.to - run.close.from) continue
    // One two walks came to
    if (gone.get(open.from) === close.to) continue
    // Nothing left between them but runs already gone
    let at = open.to
    for (let end = gone.get(at); end !== undefined; end = gone.get(at)) at = end
    if (at !== close.from) continue
    markers.push(open, close)
    gone.set(open.from, close.to)
  }
  // In order, as a change set composes a step back as a set of its own
  return markers.length === 0 ? null : ChangeSet.of(markers.sort((a, b) => a.from - b.from), changes.newLength)
}
