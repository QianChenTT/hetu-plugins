import type { PluginContext } from '@hetu/sdk'
import { askFor, findMark, type Mark, markOf } from './mark.ts'
import { type Clock, passing, permanent, QUIET_MS, restored, sample, TRIES } from './schedule.ts'
import { threw } from './threw.ts'

// The key of the commit that tells which notes folder the kept lists are of
export const MARK = 'mark'

// What the check found: the folder all this is of by its mark, the same as far as the notes kept tell, or another
export type Folder = 'same' | 'likely' | 'another'
export type Outcome<T> = { readonly ok: true, readonly value: T } | { readonly ok: false, readonly refused: { readonly code: string, readonly reason?: string } } | null

// No answer will come, and the check ended by a stop before one did
const UNSAID = Symbol('unsaid')
const STOPPED = Symbol('stopped')

type Ctx = Pick<PluginContext, 'history' | 'luoshu' | 'storage' | 'try'>

// The committer as the check needs it. readMark reads the mark and calls take, kept gives the list of notes kept as they
// were on disk, holds whether anything waits or a reason is held and decided is told what the check found and whether a
// resync came
type Host = {
  save(): void
  readMark(): Promise<Outcome<unknown>>
  kept(): Promise<Outcome<unknown>>
  holds(): boolean
  decided(folder: Folder, missed: boolean): void
}

// Finds out at a resync and at start whether the notes folder is still the one all the committer holds is of, by a
// commit of that folder's own history kept as the mark
export class FolderCheck {
  // Set while it isn't known whether the notes folder is still the one all this is of. No commit is sent meanwhile and
  // the answer to one in flight waits
  unsure = false
  checking: Promise<void> = Promise.resolve()
  // Whether the kept mark was read. It is read before the lists are taken, as it says which folder they are of
  known = false
  // The resyncs heard, the ends of the subscription among them, and the times everything was dropped for another notes
  // folder
  resyncs = 0
  drops = 0
  // Set until the subscription is answered at start and from its end on. Another notes folder would go unheard, so it is
  // unsure as long and asks nothing
  private deaf = false
  private readonly ctx: Ctx
  private readonly clock: Clock
  private readonly host: Host
  // The commit that tells the notes folder everything here is of from another, null until one is found
  private mark: Mark | null = null
  private lastMark: string | null = null
  private finding = false
  private found: Promise<void> = Promise.resolve()
  // The commit in flight, done once it is answered and the mark is looked for in it
  private inFlight: Promise<void> = Promise.resolve()
  // The notes of the last commit that landed while no mark was known
  private landed: readonly string[] = []
  private wake: (() => void) | null = null
  // Whether a resync came since the last check was done
  missed = false
  private stopping = false

  constructor(ctx: Ctx, clock: Clock, host: Host) {
    this.ctx = ctx
    this.clock = clock
    this.host = host
  }

  // Whether storage holds a mark, as far as its answers told
  get marked(): boolean {
    return this.lastMark !== null && this.lastMark !== 'null'
  }

  // The mark as storage kept it, once read
  take(kept: unknown): void {
    this.known = true
    this.mark = markOf(kept)
    this.lastMark = JSON.stringify(this.mark)
    if (this.mark !== null) this.check()
  }

  // What waits or the reasons were taken out of storage. The mark is checked once it is read, so only with none are they
  taken(): void {
    if (this.mark === null) this.check()
  }

  // Unsure from the start until the subscription is answered
  begin(): void {
    this.deaf = true
    this.check()
  }

  // The subscription was answered at start, so nothing went unheard since
  hear(): void {
    this.deaf = false
    this.wake?.()
  }

  // Nothing is heard until the next resync. An answer under way may already be of another folder
  lose(): void {
    this.deaf = true
    this.resyncs++
    this.check()
  }

  // Whether the notes folder is known to be the one all this is of, once that is found out. False when it stops first
  async sure(): Promise<boolean> {
    for (let last: Promise<void> | null = null; this.unsure && last !== this.checking;) {
      last = this.checking
      await last
    }
    return !this.unsure
  }

  resync(): void {
    this.deaf = false
    this.resyncs++
    this.missed = true
    this.check()
  }

  // No later wait is begun and one under way ends
  stop(): void {
    this.stopping = true
    this.wake?.()
  }

  // Everything is dropped for another notes folder, so the next commit there gives the mark
  forget(): void {
    this.drops++
    this.mark = null
    this.known = true
    this.landed = []
  }

  // A commit sent, its mark looked for once it is answered
  sending(paths: readonly string[], answer: Promise<{ ok: true, value: { commit: string | null } } | { ok: false } | null>): void {
    const { resyncs } = this
    this.inFlight = answer.then(made => {
      if (made?.ok !== true) return
      if (this.mark === null && made.value.commit !== null) this.landed = paths
      void this.findIn(paths, made.value.commit, resyncs)
    })
  }

  // Looks for the mark in a commit just answered, or in the log of these notes with null. Once a resync came either may
  // be of another folder than what is held here, so it counts only when none came since resyncs was taken. Done once the
  // search is, one already under way too
  findIn(paths: readonly string[], commit: string | null, resyncs: number): Promise<void> {
    if (this.mark !== null || !this.known || this.finding) return this.found
    this.finding = true
    const { drops } = this
    this.found = findMark(this.ctx, paths, commit).then(mark => {
      if (mark === null || drops !== this.drops || resyncs !== this.resyncs) return
      this.mark = mark
      this.host.save()
    }).catch(threw).finally(() => { this.finding = false })
    return this.found
  }

  async write(): Promise<void> {
    const { mark } = this
    const text = JSON.stringify(mark)
    if (!this.known || text === this.lastMark) return
    const set = await this.ctx.try(this.ctx.storage.set({ key: MARK, value: mark })).catch(() => null)
    if (set?.ok === true) this.lastMark = text
  }

  // Takes the mark of the folder before out of storage. False when storage refused
  async clear(): Promise<boolean> {
    const set = await this.ctx.try(this.ctx.storage.set({ key: MARK, value: null })).catch(() => null)
    if (set?.ok !== true) return false
    this.lastMark = 'null'
    return true
  }

  // Finds out whether the notes folder is still the one all this is of. A check under way asks again at once
  private check(): void {
    this.wake?.()
    if (this.unsure) return
    this.unsure = true
    this.checking = this.decide().catch(threw)
  }

  // Stays unsure while nothing is heard and when it stops before history could say, which leaves the lists and the mark to the next start
  private async decide(): Promise<void> {
    let folder: Folder | null
    let asked: number
    do {
      while (this.deaf) {
        if (this.stopping) return
        await this.untilWoken()
      }
      asked = this.resyncs
      folder = await this.judge()
    } while (folder !== null && asked !== this.resyncs)
    if (folder === null) return
    this.unsure = false
    const { missed } = this
    this.missed = false
    this.host.decided(folder, missed)
  }

  // By the mark, read first when it wasn't yet, and with none by the notes kept. With none and nothing unheard only what
  // storage held can be of another folder, so without that there is nothing to check. A mark history no longer finds is
  // asked for once more, as one failed git run answers the same. null when it stops first
  private async judge(): Promise<Folder | null> {
    if (this.mark === null && !this.missed && !(this.known && this.host.holds())) return 'same'
    if (!this.known && await this.asked(() => this.host.readMark()) === STOPPED) return null
    if (this.mark === null) {
      await this.inFlight
      await this.found
    }
    const { mark } = this
    if (mark === null) return this.byNotes()
    const ask = async (): Promise<Outcome<'held' | 'gone'>> => {
      const answer = await askFor(this.ctx, mark)
      if (answer === null) return null
      return typeof answer === 'string' ? { ok: true, value: answer } : { ok: false, refused: answer }
    }
    let answer = await this.asked(ask)
    if (answer === 'gone') answer = await this.asked(ask)
    if (answer === STOPPED) return null
    return answer === 'held' ? 'same' : 'another'
  }

  // With no mark, as an older version left the lists, by a sample of the notes kept: each has a commit in the folder it
  // was kept in. Another folder lacks one for a note it holds, or for all of them. Where every one has a commit, or
  // nothing was kept, the folder is taken as the same, since dropping the lists would lose what waits in one that is.
  // So a folder that holds the same names and was kept before passes for it
  // The notes of the last commit that landed go apart. It may have landed in the folder before a resync or the one after,
  // so a commit of them says nothing and only their having none does
  private async byNotes(): Promise<Folder | null> {
    const { landed } = this
    if (landed.length > 0) {
      const lacking = await this.lacking(landed)
      if (lacking === null) return null
      if (lacking.length === landed.length) return 'another'
    }
    const stored = await this.asked(() => this.host.kept())
    if (stored === STOPPED) return null
    const kept = stored === UNSAID ? [] : [...restored(stored, 0).keys()]
    const asked = sample(kept.filter(path => !landed.includes(path)))
    const lacking = await this.lacking(asked)
    if (lacking === null) return null
    if (lacking.length > 0 && lacking.length === asked.length) return 'another'
    for (const path of lacking) {
      const there = await this.asked(async (): Promise<Outcome<boolean>> => {
        const read = await this.ctx.try(this.ctx.luoshu.read({ path })).catch(() => null)
        return read?.ok === true || read?.refused.code === 'not-found' ? { ok: true, value: read.ok } : read
      })
      if (there === STOPPED) return null
      if (there === true) return 'another'
    }
    return 'likely'
  }

  // Those of the notes history has no commit of. An empty answer is asked for once more, as one failed git run gives it
  // too, and a refusal says nothing of a note
  private async lacking(paths: readonly string[]): Promise<string[] | null> {
    const none: string[] = []
    for (const path of paths) {
      const ask = () => this.ctx.try(this.ctx.history.log({ path, limit: 1 })).catch(() => null)
      let log = await this.asked(ask)
      if (log !== STOPPED && log !== UNSAID && log.commits.length === 0) log = await this.asked(ask)
      if (log === STOPPED) return null
      if (log !== UNSAID && log.commits.length === 0) none.push(path)
    }
    return none
  }

  // The answer to a call. A refusal that says hetu is busy or not up is asked past however long it lasts, a timeout too,
  // any other or an error TRIES times. UNSAID after that or at a refusal that lasts, STOPPED when it stops first
  private async asked<T>(call: () => Promise<Outcome<T>>): Promise<T | typeof UNSAID | typeof STOPPED> {
    for (let tries = 0; ;) {
      const answer = await call()
      if (answer?.ok === true) return answer.value
      if (answer !== null && permanent(answer.refused)) return UNSAID
      if (answer === null || !passing(answer.refused)) tries++
      if (tries >= TRIES) return UNSAID
      if (!this.stopping) await this.untilWoken(QUIET_MS)
      if (this.stopping) return STOPPED
    }
  }

  // Until a resync, an answer to the subscription or a stop comes, or ms passed
  private untilWoken(ms?: number): Promise<void> {
    return new Promise(resolve => {
      const cancel = ms === undefined ? () => {} : this.clock.after(ms, () => this.wake?.())
      this.wake = () => {
        this.wake = null
        cancel()
        resolve()
      }
    })
  }
}
