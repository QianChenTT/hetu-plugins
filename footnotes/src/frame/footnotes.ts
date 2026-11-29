import { connect, type FrameView } from '@hetu/sdk/frame'
import { followTheme, keepFocus, poster, syncChildren } from '../../../shared/page.ts'
import type { Line } from '../protocol.ts'
import { Pane, placeAfter } from './pane.ts'

// The view's page in its frame: the pane's lines drawn with the browser's own inputs, focus and scroll, a row kept by
// its key so an input keeps its focus and its text across lines. Text only, so nothing a note holds is read as markup

// The longest text typed in a row, whose message is past hetu's cap only with characters JSON escapes
const MAX_TYPED = 16_000

type Row = Extract<Line, { kind: 'footnote' }>
type Drawn = { row: HTMLElement, label: HTMLElement, input: HTMLInputElement, text: string | null }

function made<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

function start(view: FrameView): void {
  const status = document.getElementById('status') as HTMLElement
  const list = document.getElementById('list') as HTMLElement
  const pane = new Pane(poster(view))
  const drawn = new Map<string, Drawn>()
  // The inputs that take the focus, in the order drawn
  let inputs = new Map<string, HTMLInputElement>()

  function create(key: string): Drawn {
    const row = made('div', 'row')
    const label = made('label', 'label')
    const input = made('input', 'definition')
    input.type = 'text'
    input.id = `definition-${key}`
    input.autocomplete = 'off'
    input.spellcheck = false
    input.placeholder = 'No definition'
    input.maxLength = MAX_TYPED
    label.htmlFor = input.id
    input.addEventListener('input', () => pane.typed(key, input.value))
    // Enter that ends an IME composition is the IME's
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.repeat && !event.isComposing) pane.entered(key, input.value)
      drawStatus()
    })
    input.addEventListener('blur', () => {
      pane.left(key)
      drawStatus()
    })
    row.append(label, input)
    return { row, label, input, text: null }
  }

  function row(line: Row): HTMLElement {
    let held = drawn.get(line.key)
    if (held === undefined) drawn.set(line.key, held = create(line.key))
    const { input, label } = held
    if (label.textContent !== line.label) label.textContent = line.label
    held.row.classList.toggle('marked', line.marked)
    // Only a text the note changed is put in, so what the human is typing isn't overwritten by an older one
    if (held.text !== line.text && !pane.drafting(line.key)) {
      held.text = line.text
      if (input.value !== line.text) input.value = line.text
    }
    input.disabled = line.long
    input.title = line.long ? 'Too long to change here' : ''
    return held.row
  }

  function drawStatus(): void {
    status.hidden = pane.status === null
    status.textContent = pane.status ?? ''
  }

  function draw(): void {
    drawStatus()
    const keys = new Set(pane.lines.map(line => (line.kind === 'footnote' ? line.key : '')))
    for (const key of drawn.keys()) if (!keys.has(key)) drawn.delete(key)
    keepFocus(inputs, () => {
      syncChildren(list, pane.lines.map(line => (line.kind === 'footnote' ? row(line) : made('div', 'words', line.text))))
      return inputs = new Map(pane.lines.flatMap(line => (line.kind === 'footnote' && !line.long ? [[line.key, drawn.get(line.key)!.input]] : [])))
    }, placeAfter)
  }

  followTheme(view)
  view.onMessage(data => {
    if (pane.receive(data)) draw()
  })
  pane.ready()
}

void connect().then(start)
