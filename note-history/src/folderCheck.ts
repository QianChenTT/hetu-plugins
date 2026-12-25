import type { PluginContext } from '@hetu/sdk'
import { askFor, findMark, type Mark, markOf } from './mark.ts'
import { type Clock, QUIET_MS, sentAgain, TRIES } from './schedule.ts'
import { threw } from './threw.ts'

// The key of the commit that tells which notes folder the kept lists are of
export const MARK = 'mark'

type Ctx = Pick<PluginContext, 'history' | 'storage' | 'try'>

// What the check tells the committer. decided says whether the notes folder is the same and whether a resync came
type Host = { save(): void, decided(same: boolean, missed: boolean): void }

// Finds out at a resync and at start whether the notes folder is still the one all the committer holds is of, by a
// commit of that folder's own history kept as the mark
export class FolderCheck {
  // Set while it isn't known whether the notes folder is still the one all this is of. No commit is sent meanwhile and
  // the answer to one in flight waits
  unsure = false
  checking: Promise<void> = Promise.resolve()
  // Whether the kept mark was read. It is read before the lists are taken, as it says which folder they are of
  known = false
  // The resyncs heard and the times everything was dropped for another notes folder
  resyncs = 0
  drops = 0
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
  private wake: (() => void) | null = null
  // Whether a resync came since the last check was done
  private missed = false
  private stopping = false

  constructor(ctx: Ctx, clock: Clock, host: Host) {
    this.ctx = ctx
    this.clock = clock
    this.host = host
  }

  // The mark as storage kept it, once read
  take(kept: unknown): void {
    this.known = true
    this.mark = markOf(kept)
    this.lastMark = JSON.stringify(this.mark)
    if (this.mark !== null) this.check()
  }

  resync(): void {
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
  }

  // A commit sent, its mark looked for once it is answered
  sending(paths: readonly string[], answer: Promise<{ ok: true, value: { commit: string | null } } | { ok: false } | null>): void {
    const { resyncs } = this
    this.inFlight = answer.then(made => {
      if (made?.ok === true) this.findIn(paths, made.value.commit, resyncs)
    })
  }

  // Looks for the mark in a commit just answered, or in the log of these notes with null. What the log says after a
  // resync may be of another folder than what is held here, so it counts only when none came since
  findIn(paths: readonly string[], commit: string | null, resyncs: number): void {
    if (this.mark !== null || !this.known || this.finding) return
    this.finding = true
    const { drops } = this
    this.found = findMark(this.ctx, paths, commit).then(mark => {
      if (mark === null || drops !== this.drops || (commit === null && resyncs !== this.resyncs)) return
      this.mark = mark
      this.host.save()
    }).catch(threw).finally(() => { this.finding = false })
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

  // Stays unsure when it stops before history could say, which leaves the lists and the mark to the next start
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
    this.host.decided(same, missed)
  }

  // With no mark yet the commit in flight may still give one. A refusal that says hetu is busy or not up is asked past
  // however long it lasts, a timeout or an error TRIES times. null when it stops first
  private async sameFolder(): Promise<boolean | null> {
    if (this.mark === null) {
      await this.inFlight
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
      const cancel = this.clock.after(QUIET_MS, () => this.wake?.())
      this.wake = () => {
        this.wake = null
        cancel()
        resolve()
      }
    })
  }
}
