import { defineLanguageFacet, ensureSyntaxTree, Language, LanguageSupport, syntaxTree } from '@codemirror/language'
import type { EditorState, Extension, Text } from '@codemirror/state'
import { IterMode, type SyntaxNode } from '@lezer/common'
import { Emoji, GFM, type MarkdownConfig, parser, Subscript, Superscript } from '@lezer/markdown'
import type { EditorClient } from '@hetu/sdk'

// Markdown's markers hidden and its text styled, as marks the drawer draws. Each element's hidden markers, line styles
// and bullet share one group, so an Alt+click on any of it shows the markers together. Each marker says whether it opens
// or closes the element. The text itself never
// changes and the raw view always shows the markers

export type Mark = Parameters<EditorClient['decorate']>[3][number]
type LineStyle = Extract<Mark, { kind: 'line' }>['style']
type MarkStyle = Extract<Mark, { kind: 'mark' }>['style']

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

// [[target]] and [[target|alias]] on one line, as Obsidian writes them and the links plugin reads them
const WIKILINK = /^\[\[([^[\]\n]+)\]\]/
// [^id], as the footnotes plugin reads one
const FOOTNOTE = /^\[\^[^[\]\s]+\]/

// Wikilinks and footnotes' references as nodes of their own, whose brackets Lezer would read as links
const Obsidian: MarkdownConfig = {
  defineNodes: [{ name: 'WikiLink' }, { name: 'WikiLinkMark' }, { name: 'FootnoteReference' }],
  parseInline: [
    {
      name: 'WikiLink',
      // The marks are the brackets, the first with the target before an alias. A table writes the | between them as \|,
      // so its \ goes with the target. What shows is parsed, so a run in it is drawn and the format keys find it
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
          cx.elt('WikiLinkMark', pos, from), ...cx.parser.parseInline(inner.slice(at), from), cx.elt('WikiLinkMark', to, to + 2),
        ]))
      },
      before: 'Link',
    },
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

// The markdown the editor parses notes with, GFM and its extensions, ==highlight==, wikilinks and footnotes, as a bare parser: the editor's
// keys, completions and the HTML it reads inside a note are the page's and never reach a mark
export function markdownSupport(): Extension {
  return new LanguageSupport(new Language(defineLanguageFacet(), parser.configure([GFM, Subscript, Superscript, Emoji, Highlight, Obsidian]), [], 'markdown'))
}

const inlineStyles: Readonly<Record<string, MarkStyle>> = Object.freeze({
  Emphasis: 'em',
  StrongEmphasis: 'strong',
  Strikethrough: 'strike',
  Highlight: 'highlight',
  InlineCode: 'code',
  Link: 'link',
  WikiLink: 'link',
})

// Markers hidden whole, each one of the element its parent is
const hiddenNodes = new Set(['EmphasisMark', 'StrikethroughMark', 'HighlightMark', 'LinkMark', 'CodeInfo', 'LinkTitle', 'CodeMark', 'WikiLinkMark'])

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

// A note's YAML frontmatter, from a first line of --- to the next such line: where that line ends, -1 for a note with
// none. The parser has no node for it and reads its lines as a rule, text and a heading
const FENCE = /^---[ \t]*$/
export function frontmatterEnd(doc: Text): number {
  if (doc.lines === 1 || !FENCE.test(doc.line(1).text)) return -1
  let end = doc.line(1).to
  for (const line of doc.iterLines(2)) {
    end += 1 + line.length
    if (FENCE.test(line)) return end
  }
  return -1
}

// How long one call may parse to reach the ranges asked for. Whatever isn't parsed yet comes on a later call
const PARSE_MS = 50

// An element's span and the marks drawn for it, which are kept or dropped together
export type Element = { from: number, to: number, marks: Mark[] }
// What names an element's group: the node it is and its span
export type Named = { name: string, from: number, to: number }

// The quote a quote marker belongs to, which on a line after the first is its paragraph's parent
function quoteOf(node: SyntaxNode): SyntaxNode {
  for (let at = node.parent; at !== null; at = at.parent) if (at.name === 'Blockquote') return at
  return node
}

// The elements whose markdown the human may choose to show in the plugin's settings, by the node each is
const kindOf: Readonly<Record<string, string>> = Object.freeze({
  StrongEmphasis: 'bold', Emphasis: 'italic', Strikethrough: 'strike', InlineCode: 'code', Highlight: 'highlight', ListItem: 'bullet',
  Blockquote: 'quote', HorizontalRule: 'rule', Link: 'link', WikiLink: 'link', Image: 'link', FencedCode: 'fence',
})
export const elementKinds = Object.freeze(['bold', 'italic', 'strike', 'code', 'highlight', 'heading', 'bullet', 'quote', 'rule', 'link', 'fence'] as const)
export type ElementKind = typeof elementKinds[number]

// What Lezer reads as a link and isn't one: brackets around a wikilink or a footnote's reference, which close a link as
// a link in it would, and a footnote's definition of one word
function noLink(node: SyntaxNode, text: (from: number, to: number) => string): boolean {
  if (node.name === 'LinkReference') return text(node.from, node.from + 2) === '[^'
  if (node.name !== 'Link') return false
  let found = false
  node.cursor().iterate(({ name }) => {
    found ||= name === 'WikiLink' || name === 'FootnoteReference'
    return !found
  })
  return found
}

// The elements in the ranges given, each element's hidden markers in the group groupOf names. An element of a kind in
// shown keeps its style and hides nothing
export function hiddenMarks(
  state: EditorState, ranges: readonly { from: number, to: number }[], groupOf: (element: Named) => string, shown: ReadonlySet<ElementKind> = new Set(),
): Element[] {
  const showing = (owner: SyntaxNode) => shown.has((/Heading\d$/.test(owner.name) ? 'heading' : kindOf[owner.name]) as ElementKind)
  const elements = new Map<string, Element>()
  const groups = new Map<string, string>()
  const elementOf = (node: SyntaxNode) => {
    const key = `${node.name} ${node.from}`
    let element = elements.get(key)
    if (element === undefined) elements.set(key, element = { from: node.from, to: node.to, marks: [] })
    return element
  }
  const groupFor = (owner: SyntaxNode) => {
    const key = `${owner.name} ${owner.from}`
    let group = groups.get(key)
    if (group === undefined) groups.set(key, group = groupOf({ name: owner.name, from: owner.from, to: owner.to }))
    return group
  }
  const text = (from: number, to: number) => state.doc.sliceString(from, to)
  const hide = (owner: SyntaxNode, from: number, to: number, edge?: 'open' | 'close') => {
    if (to <= from || showing(owner) || noLink(owner, text)) return
    const group = groupFor(owner)
    elementOf(owner).marks.push(edge === undefined ? { kind: 'hide', from, to, group } : { kind: 'hide', from, to, group, edge })
  }
  // A marker at its element's start opens it and any other closes it
  const edgeAt = (owner: SyntaxNode, from: number) => (from === owner.from ? 'open' : 'close')
  // A line style shares its element's group, so the element's text is the element on an Alt+click too
  const line = (owner: SyntaxNode, at: number, style: LineStyle) => {
    elementOf(owner).marks.push({ kind: 'line', from: state.doc.lineAt(at).from, style, group: groupFor(owner) })
  }
  // A callout's [!type] after the quote's first quote marker: where it starts and ends, with its fold sign and the
  // spaces before the title, its type and whether a title follows. Null for a quote that is no callout. The parser reads [!type] as a
  // link, which is left unmarked
  const calloutOf = (quote: SyntaxNode): { start: number, end: number, type: string, titled: boolean } | null => {
    const marker = quote.firstChild
    if (quote.name !== 'Blockquote' || marker?.name !== 'QuoteMark') return null
    const at = text(marker.to, marker.to + 1) === ' ' ? marker.to + 1 : marker.to
    const rest = text(at, state.doc.lineAt(quote.from).to)
    const found = CALLOUT.exec(rest)
    if (found === null) return null
    return { start: at, end: at + found[0].length, type: found[1]!, titled: rest.length > found[0].length }
  }
  const end = ranges.reduce((most, range) => Math.max(most, range.to), 0)
  const tree = ensureSyntaxTree(state, end, PARSE_MS) ?? syntaxTree(state)
  const frontmatter = frontmatterEnd(state.doc)

  for (const { from, to } of ranges) {
    // Frontmatter's lines inside the range drawn as code, each --- muted. It hides nothing, so its marks need no group
    for (let at = from; at <= Math.min(frontmatter, to);) {
      const each = state.doc.lineAt(at)
      const key = `Frontmatter ${each.from}`
      if (!elements.has(key)) {
        const marks: Mark[] = [{ kind: 'line', from: each.from, style: 'codeblock' }]
        if (each.from === 0 || each.to === frontmatter) marks.push({ kind: 'mark', from: each.from, to: each.to, style: 'muted' })
        elements.set(key, { from: each.from, to: each.to, marks })
      }
      at = each.to + 1
    }
    tree.iterate({
      from,
      to,
      mode: IterMode.IgnoreMounts,
      enter(ref) {
        const node = ref.node
        const name = node.name
        const parent = node.parent ?? node
        // What the parser reads in frontmatter is none of it markdown
        if (node.parent !== null && node.from <= frontmatter) return false
        // A callout's marker is hidden with its quote marker below, so the link the parser reads in it is no link
        if (name === 'Link') {
          const quote = quoteOf(node)
          const end = calloutOf(quote)?.end ?? null
          if (end !== null && node.to <= end && node.from >= (quote.firstChild?.to ?? end)) return false
        }
        const heading = /^(ATXHeading|SetextHeading)(\d)$/.exec(name)
        if (heading !== null) {
          line(node, node.from, `h${heading[2]}` as LineStyle)
          // An anchor like {#ex} at the end of a heading is a marker too
          const anchor = /\s*\{#[\w-]+\}\s*$/.exec(text(node.from, node.to))
          if (anchor !== null) hide(node, node.to - anchor[0].length, node.to, 'close')
        }
        const style = inlineStyles[name]
        if (style !== undefined && node.to > node.from && !noLink(node, text)) elementOf(node).marks.push({ kind: 'mark', from: node.from, to: node.to, style })
        if (hiddenNodes.has(name)) return void hide(parent, node.from, node.to, name === 'CodeInfo' ? 'open' : edgeAt(parent, node.from))
        switch (name) {
          case 'HeaderMark': {
            if (parent.name.startsWith('Setext')) hide(parent, node.from, node.to, 'close')
            else if (node.from === state.doc.lineAt(node.from).from) {
              // The opening #'s and the space after them
              hide(parent, node.from, text(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to, 'open')
            } else {
              // Closing #'s and the space before them
              hide(parent, text(node.from - 1, node.from) === ' ' ? node.from - 1 : node.from, node.to, 'close')
            }
            break
          }
          case 'URL':
            if (parent.name === 'Link' || parent.name === 'Image') hide(parent, node.from, node.to, 'close')
            break
          case 'Escape':
            hide(node, node.from, node.from + 1, 'open')
            break
          case 'QuoteMark': {
            const quote = quoteOf(node)
            // The quote marker and the space after it, with a callout's marker on the quote's first line, in one range so
            // the caret meets a single marker
            const callout = quote.firstChild?.from === node.from ? calloutOf(quote) : null
            // A callout with no title shows its type as the title, as Obsidian does, in a widget over its [!type]. hetu's
            // drawer draws a widget only over a range, so the quote marker is hidden apart
            const title = callout === null || callout.titled || showing(quote) ? null : titleOf(callout.type)
            if (title === null) {
              hide(quote, node.from, callout?.end ?? (text(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to), 'open')
            } else {
              hide(quote, node.from, callout!.start, 'open')
              elementOf(quote).marks.push({ kind: 'widget', from: callout!.start, to: callout!.end, text: title, group: groupFor(quote) })
            }
            line(quote, node.from, 'quote')
            break
          }
          case 'ListMark':
            if (parent.parent?.name === 'BulletList' && !showing(parent)) elementOf(node).marks.push({ kind: 'widget', from: node.from, to: node.to, text: '•', group: groupFor(parent) })
            break
          case 'HorizontalRule':
            hide(node, node.from, node.to)
            line(node, node.from, 'rule')
            break
          case 'FencedCode':
            // Only its lines inside the range, as a block may be longer than any viewport
            for (let at = Math.max(node.from, from); at <= Math.min(node.to, to);) {
              const each = state.doc.lineAt(at)
              line(node, each.from, 'codeblock')
              at = each.to + 1
            }
            break
        }
      },
    })
  }
  return [...elements.values()]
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
