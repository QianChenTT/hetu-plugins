import { definePlugin, type PluginContext, type UiEvent } from '@hetu/sdk'
import { Current } from './current.ts'
import {
  applyChanges, type ChangeJson, definitionsBlock, type Footnote, footnoteOf, footnotes, insertFootnote, linkId, references, setDefinition,
} from './footnotes.ts'
import { Ids, viewOf } from './view.ts'

// The key that puts a numbered footnote in, the plugin's own binding until a shortcuts plugin holds the table
export const INSERT_KEY = 'Mod-Shift-f'
const INSERT = 'insert'
// The set of marks hiding the definitions and the group they are in
const DEFINITIONS = 'definitions'
// The set of link marks over the references in the text
const REFERENCES = 'references'

type ViewEvent = Extract<UiEvent, { topic: 'view.event' }>
type CommandEvent = { command: string, instance: string | null, version?: number, selection?: { anchor: number, head: number }[] }
type ChangedEvent = { instance: string, version: number, changes: ChangeJson }
type LinkEvent = { instance: string, version: number, id: string }
// A note's text as the plugin last read it, kept in step with each change list the editor tells
type Copy = { text: string, version: number }

// A throw that isn't a refusal is a bug in footnotes. It is logged, so no promise left running ends unhandled
function threw(err: unknown): void {
  console.error('footnotes: a task threw', err)
}

// The view under the note and the key, on the note the human has open. Every change goes through editor.edit, which the
// human saves
export class Footnotes {
  private readonly ctx: PluginContext
  private readonly current: Current
  private readonly instances = new Set<string>()
  private readonly copies = new Map<string, Copy>()
  private readonly ids = new Ids()
  private readonly drafts = new Map<string, string>()
  private highlighted: string | null = null
  private status: string | null = null
  // The note the rows' ids and drafts belong to
  private shownNote: string | null = null
  // The note and version the definitions were last hidden and the references marked for
  private marked: { instance: string, version: number } | null = null
  private drawing = false
  private drawAgain = false

  constructor(ctx: PluginContext) {
    this.ctx = ctx
    this.current = new Current(ctx.editor, () => this.draw())
  }

  async start(): Promise<void> {
    // Before the current note's handlers, so a change is in the copy when the draw after it reads the copy
    this.ctx.editor.on('changed', event => this.changed(event as unknown as ChangedEvent))
    this.ctx.editor.on('command', event => void this.command(event as unknown as CommandEvent).catch(threw))
    this.ctx.editor.on('link', event => void this.clicked(event as unknown as LinkEvent).catch(threw))
    this.current.start()
    this.ctx.ui.on('view.opened', event => {
      this.instances.add(event.instance)
      this.draw()
    })
    this.ctx.ui.on('view.closed', event => {
      this.instances.delete(event.instance)
    })
    // A note closed is told only to a plugin that marked it, so the open notes are listed again when the view shows
    this.ctx.ui.on('view.shown', () => void this.current.refresh().then(() => this.draw()).catch(threw))
    this.ctx.ui.on('view.event', event => void this.heard(event).catch(threw))
    // Kept by the SDK and sent again on each new port, so a refusal while no editor page is open passes
    await this.ctx.try(this.ctx.editor.bind([{ key: INSERT_KEY, command: INSERT }]))
  }

  // Marks a footnote's row in the view until another note is open, which a Ctrl+click on its reference in the text
  // does through the link mark
  highlight(id: string): void {
    this.highlighted = id
    this.draw()
  }

  draw(): void {
    void this.paint().catch(threw)
  }

  // A Ctrl+click, Cmd+click on macOS, on a reference's link mark. The click was in that note, so it is the current one
  // before the row is marked, else the draw for a note moved to would unmark it
  private async clicked(event: LinkEvent): Promise<void> {
    const id = footnoteOf(event.id)
    if (id === null) return
    await this.current.touch(event.instance)
    this.highlight(id)
  }

  private changed(event: ChangedEvent): void {
    const copy = this.copies.get(event.instance)
    if (copy === undefined) return
    if (event.version !== copy.version + 1) {
      this.copies.delete(event.instance)
      return
    }
    try {
      this.copies.set(event.instance, { text: applyChanges(copy.text, event.changes), version: event.version })
    } catch {
      this.copies.delete(event.instance)
    }
  }

  // The note's text, read again when no copy is in step. Null when the read is refused
  private async textOf(instance: string): Promise<Copy | null> {
    const kept = this.copies.get(instance)
    if (kept !== undefined) return kept
    const read = await this.ctx.try(this.ctx.editor.read(instance))
    if (!read.ok) return null
    // A change told while the read was on its way is newer than nothing kept, so the read stands
    const copy = { text: read.value.text, version: read.value.version }
    this.copies.set(instance, copy)
    return copy
  }

  private async heard(event: ViewEvent): Promise<void> {
    if (!this.instances.has(event.instance)) return
    const id = this.ids.footnote(event.node)
    if (id === undefined || !event.node.startsWith('def-')) return
    if (event.type === 'input' && typeof event.value === 'string') {
      this.drafts.set(id, event.value)
      return
    }
    if (event.type !== 'change' && event.type !== 'submit') return
    const value = typeof event.value === 'string' ? event.value : this.drafts.get(id)
    this.drafts.delete(id)
    if (value === undefined) return
    await this.define(id, value)
  }

  // The footnote's definition changed to value in the open note, as an edit the human then saves
  private async define(id: string, value: string): Promise<void> {
    const note = this.current.get()
    const copy = note === null ? null : await this.textOf(note.instance)
    if (note === null || copy === null) return
    const footnote = footnotes(copy.text).find(each => each.id === id)
    if (footnote === undefined || footnote.text === value) return this.paint()
    const edited = await this.ctx.try(this.ctx.editor.edit(note.instance, copy.version, setDefinition(copy.text, footnote, value)))
    this.status = edited.ok ? null : `Can’t change [^${id}]: ${edited.refused.code}`
    if (!edited.ok) this.copies.delete(note.instance)
    await this.paint()
  }

  // The key in a note: [^n] at the cursor, [^n]: at the end of the note, the cursor after the reference and the new
  // footnote's row marked in the view, where its definition is written
  private async command(event: CommandEvent): Promise<void> {
    if (event.command !== INSERT || event.instance === null || event.version === undefined) return
    let copy = await this.textOf(event.instance)
    if (copy !== null && copy.version !== event.version) {
      this.copies.delete(event.instance)
      copy = await this.textOf(event.instance)
    }
    // The human typed on since the key, so the cursor it came with no longer says where
    if (copy === null || copy.version !== event.version) return
    const pos = Math.min(event.selection?.[0]?.head ?? copy.text.length, copy.text.length)
    const { changes, cursor, id } = insertFootnote(copy.text, pos, footnotes(copy.text))
    const edited = await this.ctx.try(this.ctx.editor.edit(event.instance, event.version, changes, { anchor: cursor, head: cursor }))
    this.status = edited.ok ? null : `Can’t put a footnote in: ${edited.refused.code}`
    if (edited.ok) this.highlighted = id
    await this.paint()
  }

  // Hides the block of definitions at the end of the note in the editor, the text left in the file, and marks each
  // reference outside it as a link whose click marks the footnote's row. The drawer maps the ranges over changes made
  // since and the caret rests after the line before the block, as with any hidden text
  private async mark(instance: string, copy: Copy): Promise<void> {
    if (this.marked?.instance === instance && this.marked.version === copy.version) return
    const block = definitionsBlock(copy.text)
    const hides = block === null ? [] : [{ kind: 'hide' as const, from: block.from, to: block.to, group: DEFINITIONS, edge: 'close' as const }]
    const links = references(copy.text, block).flatMap(({ id, from, to }) => {
      const link = linkId(id)
      return link === null ? [] : [{ kind: 'link' as const, from, to, id: link }]
    })
    const hid = await this.ctx.try(this.ctx.editor.decorate(instance, copy.version, DEFINITIONS, hides))
    const linked = await this.ctx.try(this.ctx.editor.decorate(instance, copy.version, REFERENCES, links))
    if (hid.ok && linked.ok) this.marked = { instance, version: copy.version }
  }

  // One draw at a time and one more after it when anything changed meanwhile
  private async paint(): Promise<void> {
    if (this.drawing) {
      this.drawAgain = true
      return
    }
    this.drawing = true
    try {
      do {
        this.drawAgain = false
        const note = this.current.get()
        if (note?.path !== this.shownNote) {
          this.shownNote = note?.path ?? null
          this.ids.clear()
          this.drafts.clear()
          this.highlighted = null
          this.status = null
        }
        // Only the open note's copy is kept, another note is read again once it is open
        for (const instance of this.copies.keys()) if (instance !== note?.instance) this.copies.delete(instance)
        const copy = note === null ? null : await this.textOf(note.instance)
        const listed: Footnote[] = copy === null ? [] : footnotes(copy.text)
        if (note !== null && copy !== null) await this.mark(note.instance, copy)
        const tree = viewOf({ note: note?.path ?? null, footnotes: listed, drafts: this.drafts, highlighted: this.highlighted, status: this.status, ids: this.ids })
        for (const instance of this.instances) await this.ctx.try(this.ctx.ui.views.draw(instance, tree))
      } while (this.drawAgain)
    } finally {
      this.drawing = false
    }
  }
}

// The plugin's start, which hands back the view so a test reaches the seam
export async function startFootnotes(ctx: PluginContext): Promise<Footnotes> {
  const view = new Footnotes(ctx)
  await view.start()
  return view
}

export default definePlugin({
  start: async ctx => {
    await startFootnotes(ctx)
  },
})
