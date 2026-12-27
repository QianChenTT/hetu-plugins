import type { MarkdownConfig } from '@lezer/markdown'
import type { Syntax } from '../syntax.ts'

// ==highlight== as a parser extension, built as GFM's strikethrough is. A single = never opens or closes, so a = b stays
// text. The page's language has its own, since a plugin's code never runs in the page
const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' }
const Highlight: MarkdownConfig = {
  defineNodes: [{ name: 'Highlight' }, { name: 'HighlightMark' }],
  parseInline: [
    {
      name: 'Highlight',
      parse(cx, next, pos) {
        if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1
        const spaceBefore = /\s|^$/.test(cx.slice(pos - 1, pos))
        const spaceAfter = /\s|^$/.test(cx.slice(pos + 2, pos + 3))
        return cx.addDelimiter(HighlightDelim, pos, pos + 2, !spaceAfter, !spaceBefore)
      },
      after: 'Emphasis',
    },
  ],
}

export const highlight: Syntax = {
  parse: Highlight,
  styles: { Highlight: 'highlight' },
  markers: ['HighlightMark'],
  waits: node => node.name === 'Highlight',
  kinds: { Highlight: 'highlight' },
}

// Its run for the format keys and the key Docs and Notion use for it, none of the core's or the editor's
export const formats = Object.freeze({ highlight: { node: 'Highlight', marker: '==' } })
export const formatKeys = Object.freeze({ highlight: 'Mod-Shift-h' })
