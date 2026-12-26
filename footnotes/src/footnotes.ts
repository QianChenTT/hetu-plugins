// A note's footnotes as Obsidian writes them: [^id] in the text and a definition [^id]: text on a line of its own, kept
// at the end of the note file. Pure functions over the text and change lists as CodeMirror's ChangeSet.toJSON writes
// them, which editor.edit takes

export type ChangeJson = (number | [number, ...string[]])[]

// A footnote: its id, where its definition's text starts and ends, null with no definition, and how many references
// the text holds
export type Footnote = { id: string, text: string | null, from: number | null, to: number | null, references: number }

// The most footnotes listed of one note
export const MAX_FOOTNOTES = 500

const DEFINITION = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/
const REFERENCE = /\[\^([^\]\s]+)\](?!:)/g
const FENCE = /^\s{0,3}(`{3,}|~{3,})/
const INLINE_CODE = /(`+)[^`\n]*?\1/g

// Each definition and reference of text in the order written, with where it sits. A footnote in a code block or in
// inline code is none
function walk(text: string, defined: (id: string, from: number, to: number) => void, referenced: (id: string, from: number, to: number) => void): void {
  let fence: string | null = null
  let at = 0
  for (const line of text.split('\n')) {
    const start = at
    at += line.length + 1
    const opened = FENCE.exec(line)
    if (fence !== null) {
      if (opened !== null && opened[1]!.startsWith(fence)) fence = null
      continue
    }
    if (opened !== null) {
      fence = opened[1]!
      continue
    }
    const definition = DEFINITION.exec(line)
    let rest = line
    let offset = start
    if (definition !== null) {
      rest = definition[2]!
      offset = start + line.length - rest.length
      defined(definition[1]!, offset, start + line.length)
    }
    for (const match of rest.replace(INLINE_CODE, code => ' '.repeat(code.length)).matchAll(REFERENCE)) {
      referenced(match[1]!, offset + match.index, offset + match.index + match[0].length)
    }
  }
}

// The footnotes of text in the order first referenced, then those defined and never referenced in the order defined. A
// footnote in a code block or in inline code is no footnote. The first definition of an id wins, as Obsidian takes it
export function footnotes(text: string): Footnote[] {
  const byId = new Map<string, Footnote>()
  const order: string[] = []
  const defined: string[] = []
  const of = (id: string) => {
    let found = byId.get(id)
    if (found === undefined) byId.set(id, found = { id, text: null, from: null, to: null, references: 0 })
    return found
  }
  walk(text, (id, from, to) => {
    const footnote = of(id)
    if (footnote.from !== null) return
    footnote.text = text.slice(from, to)
    footnote.from = from
    footnote.to = to
    defined.push(id)
  }, id => {
    const footnote = of(id)
    if (footnote.references === 0) order.push(id)
    footnote.references++
  })
  const listed = [...order, ...defined.filter(id => !order.includes(id))]
  return listed.slice(0, MAX_FOOTNOTES).map(id => byId.get(id)!)
}

// The most references marked as links in one note, the drawer's cap on a set of marks
export const MAX_LINKS = 5000

// Each reference [^id] of text as written, from its [ to past its ], those inside the range left out, at most
// MAX_LINKS. The range left out is the hidden block of definitions, whose references the human never sees
export function references(text: string, outside: { from: number, to: number } | null = null): { id: string, from: number, to: number }[] {
  const found: { id: string, from: number, to: number }[] = []
  walk(text, () => {}, (id, from, to) => {
    if (found.length >= MAX_LINKS || (outside !== null && from >= outside.from && to <= outside.to)) return
    found.push({ id, from, to })
  })
  return found
}

// A link mark's id for a footnote: fn and the footnote's id when that is letters and digits, else fx and its UTF-8 in
// hex, so any id comes back from the click. Null for an id too long for a mark's id of 64
export function linkId(id: string): string | null {
  const named = /^[A-Za-z0-9]+$/.test(id) ? `fn${id}` : `fx${[...new TextEncoder().encode(id)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
  return named.length <= 64 ? named : null
}

// The footnote's id a link mark's id names, null for an id linkId never gives
export function footnoteOf(link: string): string | null {
  if (/^fn[A-Za-z0-9]+$/.test(link)) return link.slice(2)
  if (!/^fx(?:[0-9a-f]{2})+$/.test(link)) return null
  const bytes = Uint8Array.from(link.slice(2).match(/../g)!, pair => parseInt(pair, 16))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

// The next number after every numbered footnote of the note
export function nextNumber(notes: readonly Footnote[]): number {
  return notes.reduce((most, note) => (/^[0-9]{1,9}$/.test(note.id) ? Math.max(most, Number(note.id)) : most), 0) + 1
}

// What goes before a definition put at the end of text: a line break when the last line is a definition, a blank line
// before the first
function separator(text: string): string {
  const lines = text.split('\n')
  const last = [...lines].reverse().find(line => line.trim() !== '')
  const after = text.endsWith('\n') ? '' : '\n'
  if (last === undefined) return text === '' ? '' : after
  return DEFINITION.test(last) ? after : `${after}\n`
}

// A numbered footnote put in: [^n] at pos and [^n]: on a line of its own at the end of the note, its id, and where the
// cursor goes after it, after the reference, as the definitions are hidden in the editor and written in the view
export function insertFootnote(text: string, pos: number, notes: readonly Footnote[]): { changes: ChangeJson, cursor: number, id: string } {
  const n = nextNumber(notes)
  const reference = `[^${n}]`
  // The separator as the text reads with the reference in, so a reference into an empty note still gets its blank line
  const definition = `${separator(text.slice(0, pos) + reference + text.slice(pos))}[^${n}]: `
  const changes: ChangeJson = pos === text.length
    ? [pos, [0, ...(reference + definition).split('\n')]]
    : [pos, [0, reference], text.length - pos, [0, ...definition.split('\n')]]
  return { changes: changes.filter(part => part !== 0), cursor: pos + reference.length, id: String(n) }
}

// The block of definitions that ends the note, with the one blank line before it when there is one, from the end of the
// line above to the end of the text, so the caret rests after that line. Blank lines further up stay seen, as a last line
// just emptied is one. Null when the note ends in no definition or holds nothing but blank lines and definitions
export function definitionsBlock(text: string): { from: number, to: number } | null {
  const lines = text.split('\n')
  // Where the line looked at ends, walking up from the last
  let end = text.length
  // The first definition of the block met so far: its line and where the line above it ends
  let first: { at: number, from: number } | null = null
  for (let at = lines.length - 1; at >= 0; at--) {
    const line = lines[at]!
    if (line.trim() !== '') {
      if (!DEFINITION.test(line)) {
        if (first === null) return null
        const above = lines[first.at - 1]!
        return { from: above.trim() === '' ? first.from - above.length - 1 : first.from, to: text.length }
      }
      first = { at, from: end - line.length - 1 }
    }
    end -= line.length + 1
  }
  return null
}

// A footnote's definition text replaced, or a definition put at the end of the note for one with none. A line break in
// the new text becomes a space, as a definition is one line
export function setDefinition(text: string, note: Footnote, value: string): ChangeJson {
  const line = value.replace(/\r?\n|\r/g, ' ')
  const changes: ChangeJson = note.from === null || note.to === null
    ? [text.length, [0, ...`${separator(text)}[^${note.id}]: ${line}`.split('\n')]]
    : [note.from, [note.to - note.from, line], text.length - note.to]
  return changes.filter(part => part !== 0)
}

// The text after a change list, as CodeMirror applies it
export function applyChanges(text: string, changes: ChangeJson): string {
  let out = ''
  let at = 0
  for (const part of changes) {
    if (typeof part === 'number') {
      out += text.slice(at, at + part)
      at += part
      continue
    }
    const [removed, ...lines] = part
    out += lines.join('\n')
    at += removed
  }
  if (at !== text.length) throw new Error('a change list for another length')
  return out
}
