import type { Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { frontmatterEnd } from './frontmatter.ts'

// A note's link definitions, [label]: target, found in the text since the parse reaches no further than the range drawn

// A line up to the : of a definition, after any quote and list markers, with its label
const DEFINITION = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*\[((?:[^[\]\\]|\\.)+)\]:$/
// The longest such line start read. A label holds 999 characters at most
const MAX_HEAD = 1200

// A label as definitions are matched by: its case and how its spaces are written set aside
const named = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase()

// The places each label is written as a definition's, in one pass over the text
function placesIn(doc: Text): Map<string, number[]> {
  const places = new Map<string, number[]>()
  const text = doc.toString()
  for (let at = text.indexOf(']:', frontmatterEnd(doc) + 1); at >= 0;) {
    const from = text.lastIndexOf('\n', at) + 1
    const label = at - from > MAX_HEAD ? undefined : DEFINITION.exec(text.slice(from, at + 2))?.[1]
    if (label !== undefined) {
      const name = named(label)
      const known = places.get(name)
      if (known === undefined) places.set(name, [at])
      else known.push(at)
    }
    const end = text.indexOf('\n', at)
    at = end < 0 ? -1 : text.indexOf(']:', end)
  }
  return places
}

// Each parse's places and what is known of each label, kept while the parse is
const parses = new WeakMap<Tree, { places: Map<string, number[]>, known: Map<string, boolean> }>()

// Whether the note defines the label. A place the parse reached counts only where the parse finds a definition
export function defines(node: SyntaxNode, doc: Text, label: string): boolean {
  let root = node
  while (root.parent !== null) root = root.parent
  const tree = root.toTree()
  let parse = parses.get(tree)
  if (parse === undefined) parses.set(tree, parse = { places: placesIn(doc), known: new Map() })
  const name = named(label)
  let known = parse.known.get(name)
  if (known === undefined) parse.known.set(name, known = parse.places.get(name)?.some(at => at >= root.to || isDefinition(root, at)) ?? false)
  return known
}

function isDefinition(root: SyntaxNode, at: number): boolean {
  for (let node: SyntaxNode | null = root.resolveInner(at, 1); node !== null; node = node.parent) if (node.name === 'LinkReference') return true
  return false
}
