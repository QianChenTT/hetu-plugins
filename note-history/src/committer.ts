import { actionPathProblem, type BusEvent, type PluginContext } from '@hetu/sdk'
import { Hearing } from '../../shared/hearing.ts'
import {
  baseline, byPolicy, type Cause, type Clock, type Commit, changed, dropped, due, halves, type Held, MAX_COMMIT_PATHS, none, notesOf, outside,
  passing, type Pending, permanent, QUIET_MS, restored, resumed, sample, sentAgain, type Step, stop, TRIES, wake,
} from './schedule.ts'
import { type Folder, FolderCheck, MARK, type Outcome } from './folderCheck.ts'
import { threw } from './threw.ts'

// The keys the notes that wait and the reasons history left notes out are kept under in the plugin's storage
const PENDING = 'pending'
const PARKED = 'parked'
// The notes kept as they were on disk in this folder's history, so a start commits only the others
const BASELINED = 'baselined'
// A throttled page of the listing is asked for again after a second, for a minute in all
const RETRY_MS = 1000
const WAIT_MS = 60_000

// Each commit's message, by why it was made. reopened is the baseline's once the notes folder changed or may have
export const MESSAGES: Record<Cause | 'reopened', string> = {
  quiet: 'Edited in hetu',
  outside: 'Changed outside hetu',
  stop: 'Edited in hetu, committed at stop',
  start: 'Edited in hetu, committed at start',
  dropped: 'Edited in hetu, committed after missed events',
  baseline: 'Kept as it was on disk when history first started',
  reopened: 'Kept as it was on disk when hetu read this folder',
}

// Changes from outside hetu heard within this long of the first share a commit, so a pull or a sync that rewrites many
// notes makes few. Real time, as it gathers events that arrive together, not a wait a test moves
export const OUTSIDE_MS = 50

// Why history refused a note, as the note history view shows it (D-659)
export function why(refused: { readonly code: string, readonly reason?: string }): string {
  if (refused.code === 'failed') return refused.reason === 'too-large' ? 'too large' : 'failed'
  return refused.code.replaceAll('-', ' ')
}

// Every reason why gives for a refusal code of the contract (core/api/envelope.ts), the only ones read back from storage.
// A test holds the list to hetu's
const REASONS: ReadonlySet<string> = new Set([
  'too large', 'invalid', 'not granted', 'not found', 'needs confirm', 'switched off', 'unavailable', 'starting', 'policy down',
  'guard refused', 'guard down', 'locked', 'throttled', 'timeout', 'stopped', 'crashed', 'failed', 'stale', 'tampered',
])

// The reasons kept, as pairs of a path and a reason. Anything else is read as none, and so is a pair whose path the
// contract's own check refuses or whose reason why never gives
export function parkedOf(kept: unknown): Map<string, string> {
  if (!Array.isArray(kept)) return new Map()
  const pairs = kept.filter((pair): pair is [string, string] => Array.isArray(pair) && pair.length === 2
    && typeof pair[0] === 'string' && typeof pair[1] === 'string' && actionPathProblem(pair[0]) === null && REASONS.has(pair[1]))
  return new Map(pairs)
}

export type { Clock } from './schedule.ts'

const realClock: Clock = {
  now: () => Date.now(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms)
    return () => clearTimeout(timer)
  },
}

// held says whether a lock holds a note now. Always false until the lock step asks lock.held
export type CommitterOptions = { clock?: Clock, held?: Held }

type Ctx = Pick<PluginContext, 'events' | 'history' | 'luoshu' | 'storage' | 'onStop' | 'try'>

// The note history worker: hears the luoshu, keeps what waits in its storage and commits through history, one commit
// after another
export class Committer {
  // Whether no change of the notes is heard, another notes folder among them. Nothing is committed and all that waits is
  // kept until a resync, whose check says which folder it is
  blind = false
  private readonly ctx: Ctx
  private readonly clock: Clock
  private readonly held: Held
  private pending: Pending = none
  // Every note heard of in this run or kept from the last, which events.dropped commits. A note history refused for good
  // is in it too, so events.dropped tries it again, as the change missed may be the one it waits for
  private readonly heardOf = new Set<string>()
  // Commits queued or in flight. Their paths are saved with what waits, so a crash before history answers loses none
  private readonly outstanding = new Set<Commit>()
  // The paths of dropped commits queued and not yet sent. History reads them once sent, so a change missed meanwhile is
  // in them and another events.dropped leaves them be
  private readonly unsent = new Set<string>()
  // Why history refused each note it holds no change of, until the next commit of it lands or fails for a reason that
  // may pass. Kept in storage beside what waits, so a restart still shows it
  private parkedFor = new Map<string, string>()
  // The failed commits in a row of each path, for a refusal that may pass or a throw, until a commit of it lands
  private readonly failures = new Map<string, number>()
  // Changes from outside hetu heard and not yet committed, gathered for OUTSIDE_MS. Saved with what waits
  private readonly outsideSoon = new Set<string>()
  // Paths whose failed commit waits to be tried again, each with the cause it keeps until the human edits
  private readonly causeAgain = new Map<string, Cause>()
  // Whether the notes folder is still the one all this is of
  private readonly folder: FolderCheck
  private readonly hearing: Hearing
  // The changes heard while that isn't known, which are of the folder as it is now whatever the check says
  private readonly later = new Map<string, BusEvent>()
  // Set from a drop of all this for another notes folder until the lists storage holds of the one before are emptied.
  // Nothing else is written before that
  private emptying = false
  // Set once a note kept as on disk may have history from before, so its commit doesn't claim to be the first. A mark in
  // storage says an earlier run kept notes here
  private reopened = false
  private listening = false
  // Set once changes went unheard, at a resync too, until the notes on disk are listed again once the folder is known. Any
  // of them may have been saved meanwhile, so the kept list is let go and each is committed again, which writes nothing
  // for one unchanged. Storage holds an empty list as long, so a stop or a crash leaves them to the next start
  private relist = false
  private outsideTimer: ReturnType<typeof setTimeout> | null = null
  private readonly watchers: (() => void)[] = []
  private committing: Promise<void> = Promise.resolve()
  private saving: Promise<void> = Promise.resolve()
  // The list and the reasons storage holds, null until the first save
  private lastSaved: string | null = null
  private lastParked: string | null = null
  // Whether each kept list was read. One whose read was refused is never written, so a refusal at start can't write []
  // over what the last run kept. Each save reads it again first, and so does a retry QUIET_MS later while it stays unread
  private readPending = false
  private readParked = false
  // The last answer to a read of the mark
  private markAnswer: Outcome<unknown> = null
  private retry: (() => void) | null = null
  private cancel: (() => void) | null = null
  // The notes a batch of the baseline kept, those of earlier runs among them once the check of the folder passed
  private readonly baselined = new Set<string>()
  // Those kept in this run and the notes heard of in it. A note heard of may be gone or renamed, with no commit of the
  // batch that read it, so it is never kept as done and the next start commits it again, which writes nothing for one
  // that has its commit
  private readonly fresh = new Set<string>()
  private readonly touched = new Set<string>()
  // The list storage holds, null until the listing at start is done, before which it is never written
  private lastBaselined: string | null = null
  // Whether the set may differ from that list, so most saves don't build it again
  private baselinedChanged = false
  // Set once storage refused the list for its size. No later save of the run writes it
  private baselinedTooLarge = false
  // The notes left to baseline and the halves of a refused batch, which go before another batch
  private readonly todo = new Set<string>()
  private parts: Commit[] = []
  // The notes open in the editor, in the order opened
  private open: readonly string[] = []
  // The notes the baseline gave up since a commit of it last landed
  private givenUp = 0
  private baselineWait: (() => void) | null = null
  // The listings begun, so only the last one counts
  private listing = 0
  private stopping = false
  // Set once start has read what was kept. A stop before then has nothing to commit and leaves storage as it is
  private started = false

  constructor(ctx: Ctx, options: CommitterOptions = {}) {
    this.ctx = ctx
    this.clock = options.clock ?? realClock
    this.held = options.held ?? (() => false)
    this.folder = new FolderCheck(ctx, this.clock, {
      save: () => this.save(), readMark: () => this.askMark(), kept: () => this.keptNotes(), holds: () => this.holds(),
      decided: (found, missed) => this.decided(found, missed),
    })
    this.hearing = new Hearing(ctx, (resync, ended) => ctx.events.on(['luoshu.changed', 'luoshu.outside'], event => this.heard(event), {
      onResync: resync, onEnded: ended,
    }), () => this.resync(), () => this.lost())
  }

  // The notes that wait, in name order
  waiting(): string[] {
    return [...this.pending.keys()].sort()
  }

  // Why history never took the note's last change, null when it did or is yet to try
  parked(path: string): string | null {
    return this.parkedFor.get(path) ?? null
  }

  // Counts each time the notes folder may have become another one, so a text read at another count is not trusted
  get resyncs(): number {
    return this.folder.resyncs
  }

  // Subscribes again while blind. Only for a press, since hetu may ask the human each time
  async listen(): Promise<void> {
    if (this.blind) await this.hearing.again()
  }

  // Told after each commit history answers, so the view lists it, and when changes are no longer heard or heard again
  watch(watcher: () => void): void {
    this.watchers.push(watcher)
  }

  // Told the notes open in the editor each time the view lists them. They go first in the baseline, as they are the ones
  // edited and an edit saved before a note's batch lands takes its text from before hetu with it
  opened(paths: readonly string[]): void {
    this.open = paths
  }

  // What was kept goes first and the subscription after, so no change heard is lost to the start step's pending. Its
  // commits wait until the subscription is answered and history shows the notes folder is the one the lists were kept in.
  // One refused or standing leaves it blind
  async start(): Promise<void> {
    this.ctx.onStop(() => this.stop())
    this.folder.begin()
    await this.readKept()
    if (this.stopping) return
    if (!this.folder.known || !this.readPending) this.save()
    const heard = await this.hearing.start()
    this.listening = true
    if (!heard) {
      if (!this.blind) this.lost()
      return
    }
    this.folder.hear()
    void this.startBaseline().catch(threw)
  }

  // Each kept value not read yet. The lists are taken only once the mark is. One read before everything was dropped for
  // another folder is of the folder before
  private async readKept(): Promise<void> {
    const { drops } = this.folder
    const read = (key: string, done: boolean) => (done ? null : this.ctx.try(this.ctx.storage.get({ key })).catch(() => null))
    const [mark, kept, parked] = await Promise.all([read(MARK, this.folder.known), read(PENDING, this.readPending), read(PARKED, this.readParked)])
    if (drops !== this.folder.drops || (this.stopping && !this.started)) return
    this.started = true
    if (!this.folder.known) this.markAnswer = mark
    if (mark?.ok === true) {
      this.folder.take(mark.value)
      this.reopened ||= this.folder.marked
    } else if (mark?.refused.code === 'tampered') this.folder.take(null)
    if (!this.folder.known) return
    if (parked?.ok === true) this.takeParked(parked.value)
    if (kept?.ok === true) this.takePending(kept.value)
    if (parked?.ok === true || kept?.ok === true) this.folder.taken()
  }

  private holds(): boolean {
    return this.pending.size > 0 || this.outstanding.size > 0 || this.parkedFor.size > 0
  }

  // Reads the mark through a save, as saves go one after another and each reads what was not read yet
  private async askMark(): Promise<Outcome<unknown>> {
    this.save()
    await this.saving
    return this.folder.known ? { ok: true, value: null } : this.markAnswer
  }

  // The notes kept, from storage until this run took them over
  private async keptNotes(): Promise<Outcome<unknown>> {
    if (this.lastBaselined !== null || this.folder.drops > 0) return { ok: true, value: [...this.baselined] }
    const read = await this.ctx.try(this.ctx.storage.get({ key: BASELINED })).catch(() => null)
    return read?.ok === false && read.refused.code === 'tampered' ? { ok: true, value: null } : read
  }

  // In the same folder everything goes on and a resync commits what may have gone unheard. The notes on disk are listed
  // again too, so those made or saved meanwhile get a version. A start lists them itself. In another folder, or where
  // history will never find the mark, everything is dropped and the notes on disk are committed as at a first
  // start. No edit is claimed that wasn't made there and each text on disk is kept. Lost are the word that a text was
  // edited and a removal that waited, as the listing names only notes that are there
  private decided(found: Folder, missed: boolean): void {
    if (found === 'another') this.dropAll()
    else if (missed) this.commitMissed()
    const later = [...this.later.values()]
    this.later.clear()
    for (const event of later) this.heard(event)
    if (found === 'another') this.relist = false
    if (found !== 'another' && !this.relist) this.nextBatch()
    else if (this.listening) void this.startBaseline().catch(threw)
  }

  // Everything heard, kept, queued or in flight is of another notes folder. What storage holds goes with it, read or not
  private dropAll(): void {
    this.folder.forget()
    this.readPending = this.readParked = true
    this.emptying = true
    this.reopened = true
    this.pending = none
    this.parts = []
    this.givenUp = 0
    this.baselinedTooLarge = false
    this.baselinedChanged = true
    const held = [
      this.heardOf, this.outstanding, this.unsent, this.parkedFor, this.failures, this.outsideSoon, this.causeAgain, this.baselined,
      this.fresh, this.touched, this.todo,
    ]
    for (const each of held) each.clear()
    if (this.outsideTimer !== null) clearTimeout(this.outsideTimer)
    this.outsideTimer = null
    this.baselineWait?.()
    this.baselineWait = null
    this.arm()
    this.save()
    this.tell()
  }

  private tell(): void {
    for (const watcher of this.watchers) watcher()
  }

  // Every note on disk not kept yet is committed as it is, so a text from before hetu's first save is kept. One heard of
  // is left to its own commit. Listed after the subscription, so a change made meanwhile is heard. A kept list whose read
  // was refused is read again while the refusal may pass, else left for the next start, unless its file is broken, which
  // reads as none. Once this run took the list over it is taken from here. A run of this ends when a later one starts and
  // concludes nothing while the notes folder may be another
  private async startBaseline(): Promise<void> {
    const run = ++this.listing
    this.baselineWait?.()
    this.baselineWait = null
    const { resyncs } = this.folder
    let taken = this.lastBaselined !== null || this.folder.drops > 0
    let value: unknown = [...this.baselined]
    if (!taken) {
      let read = await this.ctx.try(this.ctx.storage.get({ key: BASELINED }))
      while (!read.ok && passing(read.refused)) {
        if (run !== this.listing) return
        await this.pause(QUIET_MS)
        read = await this.ctx.try(this.ctx.storage.get({ key: BASELINED }))
      }
      if (run !== this.listing) return
      if (!read.ok && read.refused.code !== 'tampered') return
      value = read.ok ? read.value : null
    }
    if (this.relist) {
      // The notes kept tell this folder from another until its mark is known, so that is looked for before they go
      await this.folder.findIn([...restored(value, 0).keys()], null, resyncs)
      await this.folder.sure()
      if (this.stopping || run !== this.listing) return
      this.letGo(value)
      value = []
      taken = true
    }
    const { notes, whole } = await this.listNotes(run)
    const onDisk = new Set(notes)
    const kept = [...restored(value, 0).keys()]
    const still = kept.filter(path => onDisk.has(path))
    const same = await this.committed(sample(still))
    await this.folder.sure()
    if (this.stopping || run !== this.listing) return
    if (same && still.length > 0) void this.folder.findIn(still, null, resyncs)
    // A kept note gone from disk starts over when it comes back, but for one a listing cut short did not reach
    if (same) for (const path of whole ? still : kept) this.baselined.add(path)
    // Nor is one still to do that is gone, or whose batch landed since the list was let go, kept as done. It stays to do,
    // as its removal or a change of a file that is no note may wait for this baseline alone
    const gone = whole ? [...this.todo, ...this.fresh].filter(path => !onDisk.has(path)) : []
    this.touch(gone)
    for (const path of notes) if (!this.baselined.has(path) && !this.heardOf.has(path)) this.todo.add(path)
    if (!taken || this.lastBaselined === null) this.lastBaselined = JSON.stringify(value ?? [])
    this.baselinedChanged = true
    this.save()
    this.nextBatch()
  }

  // The kept list goes, out of storage before the notes are listed, so a crash meanwhile leaves none unread. A batch of the
  // baseline on its way may have read a note before it was saved, so its answer counts for nothing. Of the notes touched
  // only those heard of stay so, as the others are read again and may be kept as done
  private letGo(kept: unknown): void {
    this.relist = false
    this.lastBaselined ??= JSON.stringify(kept ?? [])
    this.baselined.clear()
    this.fresh.clear()
    for (const path of this.touched) if (!this.heardOf.has(path)) this.touched.delete(path)
    this.baselinedTooLarge = false
    this.baselinedChanged = true
    for (const commit of [...this.outstanding]) if (commit.cause === 'baseline') this.outstanding.delete(commit)
    this.save()
  }

  // Every page of the listing, a throttled one asked for again. A page throttled past its minute is asked for again every
  // QUIET_MS. Any other refusal that may pass starts the listing over as often, as the notes folder may have come up
  // meanwhile. A refusal that lasts ends it with what was listed
  private async listNotes(run: number): Promise<{ notes: string[], whole: boolean }> {
    let paths: string[] = []
    let after: string | undefined
    for (let waited = 0; !this.stopping;) {
      const page = await this.ctx.try(this.ctx.luoshu.list(after === undefined ? {} : { after }))
      if (run !== this.listing) break
      if (page.ok) {
        paths.push(...page.value.paths)
        if (page.value.next === null) return { notes: notesOf(paths), whole: true }
        after = page.value.next
      } else if (!passing(page.refused)) break
      else if (page.refused.code === 'throttled' && waited < WAIT_MS) {
        await this.pause(RETRY_MS)
        waited += RETRY_MS
      } else {
        await this.pause(QUIET_MS)
        if (page.refused.code === 'throttled') continue
        paths = []
        after = undefined
      }
    }
    return { notes: notesOf(paths), whole: false }
  }

  // Never ends once stopping, so nothing after it runs
  private pause(ms: number): Promise<void> {
    return new Promise(resolve => {
      if (!this.stopping) this.baselineWait = this.clock.after(ms, () => {
        this.baselineWait = null
        resolve()
      })
    })
  }

  // Whether each note has a commit. One without was baselined in another notes folder. A refusal says nothing of it
  private async committed(paths: readonly string[]): Promise<boolean> {
    for (const path of paths) {
      const log = await this.ctx.try(this.ctx.history.log({ path, limit: 1 }))
      if (log.ok && log.value.commits.length === 0) return false
    }
    return true
  }

  // The next batch of the baseline once nothing else is being committed, so a change's own commit always goes first.
  // The open notes lead it. While halves of a refused batch wait, those not among the halves go alone, so no note of the
  // refused batch goes in with others again
  private nextBatch(): void {
    if (this.stopping || this.folder.unsure || !this.readPending || this.baselineWait !== null || this.outstanding.size > 0 || this.outsideSoon.size > 0) return
    const cut = new Set(this.parts.flatMap(part => part.paths))
    const open = this.open.filter(path => !cut.has(path))
    let all = this.parts.length === 0
    let from: readonly string[] = all ? [...open, ...this.todo] : open
    for (;;) {
      const { paths, held } = baseline(new Set(from), path => this.pending.has(path) || !this.todo.has(path), this.held)
      for (const path of held) this.todo.delete(path)
      if (paths.length > 0) this.queue({ paths, cause: 'baseline' })
      if (paths.length > 0 || all) return
      const part = this.parts.shift()
      all = part === undefined
      from = part?.paths ?? [...this.todo]
    }
  }

  // A note the baseline leaves to the next start, its reason shown. As many as a batch holds in a row with none landed
  // end it, so a history that refuses everything is not asked about every note
  private giveUp(path: string, reason: string): void {
    this.parkedFor.set(path, reason)
    this.failures.delete(path)
    this.todo.delete(path)
    this.givenUp++
    if (this.givenUp >= MAX_COMMIT_PATHS) this.endBaseline()
  }

  private endBaseline(): void {
    this.todo.clear()
    this.parts = []
  }

  // The notes heard of, taken off the list when this run put them on it
  private touch(paths: Iterable<string>): void {
    for (const path of paths) {
      this.touched.add(path)
      if (!this.fresh.delete(path)) continue
      this.baselined.delete(path)
      this.baselinedChanged = true
    }
  }

  // The kept list once read, committed as at start, after which the list may be written
  private takePending(kept: unknown): void {
    this.readPending = true
    const step = resumed(this.pending, kept, this.clock.now(), this.held)
    for (const path of [...step.pending.keys(), ...step.commits.flatMap(commit => commit.paths)]) this.heardOf.add(path)
    this.apply(step)
    this.nextBatch()
  }

  // The kept reasons once read, a reason this run already holds kept over the stored one
  private takeParked(kept: unknown): void {
    this.readParked = true
    const read = parkedOf(kept)
    for (const [path, reason] of read) if (!this.parkedFor.has(path)) this.parkedFor.set(path, reason)
    this.lastParked = kept === null || kept === undefined ? '[]' : JSON.stringify(kept)
    if (read.size > 0) void this.forgetRemoved([...read.keys()]).catch(threw)
  }

  // A note removed while the plugin was off is never heard of, so the reason kept for it is dropped once a read finds
  // no such note in the folder the reason is of
  private async forgetRemoved(paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      if (!await this.folder.sure()) return
      const { resyncs } = this.folder
      const read = await this.ctx.try(this.ctx.luoshu.read({ path })).catch(() => null)
      if (resyncs === this.folder.resyncs && read?.ok === false && read.refused.code === 'not-found') this.parkedFor.delete(path)
    }
    this.save()
  }

  private resync(): void {
    this.blind = false
    this.relist = this.reopened = true
    this.settleLater()
    this.folder.resync()
    this.save()
    this.tell()
  }

  // hetu ended the subscription for good, refused it at start or keeps it standing. What was heard before is of the
  // folder known then
  private lost(): void {
    this.blind = this.relist = this.reopened = true
    this.settleLater()
    this.folder.lose()
    this.save()
    this.tell()
  }

  // The notes folder may be another one now, or changes of this one went unheard. A change heard before the first resync
  // is of the folder the check began in. One heard since an earlier resync still being checked is of a folder that may
  // be neither the one before nor the one now, so it never counts as an edit. Its note goes back to the baseline, which
  // keeps the text as it is on disk
  private settleLater(): void {
    for (const { path } of this.later.values()) {
      if (this.folder.missed) {
        this.todo.add(path!)
        this.fresh.delete(path!)
        this.baselined.delete(path!)
        this.baselinedChanged = this.reopened = true
      } else {
        this.heardOf.add(path!)
        this.pending = changed(this.pending, path!, this.clock.now())
      }
    }
    if (this.later.size > 0) this.save()
    this.later.clear()
  }

  // Every note it knows of is committed but one a dropped commit not yet sent will read, and nothing when none is left
  private commitMissed(): void {
    // A removal may have gone unheard
    this.touch([...this.fresh, ...[...this.outstanding].flatMap(commit => (commit.cause === 'baseline' ? commit.paths : []))])
    const fresh = [...this.heardOf].filter(path => !this.unsent.has(path))
    if (fresh.length > 0) this.apply(dropped(this.pending, fresh, this.clock.now(), this.held))
  }

  private heard(event: BusEvent): void {
    const { path } = event
    if (path === undefined) return
    if (this.folder.unsure) {
      this.later.set(`${event.topic} ${path}`, event)
      this.save()
      return
    }
    this.heardOf.add(path)
    this.touch([path])
    if (event.topic === 'luoshu.outside') this.outsideLater(path)
    else {
      this.causeAgain.delete(path)
      this.apply({ pending: changed(this.pending, path, this.clock.now()), commits: [] })
    }
  }

  // Once stopping, an outside change is committed at once, as stop waits for what is queued
  private outsideLater(path: string): void {
    this.outsideSoon.add(path)
    if (this.stopping) this.outsideNow()
    else if (this.outsideTimer === null) this.outsideTimer = setTimeout(() => this.outsideNow(), OUTSIDE_MS)
    this.save()
  }

  private outsideNow(): void {
    if (this.outsideTimer !== null) clearTimeout(this.outsideTimer)
    this.outsideTimer = null
    if (this.outsideSoon.size === 0) return
    const paths = [...this.outsideSoon]
    this.outsideSoon.clear()
    this.apply(outside(this.pending, paths))
  }

  // A step made from the set as it is now replaces it before any await, so no change heard meanwhile is lost
  private apply(step: Step): void {
    this.pending = step.pending
    for (const commit of step.commits) for (const part of this.relabeled(commit)) this.queue(part)
    this.arm()
    this.save()
  }

  // A quiet commit's paths whose commit of another cause failed go in commits of their own that keep that cause
  private relabeled(commit: Commit): Commit[] {
    if (commit.cause !== 'quiet') return [commit]
    const parts = new Map<Cause, string[]>()
    for (const path of commit.paths) {
      const cause = this.causeAgain.get(path) ?? commit.cause
      this.causeAgain.delete(path)
      const paths = parts.get(cause)
      if (paths === undefined) parts.set(cause, [path])
      else paths.push(path)
    }
    return [...parts].map(([cause, paths]) => ({ paths, cause }))
  }

  private queue(commit: Commit): void {
    this.outstanding.add(commit)
    if (commit.cause === 'dropped') for (const path of commit.paths) this.unsent.add(path)
    this.committing = this.committing.then(() => this.commit(commit)).catch(threw)
  }

  // One timer, for the note due first. None once stopping, when what is left waits for the next start
  private arm(): void {
    this.cancel?.()
    this.cancel = null
    const at = wake(this.pending)
    if (at === null || this.stopping) return
    this.cancel = this.clock.after(Math.max(0, at - this.clock.now()), () => {
      this.cancel = null
      this.apply(due(this.pending, this.clock.now(), this.held))
    })
  }

  // A failed commit's paths wait again, QUIET_MS from now, but one a change heard since already put back, and lose any
  // reason they had. A refusal that lasts, or one that may pass refused TRIES times in a row, is cut in halves down to
  // the one path behind it. A permanent refusal leaves that path out of the list storage holds until its next change.
  // One that may pass keeps it waiting and tried again, its reason shown meanwhile. Either reason is kept for the view
  // until a commit of the path lands. The baseline's batch is cut the same but its notes never wait as changed ones
  // do: one refused for a reason that may pass, a timeout aside, is sent again as it is, one refused by policy ends the
  // baseline and a note it gives up is left to the next start. One queued or in flight when everything was dropped for
  // another folder is dropped too, whatever its answer
  private async commit(commit: Commit): Promise<void> {
    if (!await this.folder.sure() || !this.outstanding.has(commit)) return
    if (commit.cause === 'dropped') for (const path of commit.paths) this.unsent.delete(path)
    const message = MESSAGES[commit.cause === 'baseline' && this.reopened ? 'reopened' : commit.cause]
    const answer = this.ctx.try(this.ctx.history.commit({ paths: [...commit.paths], message })).catch(() => null)
    this.folder.sending(commit.paths, answer)
    const made = await answer
    if (!await this.folder.sure() || !this.outstanding.delete(commit)) return
    if (made?.ok === true) {
      for (const path of commit.paths) {
        this.parkedFor.delete(path)
        this.failures.delete(path)
        this.todo.delete(path)
      }
      if (commit.cause === 'baseline') this.landed(commit)
    } else if (commit.cause === 'baseline' && made !== null && byPolicy(made.refused)) this.endBaseline()
    else if (commit.cause === 'baseline' && made !== null && sentAgain(made.refused)) this.batchLater(commit)
    else if (made !== null && permanent(made.refused)) {
      for (const path of commit.paths) this.failures.delete(path)
      if (commit.paths.length > 1) this.split(commit)
      else if (commit.cause === 'baseline') this.giveUp(commit.paths[0]!, why(made.refused))
      else this.parkedFor.set(commit.paths[0]!, why(made.refused))
    } else {
      let tries = 0
      for (const path of commit.paths) {
        this.failures.set(path, (this.failures.get(path) ?? 0) + 1)
        tries = Math.max(tries, this.failures.get(path)!)
      }
      if (tries >= TRIES && commit.paths.length > 1) this.split(commit)
      else if (commit.cause === 'baseline') {
        if (tries >= TRIES) this.giveUp(commit.paths[0]!, made === null ? 'failed' : why(made.refused))
        else this.batchLater(commit)
      } else {
        for (const path of commit.paths) {
          if (tries >= TRIES) this.parkedFor.set(path, made === null ? 'failed' : why(made.refused))
          else this.parkedFor.delete(path)
          if (this.pending.has(path)) continue
          this.pending = changed(this.pending, path, this.clock.now())
          if (commit.cause !== 'quiet') this.causeAgain.set(path, commit.cause)
        }
        this.arm()
      }
    }
    this.save()
    // Once what landed is kept, so a crash repeats no batch but the one under way
    void this.saving.then(() => this.nextBatch()).catch(threw)
    this.tell()
  }

  // The halves of a batch of the baseline wait their turn as its batches do
  private split(commit: Commit): void {
    if (commit.cause === 'baseline') this.parts.unshift(...halves(commit))
    else for (const half of halves(commit)) this.queue(half)
  }

  private landed(commit: Commit): void {
    this.givenUp = 0
    for (const path of commit.paths) {
      if (this.touched.has(path)) continue
      this.baselined.add(path)
      this.fresh.add(path)
      this.baselinedChanged = true
    }
  }

  private batchLater(commit: Commit): void {
    this.parts.unshift(commit)
    void this.pause(QUIET_MS).then(() => this.nextBatch()).catch(threw)
  }

  // Saves go one after another, each writing the set and the reasons as they are then, so one that finds them saved
  // already writes nothing
  private save(): void {
    this.saving = this.saving.then(() => this.write()).catch(threw)
  }

  private async write(): Promise<void> {
    await this.readAgain()
    if (this.emptying && !await this.emptyKept()) return
    await this.folder.write()
    if (this.readPending) await this.writePending()
    if (this.readParked) await this.writeParked()
    await this.writeBaselined()
  }

  private async readAgain(): Promise<void> {
    const all = () => this.folder.known && this.readPending && this.readParked
    if (all()) return
    await this.readKept()
    if (all() || this.retry !== null || this.stopping) return
    this.retry = this.clock.after(QUIET_MS, () => {
      this.retry = null
      this.save()
    })
  }

  // The lists of the folder before go first and its mark last. So at no moment does storage hold them under no mark or
  // another folder's, and a start after a crash in between finds lists its mark speaks for. The notes kept go first, as a
  // note still on that list with its edit no longer waiting gets no version at a start in the folder before. With no mark
  // they are all that tells another folder, so they go last there. False when storage refused
  private async emptyKept(): Promise<boolean> {
    const { drops } = this.folder
    for (const key of this.folder.marked ? [BASELINED, PENDING, PARKED] : [PENDING, PARKED, BASELINED]) {
      const set = await this.ctx.try(this.ctx.storage.set({ key, value: [] })).catch(() => null)
      if (set?.ok !== true) return false
    }
    if (!await this.folder.clear()) return false
    this.lastSaved = this.lastParked = this.lastBaselined = '[]'
    if (drops === this.folder.drops) this.emptying = false
    return !this.emptying
  }

  private async writePending(): Promise<void> {
    // What the baseline has under way is kept by its own list, as a start would commit it here as an edit
    const sent = [...this.outstanding].filter(commit => commit.cause !== 'baseline').flatMap(commit => commit.paths)
    const value = [...new Set([...this.pending.keys(), ...this.outsideSoon, ...sent, ...[...this.later.values()].map(event => event.path!)])].sort()
    const text = JSON.stringify(value)
    if (text !== this.lastSaved) {
      const set = await this.ctx.try(this.ctx.storage.set({ key: PENDING, value })).catch(() => null)
      if (set?.ok === true) this.lastSaved = text
    }
  }

  private async writeParked(): Promise<void> {
    const parked = [...this.parkedFor].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const parkedText = JSON.stringify(parked)
    if (parkedText === this.lastParked) return
    const set = await this.ctx.try(this.ctx.storage.set({ key: PARKED, value: parked })).catch(() => null)
    if (set?.ok === true) this.lastParked = parkedText
  }

  // Empty while a new listing is owed, read or not. With no mark the list is all that tells this folder from another, so
  // it stays until there is one
  private async writeBaselined(): Promise<void> {
    const owed = this.relist && this.folder.marked
    if (!owed && (this.lastBaselined === null || !this.baselinedChanged || this.baselinedTooLarge)) return
    const value = owed ? [] : [...this.baselined].sort()
    const text = JSON.stringify(value)
    this.baselinedChanged = false
    if (text === this.lastBaselined) return
    const set = await this.ctx.try(this.ctx.storage.set({ key: BASELINED, value })).catch(() => null)
    if (set?.ok === true) {
      this.lastBaselined = text
      return
    }
    this.baselinedChanged = true
    if (set === null || (set.refused.reason !== 'too-large' && set.refused.reason !== 'quota')) return
    this.baselinedTooLarge = true
    console.error('note-history: the list of notes kept as they were on disk is too large to store, so the next start commits again those it leaves out')
  }

  // Every note that waits is committed but a held one. A held note and a failed commit's paths stay in storage for the
  // next start. A commit an outside change queues meanwhile is waited for too. When it can't be known whether the notes
  // folder is still the one these are of, none is committed and all stay in storage under the mark
  private async stop(): Promise<void> {
    this.stopping = true
    this.retry?.()
    this.retry = null
    this.baselineWait?.()
    this.folder.stop()
    if (!this.started) return
    await this.folder.checking
    this.outsideNow()
    this.apply(stop(this.pending, this.clock.now(), this.held))
    let last: Promise<void>
    do {
      last = this.committing
      await last
      await this.saving
    } while (last !== this.committing)
  }
}
