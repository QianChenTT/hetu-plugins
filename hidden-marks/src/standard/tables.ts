import type { SyntaxNode } from '@lezer/common'
import type { Page, Syntax } from '../syntax.ts'

// GFM's tables. hetu draws each from its text and shows its markdown while the caret is in it, so only its place is marked:
// its first row to its last. hetu draws it only where its own parse finds the table at exactly that range

// hetu draws over the markers of a quote around a table, so one in a quote whose markdown shows is not marked
function marked(table: SyntaxNode, page: Page): boolean {
  for (let at = table.parent; at !== null; at = at.parent) if (at.name === 'Blockquote' && page.showing(at)) return false
  return true
}

export const tables: Syntax = {
  // Its own text is left as it is. The markers of a quote around it are the quote's
  takes: (node, page) => node.name !== 'QuoteMark' && node.parent?.name === 'Table' && marked(node.parent, page),
  draws(node, page) {
    if (node.name === 'Table' && marked(node, page)) page.add(node, { kind: 'table', from: node.from, to: node.to })
  },
}
