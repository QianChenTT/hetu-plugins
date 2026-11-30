// Wikilinks as Obsidian writes them and the index of every note's links, resolved to notes as Obsidian resolves them:
// by the path from the notes folder, else by the note's name alone, case not counted

export const NOTE = '.md'
// The most links kept of one note, so one huge note can't fill the index
export const MAX_LINKS = 1000

// [[target]], [[target|alias]], [[target#heading]] and ![[embed]], on one line
const WIKILINK = /!?\[\[([^[\]\n]+?)\]\]/g
const FENCE = /^\s{0,3}(`{3,}|~{3,})/
const INLINE_CODE = /(`+)[^`\n]*?\1/g

// The target of each wikilink in text, in the order written, a code block or inline code left out. A link to a heading
// of the note itself names no note and is left out too
export function wikilinks(text: string): string[] {
  const found: string[] = []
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
    for (const match of line.replace(INLINE_CODE, code => ' '.repeat(code.length)).matchAll(WIKILINK)) {
      const target = match[1]!.split('|')[0]!.split('#')[0]!.trim()
      if (target === '') continue
      found.push(target)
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
const nearest = (a: string, b: string) => a.length - b.length || byName(a, b)

export type Outgoing = { target: string, path: string | null }
type Built = { resolve: (target: string) => string | null, back: Map<string, string[]> }

// Every note's links as written, and from them how a target resolves and the notes linking to each note, worked out
// again only after the notes changed
export class LinkIndex {
  private readonly written = new Map<string, string[]>()
  private built: Built | null = null

  set(path: string, text: string): void {
    this.written.set(path, wikilinks(text))
    this.built = null
  }

  remove(path: string): void {
    if (this.written.delete(path)) this.built = null
  }

  paths(): string[] {
    return [...this.written.keys()]
  }

  // The note a target names, null for none. A target with a folder matches the path from the notes folder or the end
  // of one, a bare name the note of that name nearest the top
  resolve(target: string): string | null {
    return this.build().resolve(target)
  }

  // The notes linking to path, in name order, the note itself left out
  backlinks(path: string): string[] {
    return this.build().back.get(path) ?? []
  }

  // What path links to in the order written, each once: a note's path, or the target as written for a link to no note
  outgoing(path: string): Outgoing[] {
    const seen = new Set<string>()
    const out: Outgoing[] = []
    const { resolve } = this.build()
    for (const target of this.written.get(path) ?? []) {
      const found = resolve(target)
      const key = found ?? `?${fold(target)}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ target, path: found })
    }
    return out
  }

  private build(): Built {
    if (this.built !== null) return this.built
    const paths = new Map<string, string>()
    const names = new Map<string, string[]>()
    for (const path of this.written.keys()) {
      paths.set(fold(withoutNote(path)), path)
      const name = fold(withoutNote(nameOf(path)))
      names.set(name, [...(names.get(name) ?? []), path])
    }
    for (const list of names.values()) list.sort(nearest)
    const resolve = (target: string): string | null => {
      const wanted = fold(withoutNote(target.replaceAll('\\', '/').replace(/^\/+/, '')))
      const exact = paths.get(wanted)
      if (exact !== undefined) return exact
      const named = names.get(nameOf(wanted)) ?? []
      if (!wanted.includes('/')) return named[0] ?? null
      return named.find(path => fold(withoutNote(path)).endsWith(`/${wanted}`)) ?? null
    }
    const back = new Map<string, string[]>()
    for (const [path, targets] of this.written) {
      const to = new Set<string>()
      for (const target of targets) {
        const found = resolve(target)
        if (found !== null && found !== path) to.add(found)
      }
      for (const each of to) back.set(each, [...(back.get(each) ?? []), path])
    }
    for (const list of back.values()) list.sort(byName)
    this.built = { resolve, back }
    return this.built
  }
}
