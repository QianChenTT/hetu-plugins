import { connect, DRAG_PREFIX, type FrameView, type Theme } from '@hetu/sdk/frame'
import { shown } from '../shown.ts'
import { keyOf, labelOf, type Mode, Pane, question, type Row } from './pane.ts'

// The explorer's page in its frame: the pane drawn as rows of the browser's own, keyed by path so a row keeps its
// element, its focus and its hover across trees. Focus moves only while the frame holds it, so a tree coming while the
// human types in a note never takes focus from the note

// A drag token is asked for a note row the pointer rests on for REST_MS, so it is held by the time a drag starts, and
// kept until a drag takes it or it is TOKEN_MS old. hetu's last 30 minutes
const REST_MS = 100
const TOKEN_MS = 25 * 60 * 1000

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

function made<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className !== '') node.className = className
  if (text !== '') node.textContent = text
  return node
}

const typing = (mode: Mode) => mode.kind === 'create' || mode.kind === 'rename'

// What a row element shows, kept so a tree that changes nothing on a row changes nothing on its element
type Drawn = { name: string, depth: number, open: boolean, selected: boolean, tab: boolean }

function start(view: FrameView): void {
  const tree = element<HTMLDivElement>('tree')
  const status = element<HTMLDivElement>('status')
  const buttons = { new: element<HTMLButtonElement>('new'), rename: element<HTMLButtonElement>('rename'), delete: element<HTMLButtonElement>('delete'), cancel: element<HTMLButtonElement>('cancel') }
  const name = element<HTMLInputElement>('name')
  const bar = element<HTMLDivElement>('bar')
  const ask = made('div', 'ask')
  ask.setAttribute('role', 'alertdialog')
  const asked = made('p', '')
  const yes = made('button', '', 'Move to recycle bin')
  const no = made('button', '', 'Cancel')
  yes.type = 'button'
  no.type = 'button'
  const choices = made('div', '')
  choices.append(yes, no)
  ask.append(asked, choices)
  ask.setAttribute('aria-label', 'Delete')

  const pane = new Pane({ post: data => view.post(data), open: path => view.open(path) })
  const elements = new Map<string, HTMLDivElement>()
  const drawnRows = new WeakMap<HTMLDivElement, Drawn>()
  let drawnMode: Mode = pane.mode
  let drawnRowsOf: readonly Row[] = pane.rows
  let queued = false

  // The frame holds focus and its focus is somewhere in it, so a focus moved inside it takes nothing from the note
  const ours = () => document.hasFocus()

  function rowElement(key: string): HTMLDivElement {
    const row = made('div', 'row')
    row.setAttribute('role', 'treeitem')
    row.dataset.key = key
    const twisty = made('span', 'twisty')
    twisty.setAttribute('aria-hidden', 'true')
    row.append(twisty, made('span', 'name'))
    return row
  }

  function update(node: HTMLDivElement, row: Row, next: Drawn): void {
    const last = drawnRows.get(node)
    if (last?.name !== next.name) (node.lastElementChild as HTMLElement).textContent = next.name
    if (last?.open !== next.open || last === undefined) (node.firstElementChild as HTMLElement).textContent = row.kind === 'folder' ? (next.open ? '▾' : '▸') : ''
    // The depth through CSSOM, which the frame's policy allows where it refuses a style attribute
    if (last?.depth !== next.depth) {
      node.style.setProperty('--depth', String(next.depth))
      node.setAttribute('aria-level', String(next.depth + 1))
    }
    if (row.kind === 'folder') node.setAttribute('aria-expanded', String(next.open))
    if (last?.selected !== next.selected) node.setAttribute('aria-selected', String(next.selected))
    if (last?.tab !== next.tab) node.tabIndex = next.tab ? 0 : -1
    node.draggable = row.kind === 'note'
    drawnRows.set(node, next)
  }

  // Rows gone are taken out first, then each row's element put in order, moved only when out of place, so the
  // focused row stays where it is while rows come and go around it
  function drawRows(): void {
    const keys = new Set(pane.rows.map(keyOf))
    for (const [key, node] of elements) {
      if (keys.has(key)) continue
      node.remove()
      elements.delete(key)
    }
    const selected = pane.selected !== null && keys.has(pane.selected) ? pane.selected : null
    const tab = selected ?? (pane.rows[0] === undefined ? null : keyOf(pane.rows[0]))
    let cursor = tree.firstElementChild
    for (const row of pane.rows) {
      const key = keyOf(row)
      let node = elements.get(key)
      if (node === undefined) {
        node = rowElement(key)
        elements.set(key, node)
      }
      update(node, row, { name: labelOf(row), depth: row.depth, open: row.open, selected: key === selected, tab: key === tab })
      while (cursor === ask) cursor = cursor.nextElementSibling
      if (node === cursor) cursor = cursor.nextElementSibling
      else tree.insertBefore(node, cursor)
    }
  }

  // The question under the row it asks about, or above the rows while that row isn't shown
  function drawAsk(): void {
    if (pane.mode.kind !== 'confirm') return ask.remove()
    asked.textContent = question(pane.mode.path)
    const under = elements.get(keyOf({ kind: 'note', path: pane.mode.path }))
    if (under !== undefined) {
      if (ask.previousElementSibling !== under) under.after(ask)
    } else if (tree.firstElementChild !== ask) tree.prepend(ask)
  }

  function drawBar(): void {
    const mode = pane.mode
    const asking = typing(mode)
    const note = pane.selected !== null && pane.find(pane.selected)?.kind === 'note'
    buttons.new.hidden = asking
    buttons.rename.hidden = asking
    buttons.delete.hidden = asking
    buttons.rename.disabled = !note
    buttons.delete.disabled = !note
    name.hidden = !asking
    buttons.cancel.hidden = !asking
    // The box is filled when it opens, then left to the human
    if (asking && (!typing(drawnMode) || drawnMode.kind !== mode.kind)) {
      name.value = mode.value
      name.placeholder = mode.kind === 'create' ? 'folder/name' : 'folder/new name'
    }
    const text = pane.status
    status.hidden = text === null
    status.textContent = text === null ? '' : shown(text)
  }

  function draw(): void {
    const active = document.activeElement
    const inRows = active !== null && active !== ask && tree.contains(active) && !ask.contains(active)
    const inAsk = active !== null && (ask.contains(active) || bar.contains(active))
    // A row removed while it held focus leaves the body focused
    const lost = active === document.body
    const before = drawnMode
    // A new tree may change what the plugin reads, so notes given no token are asked again
    if (pane.rows !== drawnRowsOf) {
      drawnRowsOf = pane.rows
      for (const [path, held] of tokens) if (held.token === null) tokens.delete(path)
    }
    drawRows()
    drawAsk()
    drawBar()
    drawnMode = pane.mode
    if (!ours()) return
    const mode = pane.mode
    if (typing(mode) && !typing(before)) {
      name.focus()
      // The name's own part chosen, so typing replaces it and the folder stays
      name.setSelectionRange(mode.kind === 'rename' ? mode.value.lastIndexOf('/') + 1 : name.value.length, name.value.length)
      return
    }
    // Cancel, so Delete then Enter deletes nothing
    if (mode.kind === 'confirm' && before.kind !== 'confirm') return no.focus()
    const back = mode.kind === 'none' && before.kind !== 'none' && inAsk
    if (!inRows && !lost && !back) return
    const row = pane.selected === null ? undefined : elements.get(pane.selected)
    if (row !== undefined && document.activeElement !== row) row.focus()
  }

  pane.onChange(() => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      draw()
    })
  })

  const keyOfEvent = (event: Event): string | undefined => ((event.target as Element | null)?.closest('.row') as HTMLElement | null)?.dataset.key

  tree.addEventListener('click', event => {
    const key = keyOfEvent(event)
    if (key !== undefined) pane.activate(key)
  })
  tree.addEventListener('keydown', event => {
    if (keyOfEvent(event) === undefined || event.ctrlKey || event.metaKey || event.altKey) return
    if (pane.key(event.key)) event.preventDefault()
  })

  // Drag tokens, each for one drag. null is a note hetu gave none for, outside the plugin's read, not asked again until
  // the tree changes
  const tokens = new Map<string, { token: string | null, at: number }>()
  const asking = new Set<string>()
  const token = (path: string) => {
    const held = tokens.get(path)
    if ((held !== undefined && (held.token === null || Date.now() - held.at < TOKEN_MS)) || asking.has(path)) return
    asking.add(path)
    void view.dragToken(path).then(given => {
      asking.delete(path)
      tokens.set(path, { token: given, at: Date.now() })
    })
  }
  const noteOf = (event: Event): Row | undefined => {
    const key = keyOfEvent(event)
    const row = key === undefined ? undefined : pane.find(key)
    return row?.kind === 'note' ? row : undefined
  }
  // Asked once the pointer rests on a note row or presses it, so a scroll sliding rows under the pointer asks for none
  // and the plugin stays far under hetu's 1000 tokens, past which the oldest end
  let resting: ReturnType<typeof setTimeout> | undefined
  tree.addEventListener('pointerover', event => {
    clearTimeout(resting)
    const row = noteOf(event)
    if (row !== undefined) resting = setTimeout(() => token(row.path), REST_MS)
  })
  tree.addEventListener('pointerdown', event => {
    const row = noteOf(event)
    if (row !== undefined) token(row.path)
  })
  tree.addEventListener('dragstart', event => {
    const row = noteOf(event)
    if (row === undefined) return event.preventDefault()
    const held = tokens.get(row.path)
    if (held !== undefined && held.token === null) return event.preventDefault()
    tokens.delete(row.path)
    if (held === undefined || held.token === null || Date.now() - held.at >= TOKEN_MS || event.dataTransfer === null) {
      event.preventDefault()
      token(row.path)
      return
    }
    event.dataTransfer.setData('text/plain', `${DRAG_PREFIX}${held.token}`)
    event.dataTransfer.effectAllowed = 'copy'
  })
  tree.addEventListener('dragend', event => {
    const row = noteOf(event)
    if (row !== undefined) token(row.path)
  })

  buttons.new.addEventListener('click', () => pane.creating())
  buttons.rename.addEventListener('click', () => pane.renaming())
  buttons.delete.addEventListener('click', () => pane.asking())
  buttons.cancel.addEventListener('click', () => pane.cancel())
  name.addEventListener('input', () => pane.typed(name.value))
  name.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault()
      pane.submit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      pane.cancel()
    }
  })
  yes.addEventListener('click', () => pane.confirm())
  no.addEventListener('click', () => pane.cancel())
  ask.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    pane.cancel()
  })

  // hetu's theme as the port has it, which can be newer than hetu-theme.css read at load, then each change. A variable
  // a new theme leaves out goes back to the stylesheet's
  let themed = new Set<string>()
  const theme = (variables: Theme) => {
    const root = document.documentElement.style
    for (const variable of themed) if (!Object.hasOwn(variables, variable)) root.removeProperty(variable)
    for (const [variable, value] of Object.entries(variables)) root.setProperty(variable, value)
    themed = new Set(Object.keys(variables))
  }
  theme(view.theme())
  view.onTheme(theme)

  view.onMessage(data => pane.receive(data))
  pane.ready()
  draw()
}

void connect().then(start)
