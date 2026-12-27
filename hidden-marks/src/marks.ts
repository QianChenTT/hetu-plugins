import { defineLanguageFacet, ensureSyntaxTree, Language, LanguageSupport, syntaxTree } from '@codemirror/language'
import type { EditorState, Extension, Line, Text } from '@codemirror/state'
import { IterMode, type SyntaxNode, type SyntaxNodeRef } from '@lezer/common'
import { parser } from '@lezer/markdown'
import { limited } from '../../shared/parse-limits.ts'
import { additions, runKinds as additionKinds } from './additions/index.ts'
import { HEADING } from './standard/blocks.ts'
import { frontmatterEnd, frontmatterLines } from './standard/frontmatter.ts'
import { otherKinds, runKinds, standard } from './standard/index.ts'
import type { Element, Mark, MarkStyle, Page, Range } from './syntax.ts'

export type { Element, Mark }

// Markdown's markers hidden and its text styled, as marks the drawer draws. Each element's hidden markers, line styles
// and bullet share one group, so an Alt+click on any of it shows the markers together. Each marker says whether it opens
// or closes the element. The text itself never
// changes and the raw view always shows the markers

// The standard first, as an addition draws past it on the same node
const syntaxes = [...standard, ...additions]

// The markdown the editor parses notes with, the standard and the additions, as a bare parser: the editor's
// keys, completions and the HTML it reads inside a note are the page's and never reach a mark. It is held to the limits on
// what a note may cost
export function markdownSupport(): Extension {
  return new LanguageSupport(new Language(defineLanguageFacet(), limited(parser.configure(syntaxes.flatMap(({ parse }) => parse ?? []))), [], 'markdown'))
}

const inlineStyles: Readonly<Record<string, MarkStyle>> = Object.assign({}, ...syntaxes.map(syntax => syntax.styles))
const hiddenNodes = new Set(syntaxes.flatMap(syntax => syntax.markers ?? []))
const kindOf: Readonly<Record<string, string>> = Object.assign({}, ...syntaxes.map(syntax => syntax.kinds))
const lineOpeners = new Set(syntaxes.flatMap(syntax => syntax.lineOpeners ?? []))

// The places in a name node holds, where no format's marker goes
export const namesIn = (node: SyntaxNodeRef, line: Line) => syntaxes.flatMap(syntax => syntax.names?.(node, line) ?? [])

// How long one call may parse to reach the ranges asked for. Whatever isn't parsed yet comes on a later call
const PARSE_MS = 50

// What names an element's group: the node it is and its span
export type Named = { name: string, from: number, to: number }

// What names a line its opening markers alone would hide whole when it is asked whether it waits
const LONE_OPENERS = 'LoneOpeners'

// The elements whose markdown the human may choose to show in the plugin's settings, in its order, each with its label
export const kindLabels = Object.freeze({ ...runKinds, ...additionKinds, ...otherKinds })
export type ElementKind = keyof typeof kindLabels
export const elementKinds = Object.freeze(Object.keys(kindLabels)) as readonly ElementKind[]

// Where the markers right after a node end, those that close what it is the last of included. ends keeps the answer of each
// node passed, so nodes nested thousands deep that end together are climbed once
function markersEnd(node: SyntaxNode, ends: Map<string, number>): number {
  const keyOf = ({ name, from, to }: SyntaxNode) => `${name} ${from} ${to}`
  const passed = [keyOf(node)]
  let { to } = node
  for (let at: SyntaxNode = node; ;) {
    const next = at.nextSibling
    if (next !== null && next.from === to && next.name.endsWith('Mark')) [at, to] = [next, next.to]
    else if (next === null && at.parent?.to === to) {
      at = at.parent
      const known = ends.get(keyOf(at))
      if (known !== undefined) {
        to = known
        break
      }
      passed.push(keyOf(at))
    } else break
  }
  for (const key of passed) ends.set(key, to)
  return to
}

// The elements in the ranges given, each element's hidden markers in the group groupOf names. An element of a kind in
// shown keeps its style and hides nothing. So does one that may wait while waits says so, told where the markers right
// after it end and whether it is a line of its own. late is told when what it needs is not parsed yet, so a later call
// may hide more
export function hiddenMarks(
  state: EditorState, ranges: readonly { from: number, to: number }[], groupOf: (element: Named) => string, shown: ReadonlySet<ElementKind> = new Set(),
  waits: (element: Named, end: number, ownLine: boolean) => boolean = () => false, late: () => void = () => {},
): Element[] {
  const elements = new Map<string, Element>()
  // The elements whose opening markers start a line of their text, and those of them that are headings
  const opening = new Set<Element>()
  const headings = new Set<Element>()
  const groups = new Map<string, string>()
  const ends = new Map<string, number>()
  const elementOf = (node: SyntaxNode) => {
    const key = `${node.name} ${node.from}`
    let element = elements.get(key)
    if (element === undefined) {
      elements.set(key, element = { from: node.from, to: node.to, marks: [] })
      if (lineOpeners.has(node.name)) opening.add(element)
      if (lineOpeners.has(node.name) && HEADING.test(node.name)) headings.add(element)
    }
    return element
  }
  // Whether a parse past the ranges ran out of time, when no more is tried
  let overdue = false
  const page: Page = {
    doc: state.doc,
    text: (from, to) => state.doc.sliceString(from, to),
    parsed(to) {
      const tree = overdue ? null : ensureSyntaxTree(state, to, PARSE_MS)
      overdue ||= tree === null
      if (tree === null) late()
      return tree
    },
    showing: owner => shown.has(kindOf[owner.name] as ElementKind),
    group(owner) {
      const key = `${owner.name} ${owner.from}`
      let group = groups.get(key)
      if (group === undefined) groups.set(key, group = groupOf({ name: owner.name, from: owner.from, to: owner.to }))
      return group
    },
    add: (node, mark) => void elementOf(node).marks.push(mark),
    hide(owner, from, to, edge) {
      if (to <= from || page.showing(owner) || plain(owner) || waiting(owner)) return
      const group = page.group(owner)
      page.add(owner, edge === undefined ? { kind: 'hide', from, to, group } : { kind: 'hide', from, to, group, edge })
    },
    line(owner, at, style) {
      if (!waiting(owner)) page.add(owner, { kind: 'line', from: state.doc.lineAt(at).from, style, group: page.group(owner) })
    },
  }
  const plain = (node: SyntaxNode) => syntaxes.some(syntax => syntax.plain?.(node, page))
  const asked = (node: SyntaxNode) => syntaxes.some(syntax => syntax.waits?.(node)) && waits({ name: node.name, from: node.from, to: node.to }, markersEnd(node, ends), false)
  // The walk keeps the outermost element it is in that waits with what it holds, so no node looks up past itself, as
  // elements nest thousands deep
  const holds = (node: SyntaxNode) => syntaxes.some(syntax => syntax.holds?.(node))
  let under: Named | null = null
  const waiting = (node: SyntaxNode) => (under !== null && node.from >= under.from && node.to <= under.to) || asked(node)
  const end = ranges.reduce((most, range) => Math.max(most, range.to), 0)
  const tree = ensureSyntaxTree(state, end, PARSE_MS) ?? syntaxTree(state)
  const frontmatter = frontmatterEnd(state.doc)

  for (const range of ranges) {
    frontmatterLines(state.doc, range, frontmatter, (key, line, marks) => {
      if (!elements.has(key)) elements.set(key, { ...line, marks })
    })
    tree.iterate({
      from: range.from,
      to: range.to,
      mode: IterMode.IgnoreMounts,
      enter(ref) {
        const node = ref.node
        const name = node.name
        const parent = node.parent ?? node
        // What the parser reads in frontmatter is none of it markdown
        if (node.parent !== null && node.from <= frontmatter) return false
        if (syntaxes.some(syntax => syntax.takes?.(node, page))) return false
        if (under === null && holds(node) && asked(node)) under = { name, from: node.from, to: node.to }
        const style = inlineStyles[name]
        if (style !== undefined && node.to > node.from && !plain(node)) page.add(node, { kind: 'mark', from: node.from, to: node.to, style })
        // A marker at its element's start opens it and any other closes it
        if (hiddenNodes.has(name)) page.hide(parent, node.from, node.to, node.from === parent.from ? 'open' : 'close')
        for (const syntax of syntaxes) syntax.draws?.(node, page, range)
      },
      leave(ref) {
        if (ref.name === under?.name && ref.from === under.from && ref.to === under.to) under = null
      },
    })
  }
  showLoneOpeners(state.doc, elements.values(), opening, headings, line => waits({ name: LONE_OPENERS, ...line }, line.to, true))
  return [...elements.values()]
}

// The opening markers of a line they alone would hide whole, as ## or > with nothing after: hetu's caret on a line with
// nothing shown takes the next key onto the line above. A heading's is always shown, with the closing ## or the anchor of
// one that has no text, a quote's only while the line waits.
// Either hides once text follows it. Only the markers of that line are shown, never the rest of a quote it is in
function showLoneOpeners(
  doc: Text, elements: Iterable<Element>, opening: ReadonlySet<Element>, headings: ReadonlySet<Element>, waits: (line: Range) => boolean,
): void {
  type Line = { from: number, to: number, shown: boolean, hides: { mark: Mark & { kind: 'hide' }, opens: boolean, heading: boolean }[] }
  const all = [...elements]
  const lines = new Map<number, Line>()
  const each = (from: number, to: number, put: (line: Line) => void) => {
    for (let at = from; ;) {
      const { from: start, to: end } = doc.lineAt(at)
      let line = lines.get(start)
      if (line === undefined) lines.set(start, line = { from: start, to: end, shown: false, hides: [] })
      put(line)
      if (end >= to || end >= doc.length) return
      at = end + 1
    }
  }
  for (const element of all) {
    const opens = opening.has(element)
    const heading = headings.has(element)
    for (const mark of element.marks) {
      if (mark.kind === 'hide') each(mark.from, mark.to, line => void line.hides.push({ mark, opens: opens && mark.edge === 'open', heading }))
      else if (mark.kind === 'widget' || mark.kind === 'task' || mark.kind === 'table') each(mark.from, mark.to, line => void (line.shown = true))
    }
  }
  const lone = new Set<Mark>()
  for (const line of lines.values()) {
    if (line.shown || line.to === line.from || !line.hides.every(one => one.opens || one.heading)) continue
    let at = line.from
    for (const { mark } of [...line.hides].sort((a, b) => a.mark.from - b.mark.from)) if (mark.from <= at) at = Math.max(at, mark.to)
    if (at < line.to) continue
    const always = line.hides.filter(one => one.heading)
    // A line of headings' markers alone is not asked about, as nothing on it waits
    const whole = always.length < line.hides.length && waits({ from: line.from, to: line.to })
    for (const { mark } of whole ? line.hides : always) lone.add(mark)
  }
  if (lone.size > 0) for (const element of all) element.marks = element.marks.filter(mark => !lone.has(mark))
}

// The marks of the elements nearest around, each element whole, up to max. Those farthest from it are dropped first and
// one too big for what is left is passed over for smaller ones past it
export function keepNearest(elements: readonly Element[], around: { from: number, to: number }, max: number): Mark[] {
  const distance = (element: Element) => Math.max(0, around.from - element.to, element.from - around.to)
  const kept: Mark[] = []
  for (const element of [...elements].sort((a, b) => distance(a) - distance(b))) {
    if (kept.length + element.marks.length > max) continue
    kept.push(...element.marks)
  }
  return kept
}
