import type { PluginContext, Refused, Subscription, TryResult, UiEvent } from '@hetu/sdk'
import { runName } from '../../shared/run.ts'
import { listAll } from './listing.ts'
import { BLIND, piecesOf, RELOADED, type ToFrame, type ToWorker, toWorker } from './protocol.ts'
import { GAP_MS, Refresher } from '../../shared/refresh.ts'
import { type Folder, folderPaths, isNote, treeOf } from './tree.ts'

// The folders the human opened, kept in storage under this key
const OPEN = 'open'

// A frame not loaded yet, or gone, refuses a post with these and asks for the tree with ready once it loads. Any other
// refusal, as the port's rate or bytes give, sends that frame the tree again RESEND_MS later, at most RESENDS times,
// unless a newer tree went to it meanwhile
const NOT_LOADED = new Set(['not-found', 'unavailable'])
const RESEND_MS = 500
const RESENDS = 3
// A listing refused after a resync goes again after a second, doubling to half a minute, since the frames ask about no
// row until one comes, whatever the code: hetu answers not-granted for a folder moved during the walk too
const FIRST_RETRY_MS = 1000
const LAST_RETRY_MS = 30_000

type ViewMessage = Extract<UiEvent, { topic: 'view.message' }>
type Answer = Extract<ToFrame, { type: 'answer' }>
type Version = TryResult<string>
// What a frame asks the human about a note, with the version the note had as it asked. null reads it on the next Enter
type Question = { readonly question: number, readonly path: string, version: Promise<Version> | null }

const NOTE = '.md'

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// Lists again on each change the luoshu makes or sees made outside it. resync hears events.dropped, which says changes
// were missed or the notes folder is another one, never which. ended hears that hetu ended the subscription and refused
// it again, after which neither of the others is called
export function subscribe(ctx: Pick<PluginContext, 'events'>, refresh: () => void, resync: () => void, ended: () => void): Promise<Subscription> {
  return ctx.events.on(['luoshu.changed', 'luoshu.outside'], () => refresh(), { onResync: () => resync(), onEnded: () => ended() })
}

// The explorer of one run: the tree of the last listing and the folders open in it, sent to each view's frame, and
// the writes its frames ask for. Each frame draws the tree, keeps the selection and asks before a delete
export class Explorer {
  private readonly ctx: PluginContext
  // Each instance of the view, sent every tree, and the seq of the last tree sent to it
  private readonly instances = new Set<string>()
  private readonly sentTo = new Map<string, number>()
  // The run the frames ask under, renamed at each resync, and the one the tree was listed in, behind it until the first
  // listing begun after the resync
  private run = runName()
  private treeRun = this.run
  private listedOnce = false
  private tree: Folder = treeOf([])
  private folders = new Set<string>()
  // The notes of the last listing, the only paths a frame's delete or rename may name
  private notes = new Set<string>()
  private open = new Set<string>()
  // Why the last listing failed, shown in the frame's status line
  private listing: string | null = null
  private seq = 0
  private stopped = false
  // The last question of each frame, none left from before a resync
  private readonly questions = new Map<string, Question>()
  // Notes whose delete is under way, so a delete asked again meanwhile does nothing
  private readonly deleting = new Set<string>()
  // The one listing waiting to be asked for again
  private retry: ReturnType<typeof setTimeout> | null = null
  private retryMs = FIRST_RETRY_MS
  // Whether the subscription ended, so another notes folder would go unheard: nothing is made, moved or removed until it
  // is made again
  private blind = false
  private subscription: Subscription | null = null
  private listening = false
  private readonly refresher: Refresher

  // gapMs is the wait between two listings, GAP_MS but in tests that make many changes one after another
  constructor(ctx: PluginContext, gapMs = GAP_MS) {
    this.ctx = ctx
    this.refresher = new Refresher(() => this.list(), gapMs)
  }

  // The handlers go first, so events held for start reach them
  async start(): Promise<void> {
    this.ctx.onStop(() => {
      this.stopped = true
      this.retryNever()
    })
    this.ctx.ui.on('view.opened', event => {
      this.instances.add(event.instance)
      // A frame still open from a run before takes this run's tree and says ready, one not loaded refuses it. Before
      // the first listing the first listing's tree goes to every frame anyway
      if (this.listedOnce) this.send(event.instance)
    })
    this.ctx.ui.on('view.closed', event => {
      this.instances.delete(event.instance)
      this.sentTo.delete(event.instance)
      this.questions.delete(event.instance)
    })
    this.ctx.ui.on('view.message', event => void this.heard(event))
    const saved = await this.ctx.try(this.ctx.storage.get({ key: OPEN }))
    if (saved.ok && Array.isArray(saved.value)) this.open = new Set(saved.value.filter((path): path is string => typeof path === 'string'))
    this.subscription = await this.subscribe()
    this.refresher.request()
  }

  private subscribe(): Promise<Subscription> {
    return subscribe(this.ctx, () => this.refresher.request(), () => this.resync(), () => this.ended())
  }

  // Every path held is of the notes folder before from here on, which may be another one: no question asked before is
  // acted on, though it names a note this folder has too. The frames close theirs at once and take the new tree after
  private resync(): void {
    this.blind = false
    this.renew({ type: 'resync' })
  }

  // No resync comes from here on, so what is open closes as at one and nothing is asked until the subscription is back
  private ended(): void {
    this.blind = true
    this.renew({ type: 'status', text: this.listing, blind: true })
  }

  private renew(told: ToFrame): void {
    this.run = runName()
    this.questions.clear()
    this.deleting.clear()
    this.retryNever()
    this.retryMs = FIRST_RETRY_MS
    for (const instance of this.instances) this.post(instance, told)
    this.refresher.request()
  }

  // Subscribes again as the human asked for something Files refuses while blind. Never on its own, since hetu may ask the
  // human each time. One that stands until the gate allows it starts with a resync of its own
  private async listen(instance: string): Promise<void> {
    if (!this.blind) return this.send(instance)
    if (this.listening) return
    this.listening = true
    try {
      const { subscription } = this
      this.subscription = null
      if (subscription !== null) await this.ctx.try(subscription.off())
      const made = await this.ctx.try(this.subscribe())
      if (!made.ok) return
      this.subscription = made.value
      if (made.value.standing.length === 0) this.resync()
    } finally {
      this.listening = false
    }
  }

  // A listing a resync came during says nothing of the folder now, and the resync asked for another
  private async list(): Promise<void> {
    const { run } = this
    const listed = await listAll(args => this.ctx.luoshu.list(args))
    if (run !== this.run) return
    this.listedOnce = true
    if (listed.ok) {
      this.treeRun = run
      this.retryNever()
      return this.listed(listed.pages)
    }
    this.listing = `Listing refused: ${listed.code}`
    this.send()
    if (this.treeRun !== run) this.retryLater()
  }

  // One wait at a time, however many listings are refused meanwhile
  private retryLater(): void {
    if (this.retry !== null || this.stopped) return
    this.retry = setTimeout(() => {
      this.retry = null
      this.refresher.request()
    }, this.retryMs)
    this.retryMs = Math.min(this.retryMs * 2, LAST_RETRY_MS)
  }

  private retryNever(): void {
    if (this.retry !== null) clearTimeout(this.retry)
    this.retry = null
  }

  // A new listing's tree. A folder no longer in it is no longer open, so one made again under that name starts closed
  private listed(pages: string[][]): void {
    this.tree = treeOf(pages)
    this.listing = null
    this.folders = folderPaths(this.tree)
    this.notes = new Set(pages.flat().filter(isNote))
    const kept = [...this.open].filter(path => this.folders.has(path))
    if (kept.length !== this.open.size) {
      this.open = new Set(kept)
      void this.saveOpen()
    }
    this.send()
  }

  // The tree in pieces and the status line to each frame, or to one. Every post of one send goes out before any of the
  // next, so a frame gets a tree's pieces in order. A tree from before a resync goes to no frame anymore, so one loaded
  // since shows none of its rows
  private send(only?: string, resends = 0): void {
    const to = only === undefined ? [...this.instances] : [only]
    if (to.length === 0) return
    const seq = ++this.seq
    const pieces = this.treeRun === this.run ? piecesOf(this.tree, this.open, this.run, seq) : []
    const messages: ToFrame[] = [...pieces, { type: 'status', text: this.listing, blind: this.blind }]
    for (const instance of to) void this.deliver(instance, messages, seq, resends)
  }

  private async deliver(instance: string, messages: ToFrame[], seq: number, resends: number): Promise<void> {
    this.sentTo.set(instance, seq)
    const posted = await Promise.all(messages.map(message => this.ctx.try(this.ctx.ui.views.post(instance, message))))
    const refused = posted.find(result => !result.ok)
    if (refused === undefined || refused.ok || NOT_LOADED.has(refused.refused.code) || resends >= RESENDS) return
    await pause(RESEND_MS)
    if (this.instances.has(instance) && this.sentTo.get(instance) === seq) this.send(instance, resends + 1)
  }

  // An answer refused goes nowhere: a frame gone has no box waiting for it, and the tree after the write still shows it
  private post(instance: string, message: ToFrame): void {
    void this.ctx.try(this.ctx.ui.views.post(instance, message))
  }

  private async heard(event: ViewMessage): Promise<void> {
    if (!this.instances.has(event.instance)) return
    const message = toWorker(event.data)
    if (message === null) return
    // The first listing's tree goes to every frame, so a frame ready before it waits for it
    if (message.type === 'ready') return this.listedOnce ? this.send(event.instance) : undefined
    if (message.type === 'listen') return this.listen(event.instance)
    if (message.type === 'fold') return this.fold(message.path, message.open)
    if (message.type === 'question') return this.questioned(event.instance, message)
    const answer = await this.asked(event.instance, message)
    if (answer !== null) this.post(event.instance, answer)
  }

  private async fold(path: string, open: boolean): Promise<void> {
    if (!this.folders.has(path) || this.open.has(path) === open) return
    if (open) this.open.add(path)
    else this.open.delete(path)
    this.send()
    await this.saveOpen()
  }

  // The human is asked about a note now, so the version it has now is the one a yes is about. A question about a row from
  // before a resync is kept nowhere, so its yes does nothing
  private questioned(instance: string, { question, run, path }: Extract<ToWorker, { type: 'question' }>): void {
    this.questions.delete(instance)
    if (this.blind || run !== this.run || !this.notes.has(path)) return
    this.questions.set(instance, { question, path, version: this.versionOf(path) })
  }

  private async versionOf(path: string): Promise<Version> {
    const read = await this.ctx.try(this.ctx.luoshu.read({ path }))
    return read.ok ? { ok: true, value: read.value.version } : read
  }

  private async asked(instance: string, message: Exclude<ToWorker, { type: 'ready' | 'listen' | 'fold' | 'question' }>): Promise<Answer | null> {
    const { ask } = message
    const done = (path: string | null): Answer => ({ type: 'answer', ask, ok: true, path })
    const failed = (text: string): Answer => ({ type: 'answer', ask, ok: false, text })
    if (message.type === 'delete') return this.remove(instance, message, done, failed)
    const typed = (message.type === 'create' ? message.path : message.to).trim()
    if (typed === '') return null
    const path = typed.endsWith(NOTE) ? typed : `${typed}${NOTE}`
    if (message.type === 'rename') return this.rename(instance, message, typed, path, done, failed)
    if (this.blind || message.run !== this.run) return failed(`${this.why()}, so ${path} was not made`)
    // Empty text and no base version, which the luoshu refuses stale for a name that exists
    const written = await this.ctx.try(this.ctx.luoshu.write({ path, text: '' }))
    return written.ok ? done(path) : failed(this.taken(written.refused, `create ${path}`))
  }

  // Why something asked before a resync, or while blind, is not done
  private why(): string {
    return this.blind ? BLIND : RELOADED
  }

  // The question a frame's yes answers, undefined for one from before a resync
  private questionOf(instance: string, question: number, path: string): Question | undefined {
    const held = this.questions.get(instance)
    return held?.question === question && held.path === path ? held : undefined
  }

  // The luoshu takes no version with a move, so the note is read right before it and moved only at the version it had as
  // the box opened. Left is the time from that read's answer to the move reaching the luoshu, in which another notes
  // folder can be picked. A note that changed is moved on the next Enter, the human having been told
  private async rename(instance: string, { question, from }: Extract<ToWorker, { type: 'rename' }>, typed: string, to: string, done: (path: string) => Answer, failed: (text: string) => Answer): Promise<Answer> {
    if (!isNote(from) || !this.notes.has(from)) return failed(`Can’t move ${from} to ${to}: not-found`)
    const { run } = this
    const again = () => failed(`${this.why()}, so ${from} was not moved to ${to}`)
    const held = this.questionOf(instance, question, from)
    if (held === undefined) return again()
    // The name as it was filled, which for a name ending in .md.md would read as another note
    if (typed === from.slice(0, -NOTE.length)) return done(from)
    const asked = await (held.version ??= this.versionOf(from))
    const now = asked.ok ? await this.versionOf(from) : asked
    if (run !== this.run) return again()
    if (!now.ok) {
      held.version = null
      return failed(now.refused.reason === 'too-large' ? `${from} is too big for Files to rename` : this.refusal(now.refused, `move ${from} to ${to}`))
    }
    if (asked.ok && asked.value !== now.value) {
      held.version = Promise.resolve(now)
      return failed(`${from} changed since you opened the box. Rename again to move it as it is now`)
    }
    // A move never lands on a note that exists. Moving to another folder is typing its path
    const moved = await this.ctx.try(this.ctx.luoshu.move({ from, to }))
    return moved.ok ? done(to) : failed(this.taken(moved.refused, `move ${from} to ${to}`))
  }

  // The version read as the question was asked goes with the remove, so the luoshu leaves a note that changed since, or
  // that another notes folder holds under the same path, as it is. One of the same bytes there passes that check
  private async remove(instance: string, { question, path }: Extract<ToWorker, { type: 'delete' }>, done: (path: null) => Answer, failed: (text: string) => Answer): Promise<Answer | null> {
    if (!this.notes.has(path)) return failed(`Can’t delete ${path}: not-found`)
    if (this.deleting.has(path)) return null
    const { run } = this
    const again = () => failed(`${this.why()}, so ${path} was not deleted`)
    const held = this.questionOf(instance, question, path)
    if (held === undefined) return again()
    this.questions.delete(instance)
    this.deleting.add(path)
    try {
      const asked = await (held.version ?? this.versionOf(path))
      if (run !== this.run) return again()
      if (!asked.ok) return failed(this.refusal(asked.refused, `delete ${path}`))
      const removed = await this.ctx.try(this.ctx.luoshu.remove({ path, baseVersion: asked.value }))
      if (removed.ok) return done(null)
      if (removed.refused.code !== 'stale') return failed(this.refusal(removed.refused, `delete ${path}`))
      this.refresher.request()
      return failed(`${path} changed since it was read, look again`)
    } finally {
      this.deleting.delete(path)
    }
  }

  private refusal(refused: Refused, what: string): string {
    return `Can’t ${what}: ${refused.code}`
  }

  // A write with no version or a move refused stale found a note under the name. A read refused so says nothing of one
  private taken(refused: Refused, what: string): string {
    return refused.code === 'stale' ? 'That name is taken' : this.refusal(refused, what)
  }

  private async saveOpen(): Promise<void> {
    await this.ctx.try(this.ctx.storage.set({ key: OPEN, value: [...this.open] }))
  }
}
