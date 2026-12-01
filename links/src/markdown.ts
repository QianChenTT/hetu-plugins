import { type ChangedRange, type Tree, TreeFragment } from '@lezer/common'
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

// The most [ read as a link's start in one paragraph, and the most characters the [ of one paragraph and of one note have
// Lezer look over, up to the paragraph's length for each
export const MAX_BRACKETS = 1000
const MAX_LOOKED = { paragraph: 50_000_000, note: 200_000_000 }
// The most quotes and lists inside one another read for links
const MAX_DEPTH = 100

// The characters looked over in the note being parsed. The paragraph being read, the [ read in it so far and those of them still open
let looked = 0
let paragraph: InlineContext | null = null
let brackets = 0
let open = 0

const Wikilinks: MarkdownConfig = {
  defineNodes: ['WikiLink', { name: 'DeepText', block: true }],
  // A line nested too deep, since Lezer's time grows with the square of the depth
  parseBlock: [{
    name: 'DeepText',
    parse(cx, line) {
      if (cx.depth <= MAX_DEPTH) return false
      cx.addElement(cx.elt('DeepText', cx.lineStart + line.pos, cx.lineStart + line.text.length))
      cx.nextLine()
      return true
    },
    before: 'LinkReference',
  }],
  // [[target]] and ![[target]] as nodes of their own, whose brackets Lezer would read as links. A [ past the most is text,
  // as is a ] that closes none, for which Lezer looks back over the whole paragraph
  parseInline: [{
    name: 'WikiLink',
    parse(cx, next, pos) {
      if (cx !== paragraph) {
        paragraph = cx
        brackets = open = 0
      }
      if (next === 93) {
        if (open === 0) return pos + 1
        open--
        return -1
      }
      const bracket = next === 33 ? pos + 1 : pos
      if (cx.char(bracket) !== 91) return -1
      const found = WIKILINK.exec(cx.slice(pos, cx.end))
      if (found !== null) return cx.addElement(cx.elt('WikiLink', pos, pos + found[0].length))
      const length = cx.end - cx.offset
      if (++brackets > MAX_BRACKETS || brackets * length > MAX_LOOKED.paragraph || looked + length > MAX_LOOKED.note) return bracket + 1
      looked += length
      open++
      return -1
    },
    before: 'Link',
  }],
}
// No autolinks, so the one URL in a link is what it names. No emphasis, which no link depends on and whose markers Lezer
// looks back over for each other marker and each ]
const markdown = parser.configure([Table, TaskList, Wikilinks, { remove: ['Emphasis'] }])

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

// A note's text after its frontmatter parsed, start where that is in the note
export type Parsed = { readonly start: number, readonly body: string, readonly tree: Tree }
// The last parse and the changes of the text since, listed as a ChangeSet of CodeMirror's lists them
export type Before = {
  readonly parsed: Parsed
  readonly since: { iterChangedRanges(each: (fromA: number, toA: number, fromB: number, toB: number) => void): void }
}

// The blocks no change since before reached are taken from it as they were read
export function parseNote(text: string, before?: Before): Parsed {
  const start = FRONTMATTER.exec(text)?.[0].length ?? 0
  const body = text.slice(start)
  looked = 0
  const tree = markdown.parse(body, before === undefined ? [] : keptOf(before, start))
  paragraph = null
  return { start, body, tree }
}

// None once a change reached the frontmatter or one came or went
function keptOf({ parsed, since }: Before, start: number): readonly TreeFragment[] {
  const changes: ChangedRange[] = []
  since.iterChangedRanges((fromA, toA, fromB, toB) => void changes.push({ fromA: fromA - start, toA: toA - start, fromB: fromB - start, toB: toB - start }))
  if (parsed.start !== start || changes.some(change => change.fromA < 0)) return []
  return TreeFragment.applyChanges(TreeFragment.addTree(parsed.tree), changes)
}

type Range = { readonly from: number, readonly to: number }
// An inline link, [text](target): where it is, where its text is and what it names
export type Inline = { readonly link: Range, readonly text: Range, readonly target: string }

// The inline links with a text that reach into from..to, in the order written, none of them inside an image
export function inlineLinks({ start, body, tree }: Parsed, from: number, to: number): Inline[] {
  const found: Inline[] = []
  tree.iterate({
    from: Math.max(0, from - start),
    to: to - start,
    enter({ name, node }) {
      if (name === 'Image') return false
      const url = name === 'Link' ? node.getChild('URL') : null
      if (url === null) return
      const [open, close] = node.getChildren('LinkMark')
      const target = pathOf(body.slice(url.from, url.to))
      if (target === null || body.slice(open!.to, close!.from).trim() === '') return
      found.push({ link: { from: start + node.from, to: start + node.to }, text: { from: start + open!.to, to: start + close!.from }, target })
    },
  })
  return found
}

// The Markdown links of text in the order written, with what each names
export function markdownLinks(text: string): Found[] {
  // Every link has one of these, so most notes need no parse
  if (!text.includes('](') && !text.includes(']:')) return []
  const { start, body, tree } = parseNote(text)
  const named: { at: number, destination: string | null, label: string | null }[] = []
  const defined = new Map<string, string>()
  tree.iterate({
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
