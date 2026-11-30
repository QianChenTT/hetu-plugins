import { joined } from '../../shared/joined.ts'
import { type Found, markdownLinks } from './markdown.ts'

// Wikilinks as Obsidian writes them and the index of every note's links, wikilinks resolved to notes as Obsidian resolves
// them: by the path from the notes folder, else by the note's name alone, case not counted. A Markdown link is a path
// from the note's folder, else from the notes folder

export const NOTE = '.md'
// The most links kept of one note, so one huge note can't fill the index
export const MAX_LINKS = 1000
// The most old paths kept of one note, each looked for in every note's links on a draw
export const MAX_OLD = 20

// [[target]], [[target|alias]], [[target#heading]] and ![[embed]], on one line
const WIKILINK = /!?\[\[([^[\]\n]+?)\]\]/g
const FENCE = /^\s{0,3}(`{3,}|~{3,})/
const INLINE_CODE = /(`+)[^`\n]*?\1/g

// The target of each wikilink in text, in the order written, a code block or inline code left out. A link to a heading
// of the note itself names no note and is left out too
export function wikilinks(text: string): Found[] {
  const found: Found[] = []
  let fence: string | null = null
  let next = 0
  for (const line of text.split('\n')) {
    const start = next
    next += line.length + 1
    const opened = FENCE.exec(line)
    if (fence !== null) {
      if (opened !== null && opened[1]!.startsWith(fence)) fence = null
      continue
    }
    if (opened !== null) {
      fence = opened[1]!
      continue
    }
    for (const match of line.replace(INLINE_CODE, code => ' '.repeat(code.length)).matchAll(WIKILINK)) {
      const target = match[1]!.split('|')[0]!.split('#')[0]!.trim()
      if (target === '') continue
      found.push({ at: start + match.index, target })
      if (found.length >= MAX_LINKS) return found
    }
  }
  return found
}

// A name's letters may be stored composed or decomposed, macOS's often decomposed, so both fold to one form
const fold = (text: string) => text.normalize('NFC').toLowerCase()
const withoutNote = (path: string) => (fold(path).endsWith(NOTE) ? path.slice(0, -NOTE.length) : path)
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
// The shortest path first, as Obsidian picks the note nearest the top of the folder, then name order
const nearest = (a: string, b: string) => fold(a).length - fold(b).length || byName(a, b)
// What the index knows a note by: its path in one form of its letters, its case kept, since two notes may differ in it
const keyOf = (path: string) => path.normalize('NFC')
// A name ending in an extension of letters and maybe digits that is not a note's, as an image's or a PDF's
const isFile = (target: string) => !fold(target).endsWith(NOTE) && /\.(?=\d*[a-z])[a-z\d]{1,8}$/i.test(target)

type Link = { readonly kind: 'wiki' | 'markdown', readonly target: string }
type Note = { readonly path: string, readonly links: readonly Link[] }

// A note's wikilinks and Markdown links in the order written, up to the most kept
function linksOf(text: string): Link[] {
  const wiki = wikilinks(text).map(found => ({ ...found, kind: 'wiki' as const }))
  const markdown = markdownLinks(text).map(found => ({ ...found, kind: 'markdown' as const }))
  return [...wiki, ...markdown].sort((a, b) => a.at - b.at).slice(0, MAX_LINKS).map(({ kind, target }) => ({ kind, target }))
}

export type Outgoing = { target: string, path: string | null }
// The note a link in the note at from names, null for none
type Resolve = (link: Link, from: string) => string | null
// A path a note was moved from and, once another note is there, the keys of the notes that named it until then, whose
// links alone are still known to mean the moved one. Null while none is there
type Old = { readonly path: string, named: ReadonlySet<string> | null }
// The names a note had before it was moved and the notes that still name one of them, in name order
export type OldNames = { readonly names: readonly string[], readonly notes: readonly string[] }
type Built = { resolve: Resolve, back: Map<string, string[]> }

function resolver(listed: Iterable<string>): Resolve {
  const paths = new Map<string, string>()
  const names = new Map<string, string[]>()
  for (const path of listed) {
    paths.set(fold(withoutNote(path)), path)
    const name = fold(withoutNote(nameOf(path)))
    names.set(name, [...(names.get(name) ?? []), path])
  }
  for (const list of names.values()) list.sort(nearest)
  const wikilink = (target: string): string | null => {
    const wanted = fold(withoutNote(target.replaceAll('\\', '/').replace(/^\/+/, '')))
    const exact = paths.get(wanted)
    if (exact !== undefined) return exact
    const named = names.get(nameOf(wanted)) ?? []
    if (!wanted.includes('/')) return named[0] ?? null
    return named.find(path => fold(withoutNote(path)).endsWith(`/${wanted}`)) ?? null
  }
  const at = (folder: string, target: string) => {
    const path = joined(folder, target)
    return path === null ? null : paths.get(fold(withoutNote(path))) ?? null
  }
  const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
  return ({ kind, target }, from) => {
    if (kind === 'wiki') return wikilink(target)
    return (target.startsWith('/') ? null : at(folderOf(from), target)) ?? at('', target)
  }
}

// Every note's links as written, and from them how a link resolves and the notes linking to each note, worked out again
// only after the notes changed
export class LinkIndex {
  private readonly notes = new Map<string, Note>()
  private built: Built | null = null
  // The old paths of each note hetu moved, by the note's key, for this run only
  private readonly olds = new Map<string, Old[]>()

  set(path: string, text: string): void {
    const key = keyOf(path)
    if (!this.notes.has(key)) this.comes(key)
    this.notes.set(key, { path, links: linksOf(text) })
    this.built = null
  }

  remove(path: string): void {
    if (this.notes.delete(keyOf(path))) this.built = null
  }

  paths(): string[] {
    return [...this.notes.values()].map(note => note.path)
  }

  // The note a wikilink's target names, null for none. A target with a folder matches the path from the notes folder or
  // the end of one, a bare name the note of that name nearest the top
  resolve(target: string): string | null {
    return this.build().resolve({ kind: 'wiki', target }, '')
  }

  // hetu moved the note at from to the path to, told once the index holds it there. Its old paths go along but for the
  // one it is at again
  moved(from: string, to: string): void {
    const [before, after] = [keyOf(from), keyOf(to)]
    const olds = (this.olds.get(before) ?? []).filter(old => keyOf(old.path) !== after && keyOf(old.path) !== before)
    this.olds.delete(before)
    if (before !== after) olds.push({ path: from, named: this.notes.has(before) ? this.naming(from, to) : null })
    this.olds.set(after, olds.slice(-MAX_OLD))
  }

  // The notes that still name an old path of the note at path
  oldNames(path: string): OldNames {
    const names: string[] = []
    const keys = new Set<string>()
    for (const old of this.olds.get(keyOf(path)) ?? []) {
      const naming = [...this.naming(old.path, path)].filter(key => old.named === null || old.named.has(key))
      if (naming.length > 0) names.push(old.path)
      for (const key of naming) keys.add(key)
    }
    return { names, notes: [...keys].map(key => this.notes.get(key)!.path).sort(byName) }
  }

  // The notes linking to path, in name order, the note itself left out
  backlinks(path: string): string[] {
    return this.build().back.get(keyOf(path)) ?? []
  }

  // What path links to in the order written, each once: a note's path, or the target as written for a link to no note. A
  // Markdown link to a file that is no note is left out
  outgoing(path: string): Outgoing[] {
    const seen = new Set<string>()
    const out: Outgoing[] = []
    const { resolve } = this.build()
    for (const link of this.notes.get(keyOf(path))?.links ?? []) {
      const found = resolve(link, path)
      if (found === null && link.kind === 'markdown' && isFile(link.target)) continue
      const key = found ?? `?${fold(link.target)}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ target: link.target, path: found })
    }
    return out
  }

  // A note new to the index. With no move told it is another note than one moved to its path before, and the notes that
  // name an old path it comes to are kept as they are now
  private comes(key: string): void {
    this.olds.delete(key)
    for (const [to, olds] of this.olds) {
      for (const old of olds) {
        if (old.named === null && keyOf(old.path) === key) old.named = this.naming(old.path, to)
      }
    }
  }

  // The keys of the notes with a link that would lead to old were a note there, and does not lead to the note now at
  // path. That note's own links are read from the folder of old too
  private naming(old: string, path: string): Set<string> {
    const { resolve } = this.build()
    const before = resolver([...this.paths().filter(each => keyOf(each) !== keyOf(old)), old])
    const now = this.notes.get(keyOf(path))
    const keys = new Set<string>()
    for (const [key, note] of this.notes) {
      const froms = note === now ? [note.path, old] : [note.path]
      if (note.links.some(link => froms.some(from => before(link, from) === old) && (now === undefined || resolve(link, note.path) !== now.path))) keys.add(key)
    }
    return keys
  }

  private build(): Built {
    if (this.built !== null) return this.built
    const resolve = resolver(this.paths())
    const back = new Map<string, string[]>()
    for (const { path, links } of this.notes.values()) {
      const to = new Set<string>()
      for (const link of links) {
        const found = resolve(link, path)
        if (found !== null && found !== path) to.add(keyOf(found))
      }
      for (const each of to) back.set(each, [...(back.get(each) ?? []), path])
    }
    for (const list of back.values()) list.sort(byName)
    this.built = { resolve, back }
    return this.built
  }
}
