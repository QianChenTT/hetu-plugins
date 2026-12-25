import { actionPathProblem, type BusEvent, type PluginContext } from '@hetu/sdk'
import {
  baseline, byPolicy, type Cause, type Commit, changed, dropped, due, halves, type Held, MAX_COMMIT_PATHS, none, notesOf, outside, passing,
  type Pending, permanent, QUIET_MS, restored, resumed, sample, sentAgain, type Step, stop, wake,
} from './schedule.ts'
import { askFor, findMark, type Mark, markOf } from './mark.ts'
import { threw } from './threw.ts'

// The keys the notes that wait and the reasons history left notes out are kept under in the plugin's storage
const PENDING = 'pending'
const PARKED = 'parked'
// The notes kept as they were on disk in this folder's history, so a start commits only the others
const BASELINED = 'baselined'
// The commit that tells which notes folder the kept lists are of
const MARK = 'mark'
// A throttled page of the listing is asked for again after a second, for a minute in all
const RETRY_MS = 1000
const WAIT_MS = 60_000

// Each commit's message, by why it was made
export const MESSAGES: Record<Cause, string> = {
  quiet: 'Edited in hetu',
  outside: 'Changed outside hetu',
  stop: 'Edited in hetu, committed at stop',
  start: 'Edited in hetu, committed at start',
  dropped: 'Edited in hetu, committed after missed events',
  baseline: 'Kept as it was on disk when history first started',
}

// Changes from outside hetu heard within this long of the first share a commit, so a pull or a sync that rewrites many
// notes makes few. Real time, as it gathers events that arrive together, not a wait a test moves
export const OUTSIDE_MS = 50

// A commit refused this many times in a row for a reason that may pass is split as a permanent refusal is, so one note
// that keeps failing never holds back the rest of its batch
export const TRIES = 3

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

// The time now and a callback once ms pass, which a test moves by hand. after gives back a function that cancels it
export type Clock = { now(): number, after(ms: number, fn: () => void): () => void }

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
  // The commit that tells the notes folder everything here is of from another, null until one is found
  private mark: Mark | null = null
  private finding = false
  private found: Promise<void> = Promise.resolve()
  // The commit in flight, done once it is answered and the mark is looked for in it
  private sent: Promise<void> = Promise.resolve()
  // Set while it isn't known whether the notes folder is still the one all this is of. No commit is sent meanwhile and
  // the answer to one in flight waits
  private unsure = false
  private checking: Promise<void> = Promise.resolve()
  private wakeCheck: (() => void) | null = null
  // The changes heard while unsure, which are of the folder as it is now whatever the check says
  private readonly later = new Map<string, BusEvent>()
  // The resyncs heard, and whether one came since the last check was done
  private resyncs = 0
  private missed = false
  // The times all this was dropped for another notes folder
  private round = 0
  // Set from then until the lists storage holds of the folder before are emptied. Nothing else is written before that
  private emptying = false
  private listening = false
  private outsideTimer: ReturnType<typeof setTimeout> | null = null
  private readonly watchers: (() => void)[] = []
  private committing: Promise<void> = Promise.resolve()
  private saving: Promise<void> = Promise.resolve()
  // The list and the reasons storage holds, null until the first save
  private lastSaved: string | null = null
  private lastParked: string | null = null
  private lastMark: string | null = null
  // Whether each kept list was read. One whose read was refused is never written, so a refusal at start can't write []
  // over what the last run kept. Each save reads it again first, and so does a retry QUIET_MS later while it stays unread
  // The mark is read before the other two are taken, as it says which folder they are of
  private readMark = false
  private readPending = false
  private readParked = false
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
  private stopping = false
  // Set once start has read what was kept. A stop before then has nothing to commit and leaves storage as it is
  private started = false

  constructor(ctx: Ctx, options: CommitterOptions = {}) {
    this.ctx = ctx
    this.clock = options.clock ?? realClock
    this.held = options.held ?? (() => false)
  }

  // The notes that wait, in name order
  waiting(): string[] {
    return [...this.pending.keys()].sort()
  }

  // Why history never took the note's last change, null when it did or is yet to try
  parked(path: string): string | null {
    return this.parkedFor.get(path) ?? null
  }

  // Told after each commit history answers, so the view lists it
  watch(watcher: () => void): void {
    this.watchers.push(watcher)
  }

  // Told the notes open in the editor each time the view lists them. They go first in the baseline, as they are the ones
  // edited and an edit saved before a note's batch lands takes its text from before hetu with it
  opened(paths: readonly string[]): void {
    this.open = paths
  }

  // What was kept goes first and the subscription after, so no change heard is lost to the start step's pending. Its
  // commits wait until history shows the notes folder is the one the lists were kept in
  async start(): Promise<void> {
    this.ctx.onStop(() => this.stop())
    await this.readKept()
    if (this.stopping) return
    if (!this.readMark || !this.readPending) this.save()
    await this.ctx.events.on(['luoshu.changed', 'luoshu.outside'], event => this.heard(event), {
      onResync: () => this.resync(),
    })
    this.listening = true
    void this.startBaseline().catch(threw)
  }

  // Each kept value not read yet. The lists are taken only once the mark is. One read before everything was dropped for
  // another folder is of the folder before
  private async readKept(): Promise<void> {
    const { round } = this
    const read = (key: string, done: boolean) => (done ? null : this.ctx.try(this.ctx.storage.get({ key })).catch(() => null))
    const [mark, kept, parked] = await Promise.all([read(MARK, this.readMark), read(PENDING, this.readPending), read(PARKED, this.readParked)])
    if (round !== this.round || (this.stopping && !this.started)) return
    this.started = true
    if (mark?.ok === true) this.takeMark(mark.value)
    else if (mark?.refused.code === 'tampered') this.takeMark(null)
    if (!this.readMark) return
    if (parked?.ok === true) this.takeParked(parked.value)
    if (kept?.ok === true) this.takePending(kept.value)
  }

  private takeMark(kept: unknown): void {
    this.readMark = true
    this.mark = markOf(kept)
    this.lastMark = JSON.stringify(this.mark)
    if (this.mark !== null) this.check()
  }

  // Finds out whether the notes folder is still the one all this is of. A check under way asks again at once
  private check(): void {
    this.wakeCheck?.()
    if (this.unsure) return
    this.unsure = true
    this.checking = this.decide().catch(threw)
  }

  // In the same folder everything goes on and a resync commits what may have gone unheard. In another, or where history
  // can't show it is the same, everything is dropped and the notes on disk get their first version as at a first start.
  // So no edit is claimed that wasn't made there and no text is lost, only the word that a text was edited. Stays unsure
  // when it stops before history could say, which leaves the lists and the mark to the next start
  private async decide(): Promise<void> {
    let same: boolean | null
    let asked: number
    do {
      asked = this.resyncs
      same = await this.sameFolder()
    } while (same !== null && asked !== this.resyncs)
    if (same === null) return
    this.unsure = false
    const { missed } = this
    this.missed = false
    if (!same) this.dropAll()
    else if (missed) this.commitMissed()
    const later = [...this.later.values()]
    this.later.clear()
    for (const event of later) this.heard(event)
    if (same) this.nextBatch()
    else if (this.listening) void this.startBaseline().catch(threw)
  }

  // With no mark yet the commit in flight may still give one. A refusal that says hetu is busy or not up is asked past
  // however long it lasts, a timeout or an error TRIES times. null when it stops first
  private async sameFolder(): Promise<boolean | null> {
    if (this.mark === null) {
      await this.sent
      await this.found
    }
    const { mark } = this
    if (mark === null) return false
    for (let tries = 0; ;) {
      const answer = await askFor(this.ctx, mark)
      if (answer === 'held') return true
      if (answer === 'gone') return false
      if (answer === null || !sentAgain(answer)) tries++
      if (tries >= TRIES) return false
      if (!this.stopping) await this.untilAsked()
      if (this.stopping) return null
    }
  }

  // QUIET_MS, or less when a resync or a stop comes
  private untilAsked(): Promise<void> {
    return new Promise(resolve => {
      const cancel = this.clock.after(QUIET_MS, () => this.wakeCheck?.())
      this.wakeCheck = () => {
        this.wakeCheck = null
        cancel()
        resolve()
      }
    })
  }

  // Looks for the mark in a commit just answered, or in the log of these notes with null. What the log says after a
  // resync may be of another folder than what is held here, so it counts only when none came since
  private findIn(paths: readonly string[], commit: string | null, resyncs: number): void {
    if (this.mark !== null || !this.readMark || this.finding) return
    this.finding = true
    const { round } = this
    this.found = findMark(this.ctx, paths, commit).then(mark => {
      if (mark === null || round !== this.round || (commit === null && resyncs !== this.resyncs)) return
      this.mark = mark
      this.save()
    }).catch(threw).finally(() => { this.finding = false })
  }

  // Everything heard, kept, queued or in flight is of another notes folder. What storage holds goes with it, read or not
  private dropAll(): void {
    this.round++
    this.mark = null
    this.readMark = this.readPending = this.readParked = true
    this.emptying = true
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
    for (const watcher of this.watchers) watcher()
  }

  // Every note on disk not kept yet is committed as it is, so a text from before hetu's first save is kept. One heard of
  // is left to its own commit. Listed after the subscription, so a change made meanwhile is heard. A kept list whose read
  // was refused is read again while the refusal may pass, else left for the next start, unless its file is broken, which
  // reads as none. After everything was dropped for another folder the kept list is none too, and a run of this from
  // before then ends
  private async startBaseline(): Promise<void> {
    const { round, resyncs } = this
    let value: unknown = null
    if (round === 0) {
      let read = await this.ctx.try(this.ctx.storage.get({ key: BASELINED }))
      while (!read.ok && passing(read.refused)) {
        if (round !== this.round) return
        await this.pause(QUIET_MS)
        read = await this.ctx.try(this.ctx.storage.get({ key: BASELINED }))
      }
      if (!read.ok && read.refused.code !== 'tampered') return
      if (read.ok) value = read.value
    }
    const { notes, whole } = await this.listNotes(round)
    const onDisk = new Set(notes)
    const kept = [...restored(value, 0).keys()]
    const still = kept.filter(path => onDisk.has(path))
    const same = await this.committed(sample(still))
    if (this.stopping || round !== this.round) return
    if (same && still.length > 0) this.findIn(still, null, resyncs)
    // A kept note gone from disk starts over when it comes back, but for one a listing cut short did not reach
    if (same) for (const path of whole ? still : kept) this.baselined.add(path)
    for (const path of notes) if (!this.baselined.has(path) && !this.heardOf.has(path)) this.todo.add(path)
    this.lastBaselined = JSON.stringify(value ?? [])
    this.baselinedChanged = true
    this.save()
    this.nextBatch()
  }

  // Every page of the listing, a throttled one asked for again. A page throttled past its minute is asked for again every
  // QUIET_MS. Any other refusal that may pass starts the listing over as often, as the notes folder may have come up
  // meanwhile. A refusal that lasts ends it with what was listed
  private async listNotes(round: number): Promise<{ notes: string[], whole: boolean }> {
    let paths: string[] = []
    let after: string | undefined
    for (let waited = 0; !this.stopping;) {
      const page = await this.ctx.try(this.ctx.luoshu.list(after === undefined ? {} : { after }))
      if (round !== this.round) break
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
    if (this.stopping || this.unsure || !this.readPending || this.baselineWait !== null || this.outstanding.size > 0 || this.outsideSoon.size > 0) return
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
  // no such note
  private async forgetRemoved(paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      const read = await this.ctx.try(this.ctx.luoshu.read({ path })).catch(() => null)
      if (read?.ok === false && read.refused.code === 'not-found') this.parkedFor.delete(path)
    }
    this.save()
  }

  // The notes folder may be another one now, or changes of this one went unheard. The changes heard since an earlier
  // resync still being checked are of a folder not known either, so they are held with the rest
  private resync(): void {
    this.resyncs++
    this.missed = true
    for (const { path } of this.later.values()) {
      this.heardOf.add(path!)
      this.pending = changed(this.pending, path!, this.clock.now())
    }
    this.later.clear()
    this.check()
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
    if (this.unsure) {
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
    if (this.unsure) await this.checking
    if (this.unsure || !this.outstanding.has(commit)) return
    if (commit.cause === 'dropped') for (const path of commit.paths) this.unsent.delete(path)
    const { resyncs } = this
    const answer = this.ctx.try(this.ctx.history.commit({ paths: [...commit.paths], message: MESSAGES[commit.cause] })).catch(() => null)
    this.sent = answer.then(made => {
      if (made?.ok === true) this.findIn(commit.paths, made.value.commit, resyncs)
    })
    const made = await answer
    if (this.unsure) await this.checking
    if (this.unsure || !this.outstanding.delete(commit)) return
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
    for (const watcher of this.watchers) watcher()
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
    await this.writeMark()
    if (this.readPending) await this.writePending()
    if (this.readParked) await this.writeParked()
    if (this.lastBaselined !== null) await this.writeBaselined()
  }

  private async readAgain(): Promise<void> {
    const all = () => this.readMark && this.readPending && this.readParked
    if (all()) return
    await this.readKept()
    if (all() || this.retry !== null || this.stopping) return
    this.retry = this.clock.after(QUIET_MS, () => {
      this.retry = null
      this.save()
    })
  }

  // The lists of the folder before go first and its mark last. So at no moment does storage hold them under no mark or
  // another folder's, and a start after a crash in between finds lists its mark speaks for. False when storage refused
  private async emptyKept(): Promise<boolean> {
    const { round } = this
    for (const key of [PENDING, PARKED, BASELINED, MARK]) {
      const set = await this.ctx.try(this.ctx.storage.set({ key, value: key === MARK ? null : [] })).catch(() => null)
      if (set?.ok !== true) return false
    }
    this.lastSaved = this.lastParked = this.lastBaselined = '[]'
    this.lastMark = 'null'
    if (round === this.round) this.emptying = false
    return !this.emptying
  }

  private async writeMark(): Promise<void> {
    const { mark } = this
    const text = JSON.stringify(mark)
    if (!this.readMark || text === this.lastMark) return
    const set = await this.ctx.try(this.ctx.storage.set({ key: MARK, value: mark })).catch(() => null)
    if (set?.ok === true) this.lastMark = text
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

  private async writeBaselined(): Promise<void> {
    if (!this.baselinedChanged || this.baselinedTooLarge) return
    const value = [...this.baselined].sort()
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
    this.wakeCheck?.()
    if (!this.started) return
    await this.checking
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
