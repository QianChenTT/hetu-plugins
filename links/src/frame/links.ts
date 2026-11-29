import { connect, type FrameView } from '@hetu/sdk/frame'
import { dragNotes } from '../../../shared/drag.ts'
import { followTheme, syncChildren } from '../../../shared/page.ts'
import { shown } from '../../../shared/shown.ts'
import type { Line } from '../protocol.ts'
import { Pane } from './pane.ts'

// The view's page in its frame: the pane's lines drawn with the browser's own buttons, focus and scroll, a note's row
// kept by its list and path so it keeps its focus across lines. Text only, so nothing a note holds is read as markup

type Note = Extract<Line, { kind: 'note' }>

const pathOf = (event: Event) => ((event.target as Element | null)?.closest('.note') as HTMLElement | null)?.dataset.hetuNote

function made<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

function start(view: FrameView): void {
  const list = document.getElementById('list') as HTMLElement
  const pane = new Pane({ post: data => view.post(data), open: path => view.open(path) })
  let rows = new Map<string, HTMLElement>()

  function row(line: Note): HTMLElement {
    const button = made('button', 'note', line.text)
    button.type = 'button'
    button.title = shown(line.path)
    button.dataset.hetuNote = line.path
    button.draggable = true
    return button
  }

  const drags = dragNotes(view, list, pathOf)

  function draw(): void {
    const next = new Map<string, HTMLElement>()
    const children = pane.lines.map(line => {
      if (line.kind !== 'note') return made('div', line.kind, line.text)
      const key = `${line.list} ${line.path}`
      const node = next.get(key) ?? rows.get(key) ?? row(line)
      next.set(key, node)
      return node
    })
    rows = next
    syncChildren(list, children)
    drags.again()
  }

  list.addEventListener('click', event => {
    const path = pathOf(event)
    if (path !== undefined) pane.activate(path)
  })
  // hetu counts Enter with no modifier, once as it goes down, as the human's press, so a held one or one with a
  // modifier opens nothing
  list.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.repeat || event.ctrlKey || event.metaKey || event.altKey)) event.preventDefault()
  })

  followTheme(view)
  view.onMessage(data => {
    if (pane.receive(data)) draw()
  })
  pane.ready()
}

void connect().then(start)
