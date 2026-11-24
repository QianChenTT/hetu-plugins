import type { PluginContext, Refused, UiEvent } from '@hetu/sdk'
import { listAll } from './listing.ts'
import { piecesOf, type ToFrame, type ToWorker, toWorker } from './protocol.ts'
import { GAP_MS, Refresher } from './refresh.ts'
import { type Folder, folderPaths, treeOf } from './tree.ts'

// The folders the human opened, kept in storage under this key
const OPEN = 'open'

type ViewMessage = Extract<UiEvent, { topic: 'view.message' }>
type Answer = Extract<ToFrame, { type: 'answer' }>

const NOTE = '.md'

// Lists again on each change the luoshu makes or sees made outside it and on events.dropped, which says changes were
// missed
export async function subscribe(ctx: Pick<PluginContext, 'events'>, refresh: () => void): Promise<void> {
  await ctx.events.on(['luoshu.changed', 'luoshu.outside'], () => refresh(), { onResync: () => refresh() })
}

// The explorer of one run: the tree of the last listing and the folders open in it, sent to each view's frame, and
// the writes its frames ask for. Each frame draws the tree, keeps the selection and asks before a delete
export class Explorer {
  private readonly ctx: PluginContext
  // Each instance of the view and whether its frame said it is ready, the only frames sent anything
  private readonly instances = new Map<string, boolean>()
  private tree: Folder = treeOf([])
  private folders = new Set<string>()
  private open = new Set<string>()
  // Why the last listing failed, shown in the frame's status line
  private listing: string | null = null
  private seq = 0
  // Notes whose delete is under way, so a delete asked again meanwhile does nothing
  private readonly deleting = new Set<string>()
  private readonly refresher: Refresher

  // gapMs is the wait between two listings, GAP_MS but in tests that make many changes one after another
  constructor(ctx: PluginContext, gapMs = GAP_MS) {
    this.ctx = ctx
    this.refresher = new Refresher(() => this.list(), gapMs)
  }

  // The handlers go first, so events held for start reach them
  async start(): Promise<void> {
    this.ctx.ui.on('view.opened', event => {
      this.instances.set(event.instance, false)
    })
    this.ctx.ui.on('view.closed', event => {
      this.instances.delete(event.instance)
    })
    this.ctx.ui.on('view.message', event => void this.heard(event))
    const saved = await this.ctx.try(this.ctx.storage.get({ key: OPEN }))
    if (saved.ok && Array.isArray(saved.value)) this.open = new Set(saved.value.filter((path): path is string => typeof path === 'string'))
    await subscribe(this.ctx, () => this.refresher.request())
    this.refresher.request()
  }

  private async list(): Promise<void> {
    const listed = await listAll(args => this.ctx.luoshu.list(args))
    if (listed.ok) return this.listed(listed.pages)
    this.listing = `Listing refused: ${listed.code}`
    this.send()
  }

  // A new listing's tree. A folder no longer in it is no longer open, so one made again under that name starts closed
  private listed(pages: string[][]): void {
    this.tree = treeOf(pages)
    this.listing = null
    this.folders = folderPaths(this.tree)
    const kept = [...this.open].filter(path => this.folders.has(path))
    if (kept.length !== this.open.size) {
      this.open = new Set(kept)
      void this.saveOpen()
    }
    this.send()
  }

  // The tree in pieces and the status line to each ready frame, or to one. Every post of one send goes out before any
  // of the next, so a frame gets a tree's pieces in order
  private send(only?: string): void {
    const ready = only === undefined ? [...this.instances].filter(([, held]) => held).map(([instance]) => instance) : [only]
    if (ready.length === 0) return
    const messages: ToFrame[] = [...piecesOf(this.tree, this.open, ++this.seq), { type: 'status', text: this.listing }]
    for (const instance of ready) for (const message of messages) this.post(instance, message)
  }

  private post(instance: string, message: ToFrame): void {
    void this.ctx.try(this.ctx.ui.views.post(instance, message))
  }

  private async heard(event: ViewMessage): Promise<void> {
    if (!this.instances.has(event.instance)) return
    const message = toWorker(event.data)
    if (message === null) return
    if (message.type === 'ready') {
      this.instances.set(event.instance, true)
      return this.send(event.instance)
    }
    if (message.type === 'fold') return this.fold(message.path, message.open)
    const answer = await this.asked(message)
    if (answer !== null) this.post(event.instance, answer)
  }

  private async fold(path: string, open: boolean): Promise<void> {
    if (!this.folders.has(path) || this.open.has(path) === open) return
    if (open) this.open.add(path)
    else this.open.delete(path)
    this.send()
    await this.saveOpen()
  }

  private async asked(message: Exclude<ToWorker, { type: 'ready' | 'fold' }>): Promise<Answer | null> {
    const { ask } = message
    const done = (path: string | null): Answer => ({ type: 'answer', ask, ok: true, path })
    const failed = (text: string): Answer => ({ type: 'answer', ask, ok: false, text })
    if (message.type === 'delete') return this.remove(message.path, done, failed)
    const typed = (message.type === 'create' ? message.path : message.to).trim()
    if (typed === '') return null
    const path = typed.endsWith(NOTE) ? typed : `${typed}${NOTE}`
    if (message.type === 'create') {
      // Empty text and no base version, which the luoshu refuses stale for a name that exists
      const written = await this.ctx.try(this.ctx.luoshu.write({ path, text: '' }))
      return written.ok ? done(path) : failed(this.refusal(written.refused, `create ${path}`))
    }
    // The name as it was filled, which for a name ending in .md.md would read as another note
    if (typed === message.from.slice(0, -NOTE.length)) return done(message.from)
    // A move never lands on a note that exists. Moving to another folder is typing its path
    const moved = await this.ctx.try(this.ctx.luoshu.move({ from: message.from, to: path }))
    return moved.ok ? done(path) : failed(this.refusal(moved.refused, `move ${message.from} to ${path}`))
  }

  // Asked once the frame's question was answered: the note's version read right before it goes to the recycle bin, so
  // a note that changed since is left as it is
  private async remove(path: string, done: (path: null) => Answer, failed: (text: string) => Answer): Promise<Answer | null> {
    if (this.deleting.has(path)) return null
    this.deleting.add(path)
    try {
      const read = await this.ctx.try(this.ctx.luoshu.read({ path }))
      if (!read.ok) return failed(this.refusal(read.refused, `delete ${path}`))
      const removed = await this.ctx.try(this.ctx.luoshu.remove({ path, baseVersion: read.value.version }))
      if (removed.ok) return done(null)
      if (removed.refused.code !== 'stale') return failed(this.refusal(removed.refused, `delete ${path}`))
      this.refresher.request()
      return failed(`${path} changed since it was read, look again`)
    } finally {
      this.deleting.delete(path)
    }
  }

  private refusal(refused: Refused, what: string): string {
    return refused.code === 'stale' ? 'That name is taken' : `Can’t ${what}: ${refused.code}`
  }

  private async saveOpen(): Promise<void> {
    await this.ctx.try(this.ctx.storage.set({ key: OPEN, value: [...this.open] }))
  }
}
