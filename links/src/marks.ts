import { ChangeSet, Text } from '@codemirror/state'
import type { EditorClient, PluginContext } from '@hetu/sdk'
import type { Current } from './current.ts'
import { type LinkIndex, readOr } from './links.ts'
import { type Inline, inlineLinks, parseNote, type Parsed } from './markdown.ts'

// A link mark on the text of each inline Markdown link to a note, whose Ctrl+click, Cmd+click on macOS, opens that note.
// It keeps a copy of each open note's text from editor.read in step with each change list editor.changed brings, read
// again when a version is missed, and marks the range the editor draws and a margin around it

// The bridge's cap on one plugin's marks on one note
export const MAX_MARKS = 5000
// Characters marked past each end of the range the editor draws, so a short scroll shows marked text at once
export const MARGIN = 2000
// A note longer than this is slow to parse whole and gets no marks
export const MAX_LENGTH = 1_000_000
const SET = 'links'
// Changes wait this long for more before the text is read for links, and this many times as long as the note's last pass
// took, so typing in a note slow to read leaves the worker free
const PASS_MS = 50
const PASS_TIMES = 4
// What was refused for a passing reason is asked again after this, a second as the bridge counts its budgets
const RETRY_MS = 1000

type Mark = Parameters<EditorClient['decorate']>[3][number]
type Range = { readonly from: number, readonly to: number }
// A mark as laid: where its text and its whole link are in the copy now, the note the link named and the version of the
// first change that touched the link, from which on it may name another
type Laid = { text: Range, link: Range, readonly path: string, staleFrom: number }
type OpenNote = {
  // Null until a read lands. heard is the latest version told
  text: Text | null
  version: number
  reading: boolean
  heard: number
  viewport: Range
  // The last parse and the changes since, behind while the text is newer
  parsed: Parsed | null
  since: ChangeSet | null
  behind: boolean
  laid: Map<string, Laid>
  marked: boolean
  sending: boolean
  // A pass is set to run, one is due once the marks on their way are answered, or a refusal is being waited out
  due: boolean
  again: boolean
  waiting: boolean
  // The last marks sent were refused not-granted, as while ui.decoration is withdrawn
  denied: boolean
  took: number
}

export class Marks {
  private readonly ctx: PluginContext
  private readonly index: LinkIndex
  private readonly current: Current
  private readonly notes = new Map<string, OpenNote>()
  // Told of a throw that is no refusal
  private readonly threw: (err: unknown) => void
  private ids = 0

  constructor(ctx: PluginContext, index: LinkIndex, current: Current, threw: (err: unknown) => void) {
    this.ctx = ctx
    this.index = index
    this.current = current
    this.threw = threw
  }

  start(): void {
    const { editor } = this.ctx
    editor.on('opened', event => {
      if (event.topic === 'editor.opened') this.track(event.instance, this.notes.get(event.instance)?.viewport)
    })
    editor.on('closed', event => {
      if (event.topic === 'editor.closed') this.notes.delete(event.instance)
    })
    editor.on('viewport', event => {
      if (event.topic !== 'editor.viewport') return
      const note = this.notes.get(event.instance)
      if (note === undefined) return this.track(event.instance, { from: event.from, to: event.to })
      note.viewport = { from: event.from, to: event.to }
      this.schedule(event.instance, note)
    })
    editor.on('changed', event => {
      if (event.topic !== 'editor.changed') return
      const note = this.notes.get(event.instance)
      if (note === undefined) return this.track(event.instance)
      note.heard = event.version
      if (note.text === null || event.version <= note.version) return this.schedule(event.instance, note)
      if (event.version === note.version + 1 && apply(note, note.text, event.changes)) this.schedule(event.instance, note)
      else void this.read(event.instance, note)
    })
    // The open is asked in the turn the click comes in, since the open in front it gives lasts 500 ms
    editor.on('link', event => {
      if (event.topic !== 'editor.link') return
      const note = this.notes.get(event.instance)
      const laid = note?.laid.get(event.id)
      if (note === undefined || laid === undefined || event.version > note.version || event.version >= laid.staleFrom) return
      void this.ctx.try(editor.open(laid.path))
    })
    this.ctx.onStop(() => this.notes.clear())
  }

  // The notes changed, so a link may name another one or none
  redraw(): void {
    for (const [instance, note] of this.notes) this.schedule(instance, note)
  }

  private track(instance: string, viewport: Range = { from: 0, to: 0 }): void {
    const note: OpenNote = {
      text: null, version: 0, reading: false, heard: 0, viewport, parsed: null, since: null, behind: true, laid: new Map(), marked: false,
      sending: false, due: false, again: false, waiting: false, denied: false, took: 0,
    }
    this.notes.set(instance, note)
    void this.read(instance, note)
  }

  private live(instance: string, note: OpenNote): boolean {
    return this.notes.get(instance) === note
  }

  // Reads the note's text and its path. What a missed change did to the links is not known, so no mark laid counts past it
  private async read(instance: string, note: OpenNote): Promise<void> {
    if (note.reading || note.waiting) return
    for (const laid of note.laid.values()) laid.staleFrom = Math.min(laid.staleFrom, note.version + 1)
    Object.assign(note, { text: null, parsed: null, since: null, behind: true, reading: true })
    await this.current.refresh()
    const got = await this.ctx.try(this.ctx.editor.read(instance))
    note.reading = false
    if (!this.live(instance, note)) return
    if (!got.ok) return this.refused(instance, note, got.refused.code)
    if (note.heard > got.value.version) return this.read(instance, note)
    note.text = Text.of(got.value.text.split('\n'))
    note.version = got.value.version
    this.schedule(instance, note)
  }

  // A note closed or no longer to be read is forgotten. After any other refusal the next event tries again
  private refused(instance: string, note: OpenNote, code: string): void {
    if (code === 'not-found' || code === 'not-granted') this.notes.delete(instance)
    if (code !== 'stale' && code !== 'throttled') return
    note.waiting = true
    setTimeout(() => {
      note.waiting = false
      if (this.live(instance, note)) void this.read(instance, note)
    }, RETRY_MS)
  }

  // A pass soon, one for all that comes until then
  private schedule(instance: string, note: OpenNote): void {
    if (note.text === null) return void this.read(instance, note)
    if (note.due) return
    note.due = true
    setTimeout(() => {
      note.due = false
      if (!this.live(instance, note) || note.text === null || note.waiting) return
      if (note.sending) note.again = true
      else void this.pass(instance, note, note.text).catch(this.threw)
    }, note.denied ? RETRY_MS : Math.max(PASS_MS, note.took * PASS_TIMES))
  }

  // The links to notes near the range drawn laid as marks, nothing sent when they are the marks there already. No marks at
  // all and no parse after a refusal not-granted, until a call with none is taken
  private async pass(instance: string, note: OpenNote, text: Text): Promise<void> {
    const at = performance.now()
    const next = note.denied ? new Map<string, Laid>() : this.links(instance, note, text)
    note.took = performance.now() - at
    const { laid } = note
    if (note.marked && next.size === laid.size && [...next.keys()].every(id => laid.has(id))) return
    const marks = [...next].map(([id, { text: { from, to } }]): Mark => ({ kind: 'link', from, to, id }))
    // A click meanwhile may be on a mark of either and a change reaches both
    note.laid = new Map([...laid, ...next])
    note.sending = true
    const sent = await this.ctx.try(this.ctx.editor.decorate(instance, note.version, SET, marks))
    note.sending = false
    if (!this.live(instance, note)) return
    note.again ||= sent.ok && note.denied
    note.denied = !sent.ok && sent.refused.code === 'not-granted'
    note.laid = sent.ok ? next : note.denied ? new Map() : laid
    note.marked = !note.denied && (note.marked || sent.ok)
    if (!sent.ok && !note.denied) this.refused(instance, note, sent.refused.code)
    if (note.again) this.schedule(instance, note)
    note.again = false
  }

  // The marks of the links to notes near the range drawn, each under the id it is laid with or a new one
  private links(instance: string, note: OpenNote, text: Text): Map<string, Laid> {
    const path = this.current.pathOf(instance)
    const parsed = this.parse(note, text)
    if (path === null || parsed === null) return new Map()
    const [from, to] = [Math.min(note.viewport.from, text.length), Math.min(note.viewport.to, text.length)]
    const named = inlineLinks(parsed, from - MARGIN, to + MARGIN).flatMap((link): (Inline & { path: string })[] => {
      const names = this.index.noteOf(link.target, path)
      return names === null ? [] : [{ ...link, path: names }]
    })
    const far = ({ link }: Inline) => Math.max(0, from - link.to, link.from - to)
    if (named.length > MAX_MARKS) named.sort((a, b) => far(a) - far(b)).splice(MAX_MARKS)
    const keyOf = (words: Range, names: string) => `${words.from} ${words.to} ${names}`
    const known = new Map<string, [string, Laid]>()
    for (const [id, laid] of note.laid) if (laid.staleFrom === Infinity) known.set(keyOf(laid.text, laid.path), [id, laid])
    return new Map(named.map(({ text: words, link, path: names }) => (
      known.get(keyOf(words, names)) ?? [`l${++this.ids}`, { text: words, link, path: names, staleFrom: Infinity }]
    )))
  }

  private parse(note: OpenNote, text: Text): Parsed | null {
    if (!note.behind) return note.parsed
    const { parsed, since } = note
    note.parsed = text.length > MAX_LENGTH ? null : readOr(null, text.length, () => parseNote(text.toString(), parsed === null || since === null ? undefined : { parsed, since }))
    note.since = null
    note.behind = false
    return note.parsed
  }
}

// A change list onto the copy and the marks laid, false when it doesn't fit the text
function apply(note: OpenNote, text: Text, changes: unknown): boolean {
  let set: ChangeSet
  try {
    set = ChangeSet.fromJSON(changes)
    note.text = set.apply(text)
  } catch {
    return false
  }
  note.version++
  note.since = note.since === null ? set : note.since.compose(set)
  note.behind = true
  const moved = ({ from, to }: Range): Range => ({ from: set.mapPos(from, 1), to: set.mapPos(to, -1) })
  // Until the editor tells of the range it draws now. One past the text as it was is kept to it
  note.viewport = moved({ from: Math.min(note.viewport.from, text.length), to: Math.min(note.viewport.to, text.length) })
  for (const laid of note.laid.values()) {
    if (set.touchesRange(laid.link.from, laid.link.to) !== false) laid.staleFrom = Math.min(laid.staleFrom, note.version)
    laid.text = moved(laid.text)
    laid.link = moved(laid.link)
  }
  return true
}
