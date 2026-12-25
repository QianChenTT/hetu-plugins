import { BLIND, type Listed, RELOADED, toFrame, type ToWorker } from '../protocol.ts'
import { shown } from '../../../shared/shown.ts'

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

// What the pane does outside itself: a message to the worker, a note opened in front as the human's and the drag tokens
// taken so far dropped
export type Out = { post(data: ToWorker): void, open(path: string): void, dropTokens(): void }
// Whether the frame runs on a Mac, whose delete key sends Backspace
export type Where = { readonly mac: boolean }

const NOTE = '.md'
const NONE: Mode = { kind: 'none' }
// Trees in a row that neither show the note the selection waits for nor open a folder toward it, after which it is
// taken as gone, made and removed before a tree showed it
const WAIT_TREES = 3
const READING = 'The notes are being read again, try in a moment'
const NOTHING_ASKED = `${BLIND}, so it can’t create, rename or delete them`
// Between two asks for a new tree or a new subscription as the human asks about a row and may not, so a key held down
// asks once
const NUDGE_MS = 1000

// A folder and a note may share a path, so a row is named by both
export const keyOf = (row: Pick<Row, 'kind' | 'path'>) => `${row.kind}:${row.path}`
export const labelOf = (row: Row) => shown(row.name)
// The question a delete asks and its yes, with the name the system gives where the note goes
export const deleteWords = (path: string, mac: boolean) => ({
  question: `Move ${shown(path)} to the ${mac ? 'Trash' : 'recycle bin'}?`,
  yes: `Move to ${mac ? 'Trash' : 'recycle bin'}`,
})

const join = (folder: string, name: string) => (folder === '' ? name : `${folder}/${name}`)
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

export class Pane {
  rows: readonly Row[] = []
  selected: string | null = null
  // Where the keyboard stands with no row selected: the row now in the place of the selected one that went
  resting: string | null = null
  mode: Mode = NONE
  private readonly out: Out
  private readonly where: Where
  private readonly at = new Map<string, number>()
  private listed = new Map<string, Listed>()
  // The run of the tree shown, which the human is asked under, and the run of the last piece taken, ahead of it until that
  // run's first whole tree. Then the tree whose pieces are coming, put together by folder with the count of pieces taken,
  // the seq of the last one shown and the seq of the last tree asked for again
  private run: string | null = null
  private coming: string | null = null
  private building: { seq: number, parts: number, folders: Map<string, { folders: string[], notes: string[] }> } | null = null
  private shownSeq = -1
  private askedAgain = -1
  // A note just made or renamed that no tree has shown yet, which the selection waits for, and the trees since that
  // brought it no nearer
  private waiting: string | null = null
  private misses = 0
  // Each folder asked open or closed whose tree hasn't come back yet, so a second click reads the first
  private readonly folding = new Map<string, boolean>()
  // The path the name box was filled with and the box's text for it, which a bidi mark shows as U+FFFD
  private filled: { path: string, text: string } | null = null
  private listing: string | null = null
  private told: string | null = null
  // The line of a rename box that closed by itself, the only copy of the name typed, kept until the next box or question
  private kept: string | null = null
  // Why the name box's ask was refused
  private refused: string | null = null
  private asks = 0
  // The row the human last picked or began to act on, and the latest ask sent by then. An answer to that ask or an
  // earlier one leaves the selection on it
  private chose: { readonly key: string, readonly since: number } | null = null
  // The question last put to the human about a note, by its number, and the last ask from before the notes were read
  // again, whose answer is about the rows before
  private question = 0
  private before = 0
  // The create or rename asks not answered yet, each with the note a rename moves, kept past the box being closed
  private readonly sent = new Map<number, string | null>()
  // The rows are from before a resync, so nothing is asked about them until every piece of the tree listed after it came.
  // tried says the human asked meanwhile
  private old = false
  private tried = false
  // The worker hears of no change, another notes folder included, so nothing is asked at all
  private blind = false
  private nudged = -Infinity
  // The create or rename asked and not yet answered, whose answer closes the box
  private asked: number | null = null
  // The human's last press in the frame while focus stays in it, not yet spent on an open, and the create it asked. Each
  // press is an object of its own, so the note made opens only while no other came after
  private press: object | null = null
  private made: { readonly ask: number, press: object } | null = null
  private changed: () => void = () => {}

  constructor(out: Out, where: Where) {
    this.out = out
    this.where = where
  }

  get status(): string | null {
    const now = this.blind ? NOTHING_ASKED : this.tried ? this.listing ?? READING : null
    const lines = [this.kept, this.told, now ?? (this.told === null ? this.listing : null)].filter(line => line !== null)
    return lines.length === 0 ? null : lines.join('. ')
  }

  // The line beside the name box
  get boxLine(): string | null {
    return this.refused
  }

  // The human pressed in the frame, or pressed Enter in it, as hetu counts presses there
  pressed(): void {
    this.press = {}
  }

  // Focus left the frame, so a press in it is worth nothing anymore
  left(): void {
    this.press = null
  }

  private open(path: string): void {
    this.press = null
    this.out.open(path)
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
      if (message.blind && !this.blind) this.reread(null)
      this.blind = message.blind
      return this.changed()
    }
    if (message.type === 'answer') return this.answered(message)
    if (message.type === 'resync') {
      this.reread(RELOADED)
      return this.changed()
    }
    // A new run may number its trees from 1 again and has no ask of this frame's out. One that comes with no resync
    // heard before it, as from a worker started again, may list another notes folder too, so its first piece says what a
    // resync says. The rows stay old until its last
    if (message.run !== this.coming) {
      const again = this.coming !== null
      if (again && !this.old) this.reread(RELOADED)
      this.coming = message.run
      this.shownSeq = -1
      this.askedAgain = -1
      this.building = null
      this.asked = null
      if (again) {
        this.ready()
        this.changed()
      }
    }
    if (message.seq <= this.shownSeq || message.seq < (this.building?.seq ?? -1)) return
    if (message.seq !== this.building?.seq && message.part === 0) this.building = { seq: message.seq, parts: 0, folders: new Map() }
    // A piece missing, refused on its way, leaves a tree with names missing: it is dropped and asked for again
    if (this.building?.seq !== message.seq || message.part !== this.building.parts) {
      this.building = null
      if (this.askedAgain === message.seq) return
      this.askedAgain = message.seq
      return this.ready()
    }
    this.building.parts++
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
    if (message.run !== this.run) this.renewed(message.run)
    this.showTree()
  }

  // The rows change to those of a new run in one step. A row picked meanwhile was one of the old ones
  private renewed(run: string): void {
    this.run = run
    this.old = false
    this.tried = false
    this.unselect()
  }

  private unselect(): void {
    this.resting = this.selected ?? this.resting
    this.selected = null
    this.waiting = null
  }

  // The rows shown may be of another notes folder than the one there now. The delete question and the rename box close,
  // since the note they name may be another one there, and a line says so with the name typed. The box of a new note
  // stays with its text, since it names no note there is, and its line asks to look at the path. No row stays selected,
  // so a Delete is about a row picked since. why is null as the worker went blind, which has a line of its own
  private reread(why: string | null): void {
    const { mode } = this
    if (mode.kind === 'confirm') this.told = why === null ? `${mode.path} was not deleted` : `${why}, so ${mode.path} was not deleted`
    if (mode.kind === 'rename') {
      const closed = why === null ? `The rename of ${mode.from} closed` : `${why}, so the rename of ${mode.from} closed`
      if (mode.value === this.filled?.text) this.told = closed
      else this.kept = `${closed}. You typed ${mode.value}`
    }
    if (mode.kind !== 'create') this.mode = NONE
    else if (why !== null) this.refused = `${why}, look at the path before you create it`
    this.old = true
    this.before = this.asks
    this.asked = null
    this.made = null
    this.chose = null
    this.folding.clear()
    this.unselect()
    this.out.dropTokens()
  }

  // Whether nothing may be asked now, the rows too old or the worker blind, with a line saying so. The worker is asked for
  // what is missing, the whole tree or its subscription, since it may have given up sending the one and never tries the
  // other by itself
  private stale(): boolean {
    if (!this.old && !this.blind) return false
    this.told = null
    this.tried = this.old
    const now = performance.now()
    if (now - this.nudged >= NUDGE_MS) {
      this.nudged = now
      this.out.post({ type: this.blind ? 'listen' : 'ready' })
    }
    this.changed()
    return true
  }

  // The rows of the new tree, the selection kept on its row, else moved to the row now in its place when a folder closed
  // over it. A row gone leaves none selected, so a second Delete is never about a note not picked
  private showTree(): void {
    const held = this.selected ?? this.resting
    const before = held === null ? -1 : this.at.get(held) ?? -1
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
    for (const [path, open] of this.folding) {
      const folder = this.find(keyOf({ kind: 'folder', path }))
      if (folder === undefined || folder.open === open) this.folding.delete(path)
    }
    if (this.selected !== null && this.at.has(this.selected)) this.waiting = null
    else if (this.waiting !== null) {
      if (this.reveal()) this.misses = 0
      else if (++this.misses >= WAIT_TREES) {
        this.waiting = null
        this.selected = null
      }
    } else if (held !== null && !this.at.has(held)) {
      const row = before < 0 ? undefined : rows[Math.min(before, rows.length - 1)]
      const moved = row === undefined ? null : keyOf(row)
      const folded = this.selected !== null && this.hidden(held.slice(held.indexOf(':') + 1))
      this.selected = folded ? moved : null
      this.resting = folded ? null : moved
    }
    this.changed()
  }

  // Whether a closed folder of the tree holds the path
  private hidden(path: string): boolean {
    for (let up = parentOf(path); up !== ''; up = parentOf(up)) if (this.find(keyOf({ kind: 'folder', path: up }))?.open === false) return true
    return false
  }

  // The first closed folder above the note the selection waits for opened, one each tree, so a note made or moved into
  // a closed folder shows. A folder no tree shows yet waits for the next. true when a folder was asked open
  private reveal(): boolean {
    if (this.waiting === null) return false
    const parts = this.waiting.split('/')
    for (let depth = 1; depth < parts.length; depth++) {
      const folder = this.find(keyOf({ kind: 'folder', path: parts.slice(0, depth).join('/') }))
      if (folder === undefined) return false
      if (!folder.open) {
        this.fold(folder, true)
        return true
      }
    }
    return false
  }

  // An ask from before the notes were read again ends in a line, beside the one that told what closed. The note it made
  // or moved may be in the folder before, so it is neither selected nor opened
  private answeredLate(answer: Extract<ReturnType<typeof toFrame>, { type: 'answer' }>): void {
    const from = this.sent.get(answer.ask) ?? null
    this.sent.delete(answer.ask)
    // A delete done, or a rename to the name the note had
    if (answer.ok && (answer.path === null || answer.path === from)) return
    const text = !answer.ok ? answer.text : from === null ? `${answer.path} was made` : `${from} was moved to ${answer.path}`
    this.told = this.told === null ? text : `${this.told}. ${text}`
    this.changed()
  }

  private answered(answer: Extract<ReturnType<typeof toFrame>, { type: 'answer' }>): void {
    if (answer.ask <= this.before) return this.answeredLate(answer)
    const mine = answer.ask === this.asked
    if (mine) this.asked = null
    const made = this.made?.ask === answer.ask ? this.made : null
    if (made !== null) this.made = null
    const from = this.sent.get(answer.ask) ?? null
    this.sent.delete(answer.ask)
    if (!answer.ok) {
      if (mine) this.refused = answer.text
      else this.told = answer.text
      return this.changed()
    }
    this.told = null
    if (mine) this.refused = null
    // The note being renamed, picked at its old name, is followed to the new one
    const followed = from === null ? null : keyOf({ kind: 'note', path: from })
    const passed = this.chose !== null && this.chose.since >= answer.ask && this.chose.key !== followed
    if (answer.path !== null && !passed) {
      this.resting = null
      this.selected = keyOf({ kind: 'note', path: answer.path })
      this.waiting = this.at.has(this.selected) ? null : answer.path
      this.misses = 0
      this.reveal()
    }
    if (mine && (this.mode.kind === 'create' || this.mode.kind === 'rename')) this.mode = NONE
    // However late the answer, unless the human did something else since the press that made the note. hetu alone says
    // where it opens: in front while it counts that press, OPEN_GRACE_MS, and in the background after
    if (mine && answer.path !== null && made !== null && made.press === this.press) this.open(answer.path)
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

  private choose(key: string): void {
    this.chose = { key, since: this.asks }
  }

  select(key: string): void {
    if (!this.at.has(key)) return
    this.choose(key)
    if (key === this.selected) return
    this.selected = key
    this.resting = null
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
    if (row.kind === 'note') this.open(row.path)
    else this.fold(row, !this.isOpen(row))
  }

  // A folder as the human last asked for it, open or closed, before the tree comes back
  private isOpen(row: Row): boolean {
    return this.folding.get(row.path) ?? row.open
  }

  private fold(row: Row, open: boolean): void {
    this.folding.set(row.path, open)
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
    if (this.resting !== null && (name === 'ArrowDown' || name === 'ArrowUp')) {
      this.select(this.resting)
      return true
    }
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
        if (!this.isOpen(row)) this.fold(row, true)
        else if ((this.rows[index! + 1]?.depth ?? -1) > row.depth) this.selectAt(index! + 1)
        return true
      case 'ArrowLeft': {
        if (row === undefined) return false
        if (row.kind === 'folder' && this.isOpen(row)) this.fold(row, false)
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
      case 'Backspace':
        if (!this.where.mac) return false
        this.asking()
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
    this.refused = null
    if (mode.kind !== 'none') this.kept = null
    this.changed()
  }

  // The box filled with a path as the rows draw it
  private fill(path: string): string {
    this.filled = { path, text: shown(path) }
    return this.filled.text
  }

  // A new note starts in the selected folder, or in the selected note's
  creating(): void {
    if (this.stale()) return
    const row = this.row()
    const at = row === undefined ? '' : row.kind === 'folder' ? `${row.path}/` : row.path.slice(0, row.path.lastIndexOf('/') + 1)
    this.show({ kind: 'create', value: this.fill(at) })
  }

  // On the selected note: the box holds the path less .md as New note's does and the worker puts .md back
  renaming(): void {
    const row = this.row()
    if (row?.kind !== 'note' || this.typing() || this.stale()) return
    this.choose(keyOf(row))
    this.put(row.path)
    this.show({ kind: 'rename', from: row.path, value: this.fill(row.path.endsWith(NOTE) ? row.path.slice(0, -NOTE.length) : row.path) })
  }

  asking(): void {
    const row = this.row()
    if (row?.kind !== 'note' || this.typing() || this.stale()) return
    this.choose(keyOf(row))
    this.put(row.path)
    this.show({ kind: 'confirm', path: row.path })
  }

  // The worker told as the human is asked, so the yes is about the note as it is now
  private put(path: string): void {
    this.out.post({ type: 'question', question: ++this.question, run: this.run ?? '', path })
  }

  cancel(): void {
    this.asked = null
    this.show(NONE)
  }

  typed(value: string): void {
    if (this.mode.kind === 'create' || this.mode.kind === 'rename') this.mode = { ...this.mode, value }
  }

  // One ask at a time, so Enter pressed again while it is out sends nothing and only stands for the press that asked. The
  // part of the box still as it was filled goes as the path it was filled with, a bidi mark in it as it is
  submit(): void {
    const mode = this.mode
    // Enter again while the ask is out asks for that note anew, over a row picked since
    if (this.asked !== null) this.chose = null
    if (this.asked !== null && this.made?.ask === this.asked && this.press !== null) this.made.press = this.press
    if ((mode.kind !== 'create' && mode.kind !== 'rename') || mode.value.trim() === '' || this.asked !== null || this.stale()) return
    const filled = this.filled
    const value = filled !== null && mode.value.startsWith(filled.text) ? `${filled.path}${mode.value.slice(filled.text.length)}` : mode.value
    const ask = ++this.asks
    this.asked = ask
    this.sent.set(ask, mode.kind === 'rename' ? mode.from : null)
    this.made = mode.kind === 'create' && this.press !== null ? { ask, press: this.press } : null
    this.out.post(mode.kind === 'create' ? { type: 'create', ask, run: this.run ?? '', path: value } : { type: 'rename', ask, question: this.question, from: mode.from, to: value })
  }

  // The question closes before the ask goes, so a Yes clicked again finds nothing to confirm. Its row is no longer
  // selected, gone or not, so a Delete before the next tree asks about nothing
  confirm(): void {
    if (this.mode.kind !== 'confirm') return
    const { path } = this.mode
    this.selected = null
    this.resting = keyOf({ kind: 'note', path })
    this.show(NONE)
    this.out.post({ type: 'delete', ask: ++this.asks, question: this.question, path })
  }
}
