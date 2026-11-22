import { type PluginContext, Refused } from '@hetu/sdk'
import type { Committer } from './committer.ts'
import { LOG_LIMIT, type LogEntry, type Picked, refusedView, viewOf } from './view.ts'

type Ctx = Pick<PluginContext, 'ui' | 'editor' | 'history' | 'try'>

// The git view of one run: the note open in the editor that it shows, last opened unless the human picks another of the
// open notes, its commits through history.log and a picked commit's text through history.read. Restore is an edit in
// the editor, which the human saves, so nothing it does reaches the disk and the save names git as onBehalf
export class Viewer {
  private readonly ctx: Ctx
  private readonly committer: Pick<Committer, 'parked' | 'watch'>
  private readonly views = new Set<string>()
  private notes = new Map<string, string>()
  private note: string | null = null
  private commits: readonly LogEntry[] = []
  private picked: Picked | null = null
  private status: string | null = null

  constructor(ctx: Ctx, committer: Pick<Committer, 'parked' | 'watch'>) {
    this.ctx = ctx
    this.committer = committer
  }

  // The handlers go first, so events held for start reach them
  async start(): Promise<void> {
    this.ctx.ui.on('view.opened', event => {
      this.views.add(event.instance)
      void this.draw()
    })
    this.ctx.ui.on('view.closed', event => this.views.delete(event.instance))
    this.ctx.ui.on('view.event', event => {
      if (!this.views.has(event.instance)) return
      if (event.node === 'note' && event.type === 'change' && typeof event.value === 'string') void this.show(event.value)
      else if (event.node === 'restore' && event.type === 'click') void this.restore()
      else if (event.type === 'click' && event.node.startsWith('c')) void this.pick(event.node.slice(1))
    })
    this.ctx.editor.on('opened', event => void this.refreshNotes('instance' in event ? event.instance : null))
    this.ctx.editor.on('closed', event => void this.refreshNotes(null, 'instance' in event ? event.instance : null))
    this.committer.watch(() => void this.load())
    await this.refreshNotes(null)
  }

  // The open notes again, then the one named, or another when the one shown closed
  private async refreshNotes(instance: string | null, closed: string | null = null): Promise<void> {
    const listed = await this.ctx.try(this.ctx.editor.instances())
    this.notes = new Map(listed.ok ? listed.value.filter(note => note.instance !== closed).map(note => [note.instance, note.path]) : [])
    if (instance !== null && this.notes.has(instance)) await this.show(instance)
    else if (this.note === null || !this.notes.has(this.note)) await this.show([...this.notes.keys()].at(-1) ?? null)
    else await this.draw()
  }

  private async show(instance: string | null): Promise<void> {
    if (instance !== null && !this.notes.has(instance)) return
    if (instance !== this.note) this.picked = null
    this.note = instance
    this.status = null
    await this.load()
  }

  // An answer for a note no longer shown is dropped
  private async load(): Promise<void> {
    const note = this.note
    const path = note === null ? undefined : this.notes.get(note)
    if (path === undefined) this.commits = []
    else {
      const listed = await this.ctx.try(this.ctx.history.log({ path, limit: LOG_LIMIT }))
      if (this.note !== note) return
      this.commits = listed.ok ? listed.value.commits : []
      if (!listed.ok) this.status = `History refused: ${listed.refused.code}`
    }
    await this.draw()
  }

  private async pick(commit: string): Promise<void> {
    const instance = this.note
    const path = instance === null ? undefined : this.notes.get(instance)
    if (instance === null || path === undefined || !this.commits.some(entry => entry.commit === commit)) return
    const old = await this.ctx.try(this.ctx.history.read({ path, commit }))
    const now = await this.ctx.try(this.ctx.editor.read(instance))
    if (this.note !== instance) return
    if (!old.ok || !now.ok) this.status = `Read refused: ${old.ok ? (now as { refused: Refused }).refused.code : old.refused.code}`
    else this.picked = { commit, atCommit: old.value.text, inEditor: now.value.text }
    await this.draw()
  }

  // The whole text replaced by the picked commit's, at the version just read, which the drawer rebases over typing since
  private async restore(): Promise<void> {
    const instance = this.note
    const picked = this.picked
    if (instance === null || picked === null) return
    try {
      const now = await this.ctx.editor.read(instance)
      await this.ctx.editor.edit(instance, now.version, [[now.text.length, ...picked.atCommit.split('\n')]])
      this.picked = { ...picked, inEditor: picked.atCommit }
      this.status = 'Restored in the editor, save to keep it'
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      this.status = `Restore refused: ${err.code}`
    }
    await this.draw()
  }

  // A draw the drawer refuses leaves the view as it was, so a line saying why is drawn in its place
  private async draw(): Promise<void> {
    const parked = this.note === null ? null : this.committer.parked(this.notes.get(this.note) ?? '')
    const tree = viewOf({ notes: this.notes, note: this.note, commits: this.commits, picked: this.picked, parked, status: this.status })
    for (const view of this.views) {
      const drawn = await this.ctx.try(this.ctx.ui.views.draw(view, tree))
      if (!drawn.ok) await this.ctx.try(this.ctx.ui.views.draw(view, refusedView(drawn.refused.code)))
    }
  }
}
