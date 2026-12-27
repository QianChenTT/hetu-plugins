import { joined } from '../../shared/joined.ts'
import { type Found, markdownLinks } from './markdown.ts'

// Wikilinks as Obsidian writes them and the index of every note's links, wikilinks resolved to notes as Obsidian resolves
// them: by the path from the notes folder, else by the note's name alone, case not counted. A Markdown link is a path
// from the note's folder, else from the notes folder

export const NOTE = '.md'
// The most links kept of one note, so one huge note can't fill the index
export const MAX_LINKS = 1000
// The most old paths of moved notes kept in all
export const MAX_OLD = 1000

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
export const isSpelling = (a: string, b: string) => fold(a) === fold(b)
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

// What reading a note of that length makes, or otherwise when its parse threw, which is logged with nothing of the note's,
// so every other note is still read
export function readOr<T>(otherwise: T, length: number, read: () => T): T {
  try {
    return read()
  } catch (err) {
    console.error(`links: the links of a note of ${length} characters could not be read, ${err instanceof Error ? err.name : 'a throw'}`)
    return otherwise
  }
}

// A note's wikilinks and Markdown links in the order written, up to the most kept
function written(text: string): Link[] {
  const wiki = wikilinks(text).map(found => ({ ...found, kind: 'wiki' as const }))
  const markdown = markdownLinks(text).map(found => ({ ...found, kind: 'markdown' as const }))
  return [...wiki, ...markdown].sort((a, b) => a.at - b.at).slice(0, MAX_LINKS).map(({ kind, target }) => ({ kind, target }))
}

// file says a link to no note names a file that is there, as an image
export type Outgoing = { target: string, path: string | null, file?: true }
// The note a link in the note at from names, null for none. With old, as if a note were at that path too
type Resolve = (link: Link, from: string, old?: string) => string | null
// A path a note was moved from and, once another note is there, the keys of the notes that named it until then, whose
// links alone are still known to mean the moved one. Null while none is there. at is the key of where the note is now, and
// gone says no note is there, as between the two ends of a move
type Old = { readonly path: string, at: string, gone: boolean, named: ReadonlySet<string> | null }
// The names a note had before it was moved and the notes that still name one of them, in name order
export type OldNames = { readonly names: readonly string[], readonly notes: readonly string[] }
// A link in the note of that key
type Placed = { readonly key: string, readonly note: Note, readonly link: Link }
// How a link resolves, the notes linking to each note and the links by the name at their target's end
type Built = { resolve: Resolve, back: Map<string, string[]>, named: Map<string, Placed[]> }

// What a path or a link's target ends in, as two names match
const endOf = (path: string) => fold(withoutNote(nameOf(path)))

function resolver(listed: Iterable<string>): Resolve {
  const paths = new Map<string, string>()
  const names = new Map<string, string[]>()
  for (const path of listed) {
    paths.set(fold(withoutNote(path)), path)
    const name = endOf(path)
    const held = names.get(name)
    if (held === undefined) names.set(name, [path])
    else held.push(path)
  }
  // In the order of nearest, each path folded once, as very many files may share one name
  for (const [name, list] of names) {
    if (list.length < 2) continue
    const sized = list.map(path => ({ path, length: fold(path).length }))
    sized.sort((a, b) => a.length - b.length || byName(a.path, b.path))
    names.set(name, sized.map(each => each.path))
  }
  // Each end of a path of that name, to the nearest path with that end, made the first time a link with a folder asks
  const ended = new Map<string, Map<string, string>>()
  const endsOf = (name: string): Map<string, string> | undefined => {
    const list = names.get(name)
    let ends = ended.get(name)
    if (ends !== undefined || list === undefined) return ends
    ends = new Map()
    for (const path of list) {
      const whole = fold(withoutNote(path))
      for (let at = whole.indexOf('/'); at !== -1; at = whole.indexOf('/', at + 1)) {
        const end = whole.slice(at + 1)
        if (!ends.has(end)) ends.set(end, path)
      }
    }
    ended.set(name, ends)
    return ends
  }
  const exactly = (wanted: string, old?: string) => (old !== undefined && fold(withoutNote(old)) === wanted ? old : paths.get(wanted) ?? null)
  const wikilink = (target: string, old?: string): string | null => {
    const wanted = fold(withoutNote(target.replaceAll('\\', '/').replace(/^\/+/, '')))
    const exact = exactly(wanted, old)
    if (exact !== null) return exact
    const ends = (path: string) => !wanted.includes('/') || fold(withoutNote(path)).endsWith(`/${wanted}`)
    const named = (wanted.includes('/') ? endsOf(nameOf(wanted))?.get(wanted) : names.get(nameOf(wanted))?.[0]) ?? null
    if (old === undefined || endOf(old) !== nameOf(wanted) || !ends(old)) return named
    return named === null || keyOf(named) === keyOf(old) || nearest(old, named) < 0 ? old : named
  }
  const within = (folder: string, target: string, old?: string) => {
    const path = joined(folder, target)
    return path === null ? null : exactly(fold(withoutNote(path)), old)
  }
  const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
  return ({ kind, target }, from, old) => {
    if (kind === 'wiki') return wikilink(target, old)
    return (target.startsWith('/') ? null : within(folderOf(from), target, old)) ?? within('', target, old)
  }
}

// Every note's links as written, and from them how a link resolves and the notes linking to each note, worked out again
// only after the notes changed
export class LinkIndex {
  private readonly notes = new Map<string, Note>()
  private built: Built | null = null
  // How a link resolves among the files that are no note, by the rules notes have
  private fileOf: Resolve = resolver([])
  // The old paths of the notes hetu moved, the latest move last, for this run only
  private olds: Old[] = []
  // The keys of notes moved to a path the index doesn't hold yet, as while their first read fails
  private readonly awaited = new Set<string>()

  set(path: string, text: string): void {
    const key = keyOf(path)
    if (!this.notes.has(key)) this.comes(key)
    this.notes.set(key, { path, links: readOr([], text.length, () => written(text)) })
    this.built = null
  }

  // The note's old paths go unless the next told of it is that hetu moved it on, since a move tells of its old end first
  remove(path: string): void {
    const key = keyOf(path)
    this.awaited.delete(key)
    for (const old of this.olds) if (old.at === key) old.gone = true
    if (this.notes.delete(key)) this.built = null
  }

  // The files of a listing, the notes among them left out
  setFiles(listed: readonly string[]): void {
    this.fileOf = resolver(listed.filter(path => !fold(path).endsWith(NOTE)))
  }

  // Forgets all that was read and listed, the old names among it
  clear(): void {
    this.notes.clear()
    this.olds = []
    this.awaited.clear()
    this.fileOf = resolver([])
    this.built = null
  }

  has(path: string): boolean {
    return this.notes.has(keyOf(path))
  }

  paths(): string[] {
    return [...this.notes.values()].map(note => note.path)
  }

  // The note a wikilink's target names, null for none. A target with a folder matches the path from the notes folder or
  // the end of one, a bare name the note of that name nearest the top
  resolve(target: string): string | null {
    return this.build().resolve({ kind: 'wiki', target }, '')
  }

  // The note the target of a Markdown link in the note at from names, null for none
  noteOf(target: string, from: string): string | null {
    return this.build().resolve({ kind: 'markdown', target }, from)
  }

  // hetu moved the note at from to the path to, told once the index holds it there. Its old paths go along but for the
  // one it is at again
  moved(from: string, to: string): void {
    const [before, after] = [keyOf(from), keyOf(to)]
    this.olds = this.olds.filter(old => old.at !== before || ![before, after].includes(keyOf(old.path)))
    for (const old of this.olds) if (old.at === before) Object.assign(old, { at: after, gone: false })
    if (before === after) return
    if (!this.notes.has(after)) this.awaited.add(after)
    this.olds.push({ path: from, at: after, gone: false, named: this.notes.has(before) ? this.naming(from, to) : null })
    this.olds = this.olds.slice(-MAX_OLD)
  }

  // The notes that still name an old path of the note at path
  oldNames(path: string): OldNames {
    const names: string[] = []
    const keys = new Set<string>()
    for (const old of this.olds) {
      if (old.gone || old.at !== keyOf(path)) continue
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

  // What path links to in the order written, each once: a note's path, or the target as written for a link to no note,
  // which says when a file is there. A Markdown link whose name ends as a file's does is left out
  outgoing(path: string): Outgoing[] {
    const seen = new Set<string>()
    const out: Outgoing[] = []
    const { resolve } = this.build()
    for (const link of this.notes.get(keyOf(path))?.links ?? []) {
      const found = resolve(link, path)
      if (found === null && link.kind === 'markdown' && isFile(link.target)) continue
      const file = found === null && !fold(link.target).endsWith(NOTE) ? this.fileOf(link, path) : null
      const key = found ?? file ?? `?${fold(link.target)}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ target: link.target, path: found, ...(file === null ? {} : { file: true }) })
    }
    return out
  }

  // A note new to the index. With no move told of it, it is another note than one moved to its path before, and the notes that
  // name an old path it comes to are kept as they are now
  private comes(key: string): void {
    if (!this.awaited.delete(key)) this.olds = this.olds.filter(old => old.at !== key)
    for (const old of this.olds) if (old.named === null && keyOf(old.path) === key) old.named = this.naming(old.path, old.at)
  }

  // The keys of the notes with a link that would lead to old were a note there, and does not lead to the note now at
  // path. That note's own links are read from the folder of old too
  private naming(old: string, path: string): Set<string> {
    const { resolve, named } = this.build()
    const now = this.notes.get(keyOf(path))
    const keys = new Set<string>()
    for (const { key, note, link } of named.get(endOf(old)) ?? []) {
      const froms = note === now ? [note.path, old] : [note.path]
      if (froms.some(from => resolve(link, from, old) === old) && (now === undefined || resolve(link, note.path) !== now.path)) keys.add(key)
    }
    return keys
  }

  private build(): Built {
    if (this.built !== null) return this.built
    const resolve = resolver(this.paths())
    const back = new Map<string, string[]>()
    const named = new Map<string, Placed[]>()
    for (const [key, note] of this.notes) {
      const { path, links } = note
      const to = new Set<string>()
      for (const link of links) {
        const end = endOf(link.target.replaceAll('\\', '/'))
        const placed = named.get(end)
        if (placed === undefined) named.set(end, [{ key, note, link }])
        else placed.push({ key, note, link })
        const found = resolve(link, path)
        if (found !== null && found !== path) to.add(keyOf(found))
      }
      for (const each of to) back.set(each, [...(back.get(each) ?? []), path])
    }
    for (const list of back.values()) list.sort(byName)
    this.built = { resolve, back, named }
    return this.built
  }
}
