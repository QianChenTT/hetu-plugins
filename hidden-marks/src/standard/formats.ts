// The runs the format keys make that the standard has, each by its node and marker

export const formats = Object.freeze({
  bold: { node: 'StrongEmphasis', marker: '**' },
  italic: { node: 'Emphasis', marker: '*' },
  strike: { node: 'Strikethrough', marker: '~~' },
  code: { node: 'InlineCode', marker: '`' },
})

// The keys Docs and Notion use for each, none of them the core's or the editor's
export const formatKeys = Object.freeze({ bold: 'Mod-b', italic: 'Mod-i', strike: 'Mod-Shift-s', code: 'Mod-e' })

// A line's block markers: quotes, then a list item's bullet or number and its task box, or a heading's #'s
export const BLOCK = /^(?:\s*>\s?)*\s*(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?|#{1,6}(?:\s+|$))?/
export const codeNodes = new Set(['InlineCode', 'FencedCode', 'CodeBlock'])
