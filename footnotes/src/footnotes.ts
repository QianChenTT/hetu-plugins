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
    if (definition !== null) {
      const footnote = of(definition[1]!)
      if (footnote.from === null) {
        footnote.text = definition[2]!
        footnote.to = start + line.length
        footnote.from = footnote.to - definition[2]!.length
        defined.push(footnote.id)
      }
      rest = definition[2]!
    }
    for (const match of rest.replace(INLINE_CODE, code => ' '.repeat(code.length)).matchAll(REFERENCE)) {
      const footnote = of(match[1]!)
      if (footnote.references === 0) order.push(footnote.id)
      footnote.references++
    }
  }
  const listed = [...order, ...defined.filter(id => !order.includes(id))]
  return listed.slice(0, MAX_FOOTNOTES).map(id => byId.get(id)!)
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

// The block of definitions that ends the note, from the end of the last line holding anything else to the end of the
// text, so the caret rests after that line. Null when the note ends in no definition or holds nothing but definitions
export function definitionsBlock(text: string): { from: number, to: number } | null {
  const lines = text.split('\n')
  // Where the line looked at ends, walking up from the last
  let end = text.length
  let defined = false
  for (let at = lines.length - 1; at >= 0; at--) {
    const line = lines[at]!
    if (line.trim() !== '' && !DEFINITION.test(line)) return defined ? { from: end, to: text.length } : null
    if (line.trim() !== '') defined = true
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
