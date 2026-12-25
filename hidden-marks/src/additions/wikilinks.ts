import type { Text } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import type { MarkdownConfig } from '@lezer/markdown'
import type { Syntax } from '../syntax.ts'

// [[target]] and [[target|alias]] on one line, as Obsidian writes them and the links plugin reads them
const WIKILINK = /^\[\[([^[\]\n]+)\]\]/

// Wikilinks as nodes of their own, whose brackets Lezer would read as links
const WikiLink: MarkdownConfig = {
  defineNodes: [{ name: 'WikiLink' }, { name: 'WikiLinkMark' }],
  parseInline: [
    {
      name: 'WikiLink',
      // The marks are the brackets, the first with the target before an alias. A table writes the | between them as \|,
      // so its \ goes with the target. An alias is parsed, so a run in it is drawn and the format keys find it. A name is
      // shown as written, a * or _ in it being a letter of the note's name
      parse(cx, next, pos) {
        if (next !== 91 || cx.char(pos + 1) !== 91) return -1
        const inner = WIKILINK.exec(cx.slice(pos, cx.end))?.[1]
        if (inner === undefined) return -1
        const bar = inner.indexOf('|')
        if (inner.slice(0, bar < 0 ? undefined : bar).trim() === '') return -1
        // An alias of nothing would leave nothing to see
        const at = bar < 0 || inner.slice(bar + 1).trim() === '' ? 0 : bar + 1
        const from = pos + 2 + at
        const to = pos + 2 + inner.length
        return cx.addElement(cx.elt('WikiLink', pos, to + 2, [
          cx.elt('WikiLinkMark', pos, from), ...(at === 0 ? [] : cx.parser.parseInline(inner.slice(at), from)), cx.elt('WikiLinkMark', to, to + 2),
        ]))
      },
      before: 'Link',
    },
  ],
}

// Whether a node of the name lies in node
export function holds(node: SyntaxNode, named: string): boolean {
  let found = false
  node.cursor().iterate(({ name }) => {
    found ||= name === named
    return !found
  })
  return found
}

// Whether pos lies inside a wikilink or its embed and outside the text after its bar: in a bracket, the name or the bar.
// An embed is an image to the parser, which takes a [...] or (...) right after it along, so it ends at its own ]]
function inName(node: SyntaxNode, doc: Text, pos: number): boolean {
  if ((node.name !== 'WikiLink' && node.name !== 'Image') || pos <= node.from || pos >= node.to) return false
  const text = doc.sliceString(node.from, node.to)
  const link = text.startsWith('!') ? text.slice(1) : text
  const found = WIKILINK.exec(link)
  if (found === null) return false
  const inner = found[1]!
  const bar = inner.indexOf('|')
  const alias = bar >= 0 && inner.slice(bar + 1).trim() !== ''
  const name = node.from + text.length - link.length + 2
  if (pos >= name + inner.length + 2) return false
  return !alias || pos < name + bar + 1 || pos > name + inner.length
}

export const wikilinks: Syntax = {
  parse: WikiLink,
  styles: { WikiLink: 'link' },
  markers: ['WikiLinkMark'],
  named: inName,
  kinds: { WikiLink: 'link' },
  // Brackets around a wikilink, which close a link as a link in it would
  plain: node => node.name === 'Link' && holds(node, 'WikiLink'),
}
