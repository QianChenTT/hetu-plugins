import { type PluginContext, Refused } from '@hetu/sdk'
import type { Committer } from './committer.ts'
import { threw } from './threw.ts'
import { LOG_LIMIT, type LogEntry, type Picked, refusedView, viewOf } from './view.ts'

type Ctx = Pick<PluginContext, 'ui' | 'editor' | 'history' | 'try' | 'onStop'>

// The log is read again this long after the last commit heard, and at least once each MAX_RELOAD_MS while commits keep
// coming, so a burst of commits costs one read and not one each
export const RELOAD_MS = 100
const MAX_RELOAD_MS = 1000
// What the status line says when a picked commit is let go at a resync
export const RELOADED = 'Your notes were reloaded or the folder changed, pick the version again'

// The note history view of one run: the note open in the editor that it shows, last opened unless the human picks another of the
// open notes, its commits through history.log and a picked commit's text through history.read. Restore is an edit in
// the editor, which the human saves, so nothing it does reaches the disk and the save names note-history as onBehalf
export class Viewer {
  private readonly ctx: Ctx
  private readonly committer: Pick<Committer, 'parked' | 'watch' | 'opened' | 'blind' | 'resyncs' | 'listen'>
  private readonly views = new Set<string>()
  private notes = new Map<string, string>()
  private note: string | null = null
  private commits: readonly LogEntry[] = []
  private picked: Picked | null = null
  private status: string | null = null
  private reload: ReturnType<typeof setTimeout> | null = null
  private firstAsked = 0
  // The committer's count of resyncs when the view was last told of one
  private resyncs = 0

  constructor(ctx: Ctx, committer: Pick<Committer, 'parked' | 'watch' | 'opened' | 'blind' | 'resyncs' | 'listen'>) {
    this.ctx = ctx
    this.committer = committer
  }

  // The handlers go first, so events held for start reach them
  async start(): Promise<void> {
    this.ctx.ui.on('view.opened', event => {
      this.views.add(event.instance)
      void this.draw().catch(threw)
    })
    this.ctx.ui.on('view.closed', event => this.views.delete(event.instance))
    this.ctx.ui.on('view.event', event => {
      if (!this.views.has(event.instance)) return
      if (event.node === 'note' && event.type === 'change' && typeof event.value === 'string') void this.show(event.value).catch(threw)
      else if (event.node === 'restore' && event.type === 'click') void this.restore().catch(threw)
      else if (event.node === 'listen' && event.type === 'click') void this.committer.listen().catch(threw)
      else if (event.type === 'click' && event.node.startsWith('c')) void this.pick(event.node.slice(1)).catch(threw)
    })
    this.ctx.editor.on('opened', event => void this.refreshNotes('instance' in event ? event.instance : null).catch(threw))
    this.ctx.editor.on('closed', event => void this.refreshNotes(null, 'instance' in event ? event.instance : null).catch(threw))
    this.committer.watch(() => {
      this.resynced()
      this.loadSoon()
    })
    this.ctx.onStop(() => {
      if (this.reload !== null) clearTimeout(this.reload)
      this.reload = null
    })
    await this.refreshNotes(null).catch(threw)
  }

  // The open notes again, then the one named, or another when the one shown closed
  private async refreshNotes(instance: string | null, closed: string | null = null): Promise<void> {
    const listed = await this.ctx.try(this.ctx.editor.instances())
    this.notes = new Map(listed.ok ? listed.value.filter(note => note.instance !== closed).map(note => [note.instance, note.path]) : [])
    this.committer.opened([...this.notes.values()])
    if (instance !== null && this.notes.has(instance)) await this.show(instance)
    else if (this.note === null || !this.notes.has(this.note)) await this.show([...this.notes.keys()].at(-1) ?? null)
    else await this.draw()
  }

  // A picked commit may be another notes folder's from here on, so it is let go and no Restore puts it in a note of this
  // one
  private resynced(): void {
    const { resyncs, blind } = this.committer
    if (resyncs === this.resyncs) return
    this.resyncs = resyncs
    this.status = this.picked !== null && !blind ? RELOADED : null
    this.picked = null
    void this.draw().catch(threw)
  }

  private loadSoon(): void {
    const now = Date.now()
    if (this.reload === null) this.firstAsked = now
    else clearTimeout(this.reload)
    this.reload = setTimeout(() => {
      this.reload = null
      void this.load().catch(threw)
    }, Math.max(0, Math.min(RELOAD_MS, this.firstAsked + MAX_RELOAD_MS - now)))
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
    const { resyncs } = this
    const old = await this.ctx.try(this.ctx.history.read({ path, commit }))
    const now = await this.ctx.try(this.ctx.editor.read(instance))
    if (this.note !== instance || resyncs !== this.resyncs) return
    if (!old.ok || !now.ok) this.status = `Read refused: ${old.ok ? (now as { refused: Refused }).refused.code : old.refused.code}`
    else {
      this.picked = { commit, atCommit: old.value.text, inEditor: now.value.text }
      this.status = null
    }
    await this.draw()
  }

  // The whole text replaced by the picked commit's, at the version just read, which the drawer rebases over typing since.
  // Nothing while no change is heard or once a resync came, as the note may be another folder's
  private async restore(): Promise<void> {
    const instance = this.note
    const picked = this.picked
    const { resyncs } = this
    if (instance === null || picked === null || this.committer.blind) return
    let refused: Refused | null = null
    try {
      const now = await this.ctx.editor.read(instance)
      if (resyncs !== this.resyncs) return
      await this.ctx.editor.edit(instance, now.version, [[now.text.length, ...picked.atCommit.split('\n')]])
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      refused = err
    }
    // A note picked meanwhile is shown as it is, with no word of the first note's restore
    if (this.note !== instance) return
    if (refused === null && resyncs === this.resyncs) this.picked = { ...picked, inEditor: picked.atCommit }
    this.status = refused === null ? 'Restored in the editor, save to keep it' : `Restore refused: ${refused.code}`
    await this.draw()
  }

  // A draw the drawer refuses leaves the view as it was, so a line saying why is drawn in its place
  private async draw(): Promise<void> {
    const parked = this.note === null ? null : this.committer.parked(this.notes.get(this.note) ?? '')
    const tree = viewOf({ notes: this.notes, note: this.note, commits: this.commits, picked: this.picked, parked, status: this.status, blind: this.committer.blind })
    for (const view of this.views) {
      const drawn = await this.ctx.try(this.ctx.ui.views.draw(view, tree))
      if (!drawn.ok) await this.ctx.try(this.ctx.ui.views.draw(view, refusedView(drawn.refused.code)))
    }
  }
}
