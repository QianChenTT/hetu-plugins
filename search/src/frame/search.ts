import { connect, type FrameView } from '@hetu/sdk/frame'
import { followNotes, notePathOf, noteRow } from '../../../shared/note-rows.ts'
import { followTheme, poster, syncChildren } from '../../../shared/page.ts'
import { shown } from '../../../shared/shown.ts'
import { MAX_TEXT } from '../view.ts'
import { Pane, type Place } from './pane.ts'

// The view's page in its frame: the box, the status line and the results as the browser's own input and buttons, a row
// kept by its path so it keeps its focus across lines. Text only, so no path is read as markup. Focus moves only while
// the frame holds it, so results coming while the human types in a note never take focus from the note

function start(view: FrameView): void {
  const box = document.getElementById('query') as HTMLInputElement
  const status = document.getElementById('status') as HTMLElement
  const list = document.getElementById('rows') as HTMLElement
  const pane = new Pane({ post: poster(view), open: path => view.open(path), dropTokens: () => drags.drop() })
  const drags = followNotes(view, list, path => pane.activate(path))
  let rows = new Map<string, HTMLElement>()
  let drawn: readonly string[] = []
  box.maxLength = MAX_TEXT

  const stand = (place: Place) => (place === null ? box : rows.get(place) ?? box).focus()

  function draw(): void {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.hetuNote : undefined
    if (box.value !== pane.typed) box.value = pane.typed
    status.hidden = pane.status === null
    status.textContent = pane.status === null ? '' : shown(pane.status)
    rows = new Map(pane.paths.map(path => [path, rows.get(path) ?? noteRow(path, shown(path))]))
    syncChildren(list, [...rows.values()])
    // Asked before the rows changed, since a row gone takes the focus with it
    if (focused !== undefined && document.hasFocus()) stand(pane.placeAfter(focused, drawn))
    drawn = pane.paths
    drags.again()
  }

  box.addEventListener('input', () => {
    if (!pane.type(box.value)) draw()
  })
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const moved = pane.move(event.target === box ? null : notePathOf(event) ?? '', event.key)
    if (moved === null) return
    event.preventDefault()
    stand(moved.to)
  })

  followTheme(view)
  view.onMessage(data => {
    if (pane.receive(data)) draw()
  })
  pane.ready()
}

void connect().then(start)
