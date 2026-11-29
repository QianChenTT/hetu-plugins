import { shown } from '../../shared/shown.ts'
import type { Outgoing } from './links.ts'
import type { Line } from './protocol.ts'

// The most rows drawn in each list
export const MAX_ROWS = 200
// The most text a line draws. A path is at most 512 characters, a link to no note as long as it was written
export const MAX_TEXT = 4000

// A note's path as a row shows it: the folder after the name, the .md left out
export function label(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  return shown(folder === '' ? name : `${name} · ${folder}`)
}

// What the view shows: the open note's path, or null with none, the notes linking to it and what it links to
export type Look = {
  readonly note: string | null
  readonly backlinks: readonly string[]
  readonly outgoing: readonly Outgoing[]
  readonly status: string | null
}

function counted(title: string, total: number): string {
  return total > MAX_ROWS ? `${title} (first ${MAX_ROWS} of ${total})` : `${title} (${total})`
}

// A header and a row for each note in the list, a link to no note a line that opens nothing. A row names its note, which
// the frame opens on a click or Enter and carries on a drag into the editor
function section(title: string, list: 'in' | 'out', rows: readonly Outgoing[]): Line[] {
  const lines: Line[] = [{ kind: 'header', text: counted(title, rows.length) }]
  if (rows.length === 0) lines.push({ kind: 'words', text: 'None' })
  for (const row of rows.slice(0, MAX_ROWS)) {
    if (row.path === null) lines.push({ kind: 'missing', text: shown(`${row.target.slice(0, MAX_TEXT - 10)} (no note)`) })
    else lines.push({ kind: 'note', list, path: row.path, text: label(row.path) })
  }
  return lines
}

export function linesOf(look: Look): Line[] {
  const lines: Line[] = []
  if (look.status !== null) lines.push({ kind: 'words', text: shown(look.status) })
  if (look.note === null) lines.push({ kind: 'words', text: 'Open a note to see its links' })
  else lines.push(...section('Linked from', 'in', look.backlinks.map(path => ({ target: path, path }))), ...section('Links', 'out', look.outgoing))
  return lines
}
