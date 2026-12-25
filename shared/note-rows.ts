import type { FrameView } from '@hetu/sdk/frame'
import { dragNotes } from './drag.ts'

// Rows naming a note in a frame's list, the browser's own buttons, each with its note's path

export function noteRow(path: string, text: string): HTMLButtonElement {
  const row = document.createElement('button')
  row.type = 'button'
  row.className = 'note'
  row.textContent = text
  row.dataset.hetuNote = path
  row.draggable = true
  return row
}

// The path of the note row an event is on
export const notePathOf = (event: Event) => ((event.target as Element | null)?.closest('.note') as HTMLElement | null)?.dataset.hetuNote

// The note rows of list opened on a click or Enter and dragged out. hetu counts Enter with no modifier, once as it goes
// down, as the human's press, so a held one or one with a modifier opens nothing
export function followNotes(view: FrameView, list: HTMLElement, open: (path: string) => void): { again(): void, drop(): void } {
  list.addEventListener('click', event => {
    const path = notePathOf(event)
    if (path !== undefined) open(path)
  })
  list.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.repeat || event.ctrlKey || event.metaKey || event.altKey)) event.preventDefault()
  })
  return dragNotes(view, list, notePathOf)
}
