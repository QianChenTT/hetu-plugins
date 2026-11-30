import type { MarkdownConfig } from '@lezer/markdown'
import type { Syntax } from '../syntax.ts'
import { holds } from './wikilinks.ts'

// [^id], as the footnotes plugin reads one
const FOOTNOTE = /^\[\^[^[\]\s]+\]/

// Footnotes' references as nodes of their own, whose brackets Lezer would read as links
const FootnoteReference: MarkdownConfig = {
  defineNodes: [{ name: 'FootnoteReference' }],
  parseInline: [
    {
      name: 'FootnoteReference',
      // A ! before one is text, not an image's, but for ![^words](url)
      parse(cx, next, pos) {
        const from = next === 33 ? pos + 1 : pos
        if (cx.char(from) !== 91 || cx.char(from + 1) !== 94) return -1
        const found = FOOTNOTE.exec(cx.slice(from, cx.end))
        if (found === null) return -1
        const to = from + found[0].length
        if (from > pos && cx.char(to) === 40) return -1
        return cx.addElement(cx.elt('FootnoteReference', from, to))
      },
      before: 'Link',
    },
  ],
}

export const footnotes: Syntax = {
  parse: FootnoteReference,
  // Brackets around a footnote's reference, which close a link as a link in it would, and a footnote's definition of one word
  plain(node, page) {
    if (node.name === 'LinkReference') return page.text(node.from, node.from + 2) === '[^'
    return node.name === 'Link' && holds(node, 'FootnoteReference')
  },
}
