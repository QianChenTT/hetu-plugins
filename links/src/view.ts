import { shown } from '../../shared/shown.ts'
import type { OldNames, Outgoing } from './links.ts'
import type { Line } from './protocol.ts'

// The most rows drawn in each list
export const MAX_ROWS = 200
// The most text a line draws. A path is at most 512 characters, a link to no note as long as it was written
export const MAX_TEXT = 4000
// The one line while links hears of no change to the notes, another notes folder among them
export const BLIND = 'Links can’t see changes to your notes. Try again'

// A note's path as a row shows it: the folder after the name, the .md left out
export function label(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  return shown(folder === '' ? name : `${name} · ${folder}`)
}

// What the view shows: the open note's path, or null with none, the notes that still use an old name of it, the notes
// linking to it and what it links to
export type Look = {
  readonly note: string | null
  readonly old: OldNames
  readonly backlinks: readonly string[]
  readonly outgoing: readonly Outgoing[]
  readonly status: string | null
  readonly blind?: boolean
}

function counted(title: string, total: number): string {
  return total > MAX_ROWS ? `${title} (first ${MAX_ROWS} of ${total})` : `${title} (${total})`
}

// A header and a row for each note in the list, a link to no note a line that opens nothing and says whether a file is
// there. A row names its note, which
// the frame opens on a click or Enter and carries on a drag into the editor
function section(title: string, list: 'in' | 'out' | 'old', rows: readonly Outgoing[]): Line[] {
  const lines: Line[] = [{ kind: 'header', text: counted(title, rows.length) }]
  if (rows.length === 0) lines.push({ kind: 'words', text: 'None' })
  for (const row of rows.slice(0, MAX_ROWS)) {
    if (row.path === null) lines.push({ kind: 'missing', text: shown(`${row.target.slice(0, MAX_TEXT - 10)} ${row.file === true ? '(file)' : '(no note)'}`) })
    else lines.push({ kind: 'note', list, path: row.path, text: label(row.path) })
  }
  return lines
}

// The notes whose links still use where a moved note was, with what was done to them and what the human can do. Nothing
// with no such note
function oldSection({ names, notes }: OldNames): Line[] {
  if (notes.length === 0) return []
  const [header, ...rows] = section('Old name still used', 'old', notes.map(path => ({ target: path, path })))
  const was = names.map(name => name.replace(/\.md$/i, '')).join(', then ').slice(0, MAX_TEXT - 500)
  return [header!, {
    kind: 'words',
    text: shown(`This note was ${was}. The notes below still link to it by that name and nothing in them was changed. Open one to fix its link or ask an agent to fix it`),
  }, ...rows]
}

export function linesOf(look: Look): Line[] {
  if (look.blind === true) return [{ kind: 'blind', text: BLIND }]
  const lines: Line[] = []
  if (look.status !== null) lines.push({ kind: 'words', text: shown(look.status) })
  if (look.note === null) lines.push({ kind: 'words', text: 'Open a note to see its links' })
  else lines.push(...oldSection(look.old), ...section('Linked from', 'in', look.backlinks.map(path => ({ target: path, path }))), ...section('Links', 'out', look.outgoing))
  return lines
}
