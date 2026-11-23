import { actionPathProblem, type BusEvent, type PluginContext } from '@hetu/sdk'
import {
  type Cause, type Commit, changed, dropped, due, halves, type Held, none, outside, type Pending, permanent, QUIET_MS, resumed, type Step, stop,
  wake,
} from './schedule.ts'
import { threw } from './threw.ts'

// The keys the notes that wait and the reasons history left notes out are kept under in the plugin's storage
const PENDING = 'pending'
const PARKED = 'parked'

// Each commit's message, by why it was made
export const MESSAGES: Record<Cause, string> = {
  quiet: 'Edited in hetu',
  outside: 'Changed outside hetu',
  stop: 'Edited in hetu, committed at stop',
  start: 'Edited in hetu, committed at start',
  dropped: 'Edited in hetu, committed after missed events',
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
  // Paths whose outside commit failed and wait to be tried again, which keep the outside message until the human edits
  private readonly outsideAgain = new Set<string>()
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
  private retry: (() => void) | null = null
  private cancel: (() => void) | null = null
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

  // What was kept goes first and the subscription after, so no change heard is lost to the start step's pending
  async start(): Promise<void> {
    this.ctx.onStop(() => this.stop())
    const [kept, parked] = await Promise.all([this.ctx.try(this.ctx.storage.get({ key: PENDING })), this.ctx.try(this.ctx.storage.get({ key: PARKED }))])
    if (this.stopping) return
    this.started = true
    if (parked.ok) this.takeParked(parked.value)
    if (kept.ok) this.takePending(kept.value)
    else this.save()
    await this.ctx.events.on(['luoshu.changed', 'luoshu.outside'], event => this.heard(event), {
      onResync: () => this.resync(),
    })
  }

  // The kept list once read, committed as at start, after which the list may be written
  private takePending(kept: unknown): void {
    this.readPending = true
    const step = resumed(this.pending, kept, this.clock.now(), this.held)
    for (const path of [...step.pending.keys(), ...step.commits.flatMap(commit => commit.paths)]) this.heardOf.add(path)
    this.apply(step)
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

  // Every note it knows of is committed but one a dropped commit not yet sent will read, and nothing when none is left
  private resync(): void {
    const fresh = [...this.heardOf].filter(path => !this.unsent.has(path))
    if (fresh.length > 0) this.apply(dropped(this.pending, fresh, this.clock.now(), this.held))
  }

  private heard(event: BusEvent): void {
    const { path } = event
    if (path === undefined) return
    this.heardOf.add(path)
    if (event.topic === 'luoshu.outside') this.outsideLater(path)
    else {
      this.outsideAgain.delete(path)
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

  // A quiet commit's paths whose outside commit failed go in a commit of their own that says so
  private relabeled(commit: Commit): Commit[] {
    if (commit.cause !== 'quiet') return [commit]
    const again = commit.paths.filter(path => this.outsideAgain.has(path))
    if (again.length === 0) return [commit]
    for (const path of again) this.outsideAgain.delete(path)
    const rest = commit.paths.filter(path => !again.includes(path))
    return [...(rest.length > 0 ? [{ paths: rest, cause: commit.cause }] : []), { paths: again, cause: 'outside' }]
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
  // until a commit of the path lands
  private async commit(commit: Commit): Promise<void> {
    if (commit.cause === 'dropped') for (const path of commit.paths) this.unsent.delete(path)
    const made = await this.ctx.try(this.ctx.history.commit({ paths: [...commit.paths], message: MESSAGES[commit.cause] })).catch(() => null)
    this.outstanding.delete(commit)
    if (made?.ok === true) {
      for (const path of commit.paths) {
        this.parkedFor.delete(path)
        this.failures.delete(path)
      }
    } else if (made !== null && permanent(made.refused)) {
      for (const path of commit.paths) this.failures.delete(path)
      if (commit.paths.length > 1) for (const half of halves(commit)) this.queue(half)
      else this.parkedFor.set(commit.paths[0]!, why(made.refused))
    } else {
      let tries = 0
      for (const path of commit.paths) {
        this.failures.set(path, (this.failures.get(path) ?? 0) + 1)
        tries = Math.max(tries, this.failures.get(path)!)
      }
      if (tries >= TRIES && commit.paths.length > 1) for (const half of halves(commit)) this.queue(half)
      else {
        for (const path of commit.paths) {
          if (tries >= TRIES) this.parkedFor.set(path, made === null ? 'failed' : why(made.refused))
          else this.parkedFor.delete(path)
          if (this.pending.has(path)) continue
          this.pending = changed(this.pending, path, this.clock.now())
          if (commit.cause === 'outside') this.outsideAgain.add(path)
        }
        this.arm()
      }
    }
    this.save()
    for (const watcher of this.watchers) watcher()
  }

  // Saves go one after another, each writing the set and the reasons as they are then, so one that finds them saved
  // already writes nothing
  private save(): void {
    this.saving = this.saving.then(() => this.write()).catch(threw)
  }

  private async write(): Promise<void> {
    await this.readAgain()
    if (this.readPending) await this.writePending()
    if (this.readParked) await this.writeParked()
  }

  private async readAgain(): Promise<void> {
    if (this.readPending && this.readParked) return
    const read = (key: string) => this.ctx.try(this.ctx.storage.get({ key })).catch(() => null)
    const [kept, parked] = await Promise.all([this.readPending ? null : read(PENDING), this.readParked ? null : read(PARKED)])
    if (parked?.ok === true) this.takeParked(parked.value)
    if (kept?.ok === true) this.takePending(kept.value)
    if (this.readPending && this.readParked) return
    if (this.retry !== null || this.stopping) return
    this.retry = this.clock.after(QUIET_MS, () => {
      this.retry = null
      this.save()
    })
  }

  private async writePending(): Promise<void> {
    const value = [...new Set([...this.pending.keys(), ...this.outsideSoon, ...[...this.outstanding].flatMap(commit => commit.paths)])].sort()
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

  // Every note that waits is committed but a held one. A held note and a failed commit's paths stay in storage for the
  // next start. A commit an outside change queues meanwhile is waited for too
  private async stop(): Promise<void> {
    this.stopping = true
    this.retry?.()
    this.retry = null
    if (!this.started) return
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
