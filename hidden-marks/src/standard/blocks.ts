import type { SyntaxNode } from '@lezer/common'
import type { LineStyle, Syntax } from '../syntax.ts'

// CommonMark's blocks: headings, quotes, bullets, rules and code fences

// The quote a quote marker belongs to, which on a line after the first is its paragraph's parent
export function quoteOf(node: SyntaxNode): SyntaxNode {
  for (let at = node.parent; at !== null; at = at.parent) if (at.name === 'Blockquote') return at
  return node
}

export const HEADING = /^(ATXHeading|SetextHeading)(\d)$/
const headings = Object.fromEntries([1, 2, 3, 4, 5, 6].flatMap(level => [[`ATXHeading${level}`, 'heading'], [`SetextHeading${level}`, 'heading']]))

export const blocks: Syntax = {
  kinds: { ...headings, ListItem: 'bullet', Blockquote: 'quote', HorizontalRule: 'rule', FencedCode: 'fence' },
  // A setext underline being typed may yet be a bullet or text, so it shows and the line above stays text while it
  // waits. A rule being typed shows as typed too, as hiding it would hide the caret's line whole
  waits: node => node.name.startsWith('SetextHeading') || node.name === 'HorizontalRule',
  lineOpeners: [...[1, 2, 3, 4, 5, 6].map(level => `ATXHeading${level}`), 'Blockquote'],
  draws(node, page, { from, to }) {
    const parent = node.parent ?? node
    const heading = HEADING.exec(node.name)
    if (heading !== null) page.line(node, node.from, `h${heading[2]}` as LineStyle)
    switch (node.name) {
      case 'HeaderMark': {
        if (parent.name.startsWith('Setext')) page.hide(parent, node.from, node.to, 'close')
        // The first opens it, in a quote too, where it doesn't start its line
        else if (node.from === parent.from) {
          // The opening #'s and the space after them
          page.hide(parent, node.from, page.text(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to, 'open')
        } else {
          // Closing #'s and the space before them
          page.hide(parent, page.text(node.from - 1, node.from) === ' ' ? node.from - 1 : node.from, node.to, 'close')
        }
        break
      }
      case 'CodeInfo':
        page.hide(parent, node.from, node.to, 'open')
        break
      case 'QuoteMark': {
        // The quote marker and the space after it
        const quote = quoteOf(node)
        page.hide(quote, node.from, page.text(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to, 'open')
        page.line(quote, node.from, 'quote')
        break
      }
      case 'ListMark':
        if (parent.parent?.name === 'BulletList' && !page.showing(parent)) page.add(node, { kind: 'widget', from: node.from, to: node.to, text: '•', group: page.group(parent) })
        break
      case 'HorizontalRule':
        page.hide(node, node.from, node.to)
        page.line(node, node.from, 'rule')
        break
      case 'FencedCode':
        // Only its lines inside the range, as a block may be longer than any viewport
        for (let at = Math.max(node.from, from); at <= Math.min(node.to, to);) {
          const each = page.doc.lineAt(at)
          page.line(node, each.from, 'codeblock')
          at = each.to + 1
        }
        break
    }
  },
}
