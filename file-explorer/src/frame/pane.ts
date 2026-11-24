import { type Listed, toFrame, type ToWorker } from '../protocol.ts'
import { shown } from '../shown.ts'

// The frame's state with no page under it: the rows of the last whole tree the worker sent, the selected row, what the
// bar asks for and the status line. The page draws it and hands it the human's clicks and keys

export type Row = {
  readonly kind: 'folder' | 'note'
  readonly path: string
  readonly name: string
  readonly depth: number
  readonly open: boolean
}

// What the bar asks for besides the rows: a name for a new note or a note's new path, or whether to delete a note
export type Mode =
  | { readonly kind: 'none' }
  | { readonly kind: 'create', readonly value: string }
  | { readonly kind: 'rename', readonly from: string, readonly value: string }
  | { readonly kind: 'confirm', readonly path: string }

// What the pane does outside itself: a message to the worker, a note opened in front as the human's
export type Out = { post(data: ToWorker): void, open(path: string): void }

const NOTE = '.md'
const NONE: Mode = { kind: 'none' }

// A folder and a note may share a path, so a row is named by both
export const keyOf = (row: Pick<Row, 'kind' | 'path'>) => `${row.kind}:${row.path}`
export const labelOf = (row: Row) => shown(row.name)
export const question = (path: string) => `Move ${shown(path)} to the recycle bin?`

const join = (folder: string, name: string) => (folder === '' ? name : `${folder}/${name}`)
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

export class Pane {
  rows: readonly Row[] = []
  selected: string | null = null
  mode: Mode = NONE
  private readonly out: Out
  private readonly at = new Map<string, number>()
  private listed = new Map<string, Listed>()
  // The tree whose pieces are coming, put together by folder, and the seq of the last one shown
  private building: { seq: number, folders: Map<string, { folders: string[], notes: string[] }> } | null = null
  private shownSeq = -1
  // A note just made or renamed that no tree has shown yet, which the selection waits for
  private waiting: string | null = null
  private listing: string | null = null
  private told: string | null = null
  private asks = 0
  // The create or rename asked and not yet answered, whose answer closes the box
  private asked: number | null = null
  private changed: () => void = () => {}

  constructor(out: Out) {
    this.out = out
  }

  get status(): string | null {
    return this.told ?? this.listing
  }

  onChange(listener: () => void): void {
    this.changed = listener
  }

  ready(): void {
    this.out.post({ type: 'ready' })
  }

  receive(data: unknown): void {
    const message = toFrame(data)
    if (message === null) return
    if (message.type === 'status') {
      this.listing = message.text
      return this.changed()
    }
    if (message.type === 'answer') return this.answered(message)
    if (message.seq <= this.shownSeq) return
    if (message.part === 0 || this.building?.seq !== message.seq) {
      if (message.part !== 0) return
      this.building = { seq: message.seq, folders: new Map() }
    }
    for (const folder of message.folders) {
      const held = this.building.folders.get(folder.path) ?? { folders: [], notes: [] }
      held.folders.push(...folder.folders)
      held.notes.push(...folder.notes)
      this.building.folders.set(folder.path, held)
    }
    if (!message.last) return
    this.shownSeq = message.seq
    this.listed = new Map([...this.building.folders].map(([path, held]) => [path, { path, ...held }]))
    this.building = null
    this.showTree()
  }

  // The rows of the new tree, the selection kept on its row, else moved to the row now in its place
  private showTree(): void {
    const before = this.selected === null ? -1 : this.at.get(this.selected) ?? -1
    const rows: Row[] = []
    const walk = (path: string, depth: number) => {
      const folder = this.listed.get(path)
      if (folder === undefined) return
      for (const name of folder.folders) {
        const child = join(path, name)
        const open = this.listed.has(child)
        rows.push({ kind: 'folder', path: child, name, depth, open })
        if (open) walk(child, depth + 1)
      }
      for (const name of folder.notes) rows.push({ kind: 'note', path: join(path, name), name: name.endsWith(NOTE) ? name.slice(0, -NOTE.length) : name, depth, open: false })
    }
    walk('', 0)
    this.rows = rows
    this.at.clear()
    for (const [index, row] of rows.entries()) this.at.set(keyOf(row), index)
    if (this.selected !== null && this.at.has(this.selected)) this.waiting = null
    else if (this.selected !== null && this.waiting === null) {
      const moved = rows[Math.min(before, rows.length - 1)]
      this.selected = before < 0 || moved === undefined ? null : keyOf(moved)
    }
    this.reveal()
    this.changed()
  }

  // The first closed folder above the note the selection waits for opened, one each tree, so a note made or moved into
  // a closed folder shows. A folder no tree shows yet waits for the next
  private reveal(): void {
    if (this.waiting === null) return
    const parts = this.waiting.split('/')
    for (let depth = 1; depth < parts.length; depth++) {
      const folder = this.find(keyOf({ kind: 'folder', path: parts.slice(0, depth).join('/') }))
      if (folder === undefined) return
      if (!folder.open) return this.fold(folder, true)
    }
  }

  private answered(answer: Extract<ReturnType<typeof toFrame>, { type: 'answer' }>): void {
    const mine = answer.ask === this.asked
    if (mine) this.asked = null
    if (!answer.ok) {
      this.told = answer.text
      return this.changed()
    }
    this.told = null
    if (answer.path !== null) {
      this.selected = keyOf({ kind: 'note', path: answer.path })
      this.waiting = this.at.has(this.selected) ? null : answer.path
      this.reveal()
    }
    if (mine && (this.mode.kind === 'create' || this.mode.kind === 'rename')) this.mode = NONE
    this.changed()
  }

  // The row a key names in the tree shown
  find(key: string): Row | undefined {
    const index = this.at.get(key)
    return index === undefined ? undefined : this.rows[index]
  }

  private row(): Row | undefined {
    return this.selected === null ? undefined : this.find(this.selected)
  }

  select(key: string): void {
    if (!this.at.has(key) || key === this.selected) return
    this.selected = key
    this.waiting = null
    this.changed()
  }

  private selectAt(index: number): void {
    const row = this.rows[Math.max(0, Math.min(index, this.rows.length - 1))]
    if (row !== undefined) this.select(keyOf(row))
  }

  // A click on a row, or Enter or Space on it: a note opens, a folder opens or closes
  activate(key: string): void {
    const index = this.at.get(key)
    const row = index === undefined ? undefined : this.rows[index]
    if (row === undefined) return
    this.select(key)
    if (row.kind === 'note') this.out.open(row.path)
    else this.fold(row, !row.open)
  }

  private fold(row: Row, open: boolean): void {
    this.out.post({ type: 'fold', path: row.path, open })
  }

  private typing(): boolean {
    return this.mode.kind === 'create' || this.mode.kind === 'rename'
  }

  // A key pressed on the rows, true when the pane took it
  key(name: string): boolean {
    if (name === 'Escape') {
      if (this.mode.kind === 'none') return false
      this.cancel()
      return true
    }
    if (this.typing()) return false
    const index = this.selected === null ? undefined : this.at.get(this.selected)
    const row = this.row()
    switch (name) {
      case 'ArrowDown':
        this.selectAt(index === undefined ? 0 : index + 1)
        return true
      case 'ArrowUp':
        this.selectAt(index === undefined ? this.rows.length - 1 : index - 1)
        return true
      case 'Home':
        this.selectAt(0)
        return true
      case 'End':
        this.selectAt(this.rows.length - 1)
        return true
      case 'ArrowRight':
        if (row?.kind !== 'folder') return row !== undefined
        if (!row.open) this.fold(row, true)
        else if ((this.rows[index! + 1]?.depth ?? -1) > row.depth) this.selectAt(index! + 1)
        return true
      case 'ArrowLeft': {
        if (row === undefined) return false
        if (row.kind === 'folder' && row.open) this.fold(row, false)
        else if (row.depth > 0) this.select(keyOf({ kind: 'folder', path: parentOf(row.path) }))
        return true
      }
      case 'Enter':
      case ' ':
        if (this.selected === null) return false
        this.activate(this.selected)
        return true
      case 'F2':
        this.renaming()
        return true
      case 'Delete':
        this.asking()
        return true
      default:
        return false
    }
  }

  private show(mode: Mode): void {
    this.mode = mode
    this.told = null
    this.changed()
  }

  // A new note starts in the selected folder, or in the selected note's
  creating(): void {
    const row = this.row()
    const at = row === undefined ? '' : row.kind === 'folder' ? `${row.path}/` : row.path.slice(0, row.path.lastIndexOf('/') + 1)
    this.show({ kind: 'create', value: at })
  }

  // On the selected note: the box holds the path less .md as New note's does and the worker puts .md back
  renaming(): void {
    const row = this.row()
    if (row?.kind !== 'note' || this.typing()) return
    this.show({ kind: 'rename', from: row.path, value: row.path.endsWith(NOTE) ? row.path.slice(0, -NOTE.length) : row.path })
  }

  asking(): void {
    const row = this.row()
    if (row?.kind !== 'note' || this.typing()) return
    this.show({ kind: 'confirm', path: row.path })
  }

  cancel(): void {
    this.asked = null
    this.show(NONE)
  }

  typed(value: string): void {
    if (this.mode.kind === 'create' || this.mode.kind === 'rename') this.mode = { ...this.mode, value }
  }

  submit(): void {
    const mode = this.mode
    if ((mode.kind !== 'create' && mode.kind !== 'rename') || mode.value.trim() === '') return
    const ask = ++this.asks
    this.asked = ask
    this.out.post(mode.kind === 'create' ? { type: 'create', ask, path: mode.value } : { type: 'rename', ask, from: mode.from, to: mode.value })
  }

  // The question closes before the ask goes, so a Yes clicked again finds nothing to confirm
  confirm(): void {
    if (this.mode.kind !== 'confirm') return
    const { path } = this.mode
    this.show(NONE)
    this.out.post({ type: 'delete', ask: ++this.asks, path })
  }
}
