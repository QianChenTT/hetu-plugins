import { type InlineContext, type MarkdownConfig, parser, Table, TaskList } from '@lezer/markdown'

// A note's Markdown links as Lezer parses them, the parser hidden-marks and the editor read notes with: inline links,
// reference links by their definitions and images, outside code, HTML and frontmatter

// A link as written in a note: where it starts and what it names
export type Found = { readonly at: number, readonly target: string }

// Frontmatter from a first line of --- to the next such line, which the parser has no node for
const FRONTMATTER = /^---[ \t]*\r?\n(?:[^]*?\n)?---[ \t]*(?:\r?\n|$)/
// A URL scheme, or // for one with the scheme left out: a link outside the notes folder
const OUTSIDE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i
const ESCAPE = /\\([!-/:-@[-`{-~])/g
// No name at the end: nothing, a folder, . or ..
const FOLDER = /(?:^|\/)\.{0,2}$/
const WIKILINK = /^!?\[\[[^[\]\n]+\]\]/

// The most [ read as a link's start in one paragraph. Lezer looks back or ahead over a paragraph for each, so one crafted
// of them alone would hold the worker for minutes
export const MAX_BRACKETS = 1000

// [[target]] and ![[target]] as nodes of their own, whose brackets Lezer would read as links, and a [ past the most as text
let counting: InlineContext | null = null
let brackets = 0
const Wikilinks: MarkdownConfig = {
  defineNodes: ['WikiLink'],
  parseInline: [{
    name: 'WikiLink',
    parse(cx, next, pos) {
      const bracket = next === 33 ? pos + 1 : pos
      if (cx.char(bracket) !== 91) return -1
      const found = WIKILINK.exec(cx.slice(pos, cx.end))
      if (found !== null) return cx.addElement(cx.elt('WikiLink', pos, pos + found[0].length))
      if (cx !== counting) {
        counting = cx
        brackets = 0
      }
      return ++brackets > MAX_BRACKETS ? bracket + 1 : -1
    },
    before: 'Link',
  }],
}
// No autolinks, so the one URL in a link is what it names
const markdown = parser.configure([Table, TaskList, Wikilinks])

// A destination as the path it names in the notes folder, its <>, escapes and #anchor taken off. Null for one outside
// the folder, the note itself or a folder
function pathOf(destination: string): string | null {
  const bare = (destination.startsWith('<') ? destination.slice(1, -1) : destination).replace(ESCAPE, '$1')
  if (OUTSIDE.test(bare)) return null
  const named = bare.split('#')[0]!
  let target = named
  try {
    target = decodeURIComponent(named)
  } catch {
    // Escapes that don't decode stay as written
  }
  target = target.replaceAll('\\', '/').trim()
  return FOLDER.test(target) ? null : target
}

// A label as CommonMark matches one, null for one that can't be a definition's, as a footnote's
function labelOf(text: string): string | null {
  const label = text.trim().replace(/\s+/g, ' ').toLowerCase()
  return label === '' || label.startsWith('^') ? null : label
}

// The Markdown links of text in the order written, with what each names
export function markdownLinks(text: string): Found[] {
  // Every link has one of these, so most notes need no parse
  if (!text.includes('](') && !text.includes(']:')) return []
  const start = FRONTMATTER.exec(text)?.[0].length ?? 0
  const body = text.slice(start)
  const named: { at: number, destination: string | null, label: string | null }[] = []
  const defined = new Map<string, string>()
  markdown.parse(body).iterate({
    enter({ name, node }) {
      if (name !== 'Link' && name !== 'Image' && name !== 'LinkReference') return
      const written = (child: { from: number, to: number } | null) => (child === null ? null : body.slice(child.from, child.to))
      const destination = written(node.getChild('URL'))
      const bracketed = written(node.getChild('LinkLabel'))?.slice(1, -1) ?? ''
      if (name === 'LinkReference') {
        const label = labelOf(bracketed)
        if (label !== null && destination !== null && !defined.has(label)) defined.set(label, destination)
        return
      }
      // Two marks for a link by label, the brackets around its text. A link with () has four
      const marks = node.getChildren('LinkMark')
      const inner = body.slice(marks[0]!.to, marks[1]!.from)
      const label = marks.length > 2 ? null : labelOf(bracketed.trim() === '' ? inner : bracketed)
      named.push({ at: start + node.from, destination, label })
    },
  })
  const found: Found[] = []
  for (const { at, destination, label } of named) {
    const to = destination ?? (label === null ? undefined : defined.get(label))
    const target = to === undefined ? null : pathOf(to)
    if (target !== null) found.push({ at, target })
  }
  return found
}
