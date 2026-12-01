import type { SyntaxNode } from '@lezer/common'
import { quoteOf } from '../standard/blocks.ts'
import type { Page, Syntax } from '../syntax.ts'

// A callout's marker as Obsidian writes it at the start of a quote: [!type], a fold sign - or + and the spaces before
// the title, which stays visible. A ( or [ right after it makes it a link
const CALLOUT = /^\[!([^\]\s]+)\](?![([])[-+]?[ \t]*/
// The most of a type a title widget shows
const MAX_TITLE = 64

// A callout's type as the title Obsidian shows for one with none, its first letter upper case. Null for a type holding
// anything but letters, digits, - and _, which a widget won't draw
function titleOf(type: string): string | null {
  if (!/^[\p{L}\p{N}_-]+$/u.test(type)) return null
  const title = type.slice(0, MAX_TITLE)
  return title.charAt(0).toUpperCase() + title.slice(1)
}

// A callout's [!type] after the quote's first quote marker: where it starts and ends, with its fold sign and the
// spaces before the title, its type and whether a title follows. Null for a quote that is no callout. The parser reads [!type] as a
// link, which is left unmarked
function calloutOf(quote: SyntaxNode, page: Page): { start: number, end: number, type: string, titled: boolean } | null {
  const marker = quote.firstChild
  // A table's first row may read as one
  if (quote.name !== 'Blockquote' || marker?.name !== 'QuoteMark' || marker.nextSibling?.name === 'Table') return null
  const at = page.text(marker.to, marker.to + 1) === ' ' ? marker.to + 1 : marker.to
  const rest = page.text(at, page.doc.lineAt(quote.from).to)
  const found = CALLOUT.exec(rest)
  if (found === null) return null
  return { start: at, end: at + found[0].length, type: found[1]!, titled: rest.length > found[0].length }
}

export const callouts: Syntax = {
  takes(node, page) {
    if (node.name !== 'Link' && node.name !== 'QuoteMark') return false
    const quote = quoteOf(node)
    // A callout's marker is hidden with its quote marker below, so the link the parser reads in it is no link
    if (node.name === 'Link') {
      const end = calloutOf(quote, page)?.end ?? null
      return end !== null && node.to <= end && node.from >= (quote.firstChild?.to ?? end)
    }
    // The quote marker with a callout's marker on the quote's first line, in one range so the caret meets a single marker
    const callout = quote.firstChild?.from === node.from ? calloutOf(quote, page) : null
    if (callout === null) return false
    // A callout with no title shows its type as the title, as Obsidian does, in a widget over its [!type]. hetu's
    // drawer draws a widget only over a range, so the quote marker is hidden apart
    const title = callout.titled || page.showing(quote) ? null : titleOf(callout.type)
    if (title === null) {
      page.hide(quote, node.from, callout.end, 'open')
    } else {
      page.hide(quote, node.from, callout.start, 'open')
      page.add(quote, { kind: 'widget', from: callout.start, to: callout.end, text: title, group: page.group(quote) })
    }
    page.line(quote, node.from, 'quote')
    return true
  },
}
