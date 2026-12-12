import { joined } from '../../shared/joined.ts'

// Image embeds as Obsidian writes them, ![[name.png]] and ![alt](path.png), and how each resolves to an image file in
// the notes folder: a wikilink as Obsidian resolves a link, a Markdown path from the note's folder, else from the top

// The extensions hetu's image node takes, the same list as hetu's own
export const IMAGE_EXTENSIONS: readonly string[] = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg']
// The most embeds kept of one note, so one huge note can't fill the view
export const MAX_EMBEDS = 200
// The longest line read for embeds. A note's text is untrusted and the patterns below can backtrack a long way on one
// line of ![ or backticks that never close, so a longer line is skipped whole and no embed is read from it
export const MAX_EMBED_LINE = 4000

export type Embed = { readonly target: string, readonly alt: string | null, readonly kind: 'wiki' | 'markdown' }

// ![[target]], ![[target|alt or size]] and ![alt](path "title") or ![alt](<path with spaces>), on one line
const WIKI = /!\[\[([^[\]\n]+?)\]\]/g
const MARKDOWN = /!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|(?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\s*\)/g
const FENCE = /^\s{0,3}(`{3,}|~{3,})/
const INLINE_CODE = /(`+)[^`\n]*?\1/g
// A size Obsidian reads after the bar, 300 or 300x200, which is no alt text
const SIZE = /^\s*\d+(?:x\d+)?\s*$/
// A URL scheme, or // for one with the scheme left out: an image outside the notes folder
const OUTSIDE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

const fold = (text: string) => text.toLowerCase()

// Whether a path or target names an image by its extension, case not counted
export function isImage(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot !== -1 && dot > path.lastIndexOf('/') && IMAGE_EXTENSIONS.includes(fold(path.slice(dot + 1)))
}

// Whether a Markdown target points outside the notes folder: a web link, a data URL or a file URL
export function isOutside(target: string): boolean {
  return OUTSIDE.test(target)
}

// A Markdown path as written: the angle brackets taken off and %20, %23 and the like decoded one segment at a time. A
// %2F and %5C stay as written so neither becomes a folder separator, and a segment with a malformed escape is kept as written
function markdownPath(raw: string): string {
  const bare = raw.startsWith('<') ? raw.slice(1, -1) : raw
  return bare.split('/').map(segment => {
    try {
      return segment.split(/(%2f|%5c)/i).map((piece, at) => (at % 2 === 1 ? piece : decodeURIComponent(piece))).join('')
    } catch {
      return segment
    }
  }).join('/')
}

// The image embeds of text in the order written, each target once, a code block or inline code left out. An embed of
// a note, or a Markdown target outside the notes folder that names no image, is not an image embed
export function embeds(text: string): Embed[] {
  const found: Embed[] = []
  const seen = new Set<string>()
  const add = (embed: Embed) => {
    const key = `${embed.kind} ${fold(embed.target)}`
    if (seen.has(key)) return
    seen.add(key)
    found.push(embed)
  }
  let fence: string | null = null
  for (const line of text.split('\n')) {
    const opened = FENCE.exec(line)
    if (fence !== null) {
      if (opened !== null && opened[1]!.startsWith(fence)) fence = null
      continue
    }
    if (opened !== null) {
      fence = opened[1]!
      continue
    }
    if (line.length > MAX_EMBED_LINE) continue
    const plain = line.replace(INLINE_CODE, code => ' '.repeat(code.length))
    // In the order written on the line, wikilinks and Markdown images together
    const matches = [
      ...[...plain.matchAll(WIKI)].map(match => ({ at: match.index, embed: wikiEmbed(match[1]!) })),
      ...[...plain.matchAll(MARKDOWN)].map(match => ({ at: match.index, embed: markdownEmbed(match[1]!, match[2]!) })),
    ].sort((a, b) => a.at - b.at)
    for (const { embed } of matches) {
      if (embed === null) continue
      add(embed)
      if (found.length >= MAX_EMBEDS) return found
    }
  }
  return found
}

function wikiEmbed(inner: string): Embed | null {
  const bar = inner.indexOf('|')
  const target = (bar === -1 ? inner : inner.slice(0, bar)).split('#')[0]!.trim()
  if (target === '' || !isImage(target)) return null
  const pieces = bar === -1 ? [] : inner.slice(bar + 1).split('|')
  // The size is the last piece only when it reads as one, the alt is what comes before it
  if (pieces.length > 0 && SIZE.test(pieces[pieces.length - 1]!)) pieces.pop()
  const alt = pieces.join('|').trim()
  return { target, alt: alt === '' ? null : alt, kind: 'wiki' }
}

function markdownEmbed(alt: string, raw: string): Embed | null {
  const target = markdownPath(raw).trim()
  if (target === '') return null
  // A web image shows as outside the notes folder whatever its name, a file in it only when it names an image
  if (!isOutside(target) && !isImage(target)) return null
  return { target, alt: alt.trim() === '' ? null : alt.trim(), kind: 'markdown' }
}

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
// The shortest path first, as Obsidian picks the file nearest the top of the folder, then name order
const nearest = (a: string, b: string) => a.length - b.length || byName(a, b)

// The image files the plugin may read, as listed, and how a target resolves to one of them, case not counted
export class ImageIndex {
  private readonly paths = new Map<string, string>()
  private readonly names = new Map<string, string[]>()

  constructor(listed: Iterable<string> = []) {
    for (const path of listed) {
      if (!isImage(path)) continue
      this.paths.set(fold(path), path)
      const name = fold(nameOf(path))
      this.names.set(name, [...(this.names.get(name) ?? []), path])
    }
    for (const list of this.names.values()) list.sort(nearest)
  }

  get size(): number {
    return this.paths.size
  }

  // The image an embed in the note at notePath names, null for none. A Markdown path is tried from the note's folder,
  // then from the top of the notes folder, and both kinds then as a wikilink resolves: the path or the end of one, a
  // bare name the file of that name nearest the top
  resolve(embed: Embed, notePath: string): string | null {
    if (embed.kind === 'markdown' && isOutside(embed.target)) return null
    const wanted = embed.target.replaceAll('\\', '/')
    if (embed.kind === 'markdown' && !wanted.startsWith('/')) {
      const folder = notePath.includes('/') ? notePath.slice(0, notePath.lastIndexOf('/')) : ''
      const near = joined(folder, wanted)
      const found = near === null ? undefined : this.paths.get(fold(near))
      if (found !== undefined) return found
    }
    const fromTop = joined('', wanted.replace(/^\/+/, ''))
    if (fromTop === null) return null
    const exact = this.paths.get(fold(fromTop))
    if (exact !== undefined) return exact
    const named = this.names.get(fold(nameOf(fromTop))) ?? []
    if (!fromTop.includes('/')) return named[0] ?? null
    return named.find(path => fold(path).endsWith(`/${fold(fromTop)}`)) ?? null
  }
}
