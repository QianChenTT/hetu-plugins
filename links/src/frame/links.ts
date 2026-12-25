import { connect, type FrameView } from '@hetu/sdk/frame'
import { followNotes, noteRow } from '../../../shared/note-rows.ts'
import { followTheme, keepFocus, poster, syncChildren } from '../../../shared/page.ts'
import { shown } from '../../../shared/shown.ts'
import type { Line } from '../protocol.ts'
import { Pane } from './pane.ts'

// The view's page in its frame: the pane's lines drawn with the browser's own buttons, focus and scroll, a note's row
// kept by its list and path so it keeps its focus across lines. Text only, so nothing a note holds is read as markup

type Note = Extract<Line, { kind: 'note' }>

function made<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

function start(view: FrameView): void {
  const list = document.getElementById('list') as HTMLElement
  const pane = new Pane({ post: poster(view), open: path => view.open(path), dropTokens: () => drags.drop() })
  let rows = new Map<string, HTMLElement>()

  function row(line: Note): HTMLElement {
    const node = noteRow(line.path, line.text)
    node.title = shown(line.path)
    return node
  }

  const drags = followNotes(view, list, path => pane.activate(path))

  function retry(text: string): HTMLButtonElement {
    const node = made('button', 'blind', text)
    node.type = 'button'
    node.addEventListener('click', () => pane.retry())
    return node
  }

  function draw(): void {
    const next = new Map<string, HTMLElement>()
    const children = pane.lines.map(line => {
      if (line.kind === 'blind') return retry(line.text)
      if (line.kind !== 'note') return made('div', line.kind, line.text)
      const key = `${line.list} ${line.path}`
      const node = next.get(key) ?? rows.get(key) ?? row(line)
      next.set(key, node)
      return node
    })
    keepFocus(rows, () => {
      syncChildren(list, children)
      return rows = next
    })
    drags.again()
  }

  followTheme(view)
  view.onMessage(data => {
    if (pane.receive(data)) draw()
  })
  pane.ready()
}

void connect().then(start)
