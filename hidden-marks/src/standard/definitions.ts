import type { Text } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import type { Page } from '../syntax.ts'
import { frontmatterEnd } from './frontmatter.ts'

// A note's link definitions, [label]: target. Their places are found in the text, then the parse is read there alone

// A line up to the : of a definition, after any quote and list markers, with its label
const DEFINITION = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*\[((?:[^[\]\\]|\\.)+)\]:$/
// The longest such line start read. A label holds 999 characters at most
const MAX_HEAD = 1200
// The most places the parse is read at in one pass over a note's marks
const MAX_READ = 200
const CONTAINERS = new Set(['Document', 'Blockquote', 'BulletList', 'OrderedList', 'ListItem'])

// A label as definitions are matched by: its case and how its spaces are written set aside
const labelKey = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase()

// Each place that may be a definition's in a piece of text, kept as long as the piece, which a change elsewhere leaves
type Place = { at: number, key: string }
const pieces = new WeakMap<Text, readonly Place[]>()
function placesIn(piece: Text): readonly Place[] {
  let places = pieces.get(piece)
  if (places !== undefined) return places
  const found: Place[] = []
  pieces.set(piece, places = found)
  let from = 0
  for (const line of piece.iterLines()) {
    const at = line.indexOf(']:')
    const label = at < 0 || at > MAX_HEAD ? undefined : DEFINITION.exec(line.slice(0, at + 2))?.[1]
    if (label !== undefined) found.push({ at: from + at, key: labelKey(label) })
    from += line.length + 1
  }
  return places
}

// What one pass over a note's marks knows of each label and how many more places it may read
const passes = new WeakMap<Page, { known: Map<string, boolean>, left: number }>()

// Whether the note defines the label, as the parse reads it. A definition not parsed yet counts on a later pass
export function defines(page: Page, label: string): boolean {
  let pass = passes.get(page)
  if (pass === undefined) passes.set(page, pass = { known: new Map(), left: MAX_READ })
  const key = labelKey(label)
  let known = pass.known.get(key)
  if (known === undefined) pass.known.set(key, known = find(page, key, pass))
  return known
}

function find(page: Page, key: string, pass: { left: number }): boolean {
  // Places before it are known to be no definition, as a block is read once
  let next = frontmatterEnd(page.doc) + 1
  const walk = (text: Text, from: number): boolean => {
    let at = from
    if (text.children !== null) {
      for (const child of text.children) {
        if (at + child.length >= next && walk(child, at)) return true
        at += child.length + 1
      }
      return false
    }
    for (const place of placesIn(text)) {
      at = from + place.at
      if (place.key !== key || at < next) continue
      // Past a target on the next line
      const tree = pass.left-- > 0 ? page.parsed(Math.min(at + MAX_HEAD, page.doc.length)) : null
      if (tree === null) return false
      let block: SyntaxNode = tree.resolveInner(at, 1)
      while (block.name !== 'LinkReference' && block.parent !== null && !CONTAINERS.has(block.parent.name)) block = block.parent
      if (block.name === 'LinkReference') return true
      next = block.to
    }
    return false
  }
  return walk(page.doc, 0)
}
