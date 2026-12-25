// What the note history view commits and when, as pure functions over what waits. No hetu call here: the worker calls history
// with the commits they give and keeps what waits in its storage
// A step takes each committed path out of pending before history.commit answers. So the caller puts a failed commit's
// paths back and never writes back a step's pending once a change came in after it

import { actionPathProblem } from '@hetu/sdk'

// A note is committed this long after its last change, so a burst of saves makes one commit
export const QUIET_MS = 30_000
// The time now and a callback once ms pass, which a test moves by hand. after gives back a function that cancels it
export type Clock = { now(): number, after(ms: number, fn: () => void): () => void }
// A commit refused this many times in a row for a reason that may pass is split as a permanent refusal is, so one note
// that keeps failing never holds back the rest of its batch
export const TRIES = 3
// Paths one history.commit takes (core/api/exec.ts). A test holds it to hetu's
export const MAX_COMMIT_PATHS = 64

// Why a commit is made, which the worker turns into its message
export type Cause = 'quiet' | 'outside' | 'stop' | 'start' | 'dropped' | 'baseline'
export type Commit = { readonly paths: readonly string[], readonly cause: Cause }
// Each note that waits and the time its commit is due
export type Pending = ReadonlyMap<string, number>
// Whether a note is held by a lock now. A held note is left to its lock and waits
export type Held = (path: string) => boolean
export type Step = { readonly pending: Pending, readonly commits: readonly Commit[] }

export const none: Pending = new Map()

// Refusals a commit meets again however often it is tried: a path history takes from no one, a grant gone or switched
// off, a guard's no or a question for the human. failed is permanent only for a note or a call over its cap. Any other
// refusal or error may pass later
const PERMANENT: ReadonlySet<string> = new Set(['invalid', 'not-granted', 'switched-off', 'guard-refused', 'needs-confirm'])

export function permanent(refused: { readonly code: string, readonly reason?: string }): boolean {
  return PERMANENT.has(refused.code) || (refused.code === 'failed' && refused.reason === 'too-large')
}

// Refusals that say hetu is not up yet or is busy and nothing of a note or a listing, so the same call may pass later
const PASSING: ReadonlySet<string> = new Set(['starting', 'policy-down', 'guard-down', 'unavailable', 'timeout', 'throttled', 'crashed'])

export function passing(refused: { readonly code: string }): boolean {
  return PASSING.has(refused.code)
}

// Whether a batch of the baseline is sent again as it is however often. One that times out may hold the note behind it,
// so its tries are counted
export function sentAgain(refused: { readonly code: string }): boolean {
  return passing(refused) && refused.code !== 'timeout'
}

// Refusals by the gate, a guard or a question for the human, taken as the answer for every note of the baseline. Not
// not-granted, which history also answers for one path alone
const POLICY: ReadonlySet<string> = new Set(['switched-off', 'guard-refused', 'needs-confirm'])

export function byPolicy(refused: { readonly code: string }): boolean {
  return POLICY.has(refused.code)
}

// A commit of two paths or more cut in two, so a refusal that lasts is narrowed to the path behind it
export function halves(commit: Commit): Commit[] {
  const middle = Math.ceil(commit.paths.length / 2)
  return [commit.paths.slice(0, middle), commit.paths.slice(middle)].map(paths => ({ paths, cause: commit.cause }))
}

// The paths in name order, cut into commits of at most MAX_COMMIT_PATHS
function batches(paths: Iterable<string>, cause: Cause): Commit[] {
  const sorted = [...new Set(paths)].sort()
  const commits: Commit[] = []
  for (let at = 0; at < sorted.length; at += MAX_COMMIT_PATHS) commits.push({ paths: sorted.slice(at, at + MAX_COMMIT_PATHS), cause })
  return commits
}

// A change heard at now puts the note's commit off to QUIET_MS later
export function changed(pending: Pending, path: string, now: number): Pending {
  return new Map(pending).set(path, now + QUIET_MS)
}

// The notes due by now in one commit or more. A held note due is looked at again QUIET_MS later
export function due(pending: Pending, now: number, held: Held): Step {
  const next = new Map(pending)
  const ready: string[] = []
  for (const [path, at] of pending) {
    if (at > now) continue
    if (held(path)) next.set(path, now + QUIET_MS)
    else {
      ready.push(path)
      next.delete(path)
    }
  }
  return { pending: next, commits: batches(ready, 'quiet') }
}

// When the next note is due, null with none waiting
export function wake(pending: Pending): number | null {
  let first: number | null = null
  for (const at of pending.values()) if (first === null || at < first) first = at
  return first
}

// A change from outside hetu is committed at once, held or not, as the note is now, so it no longer waits
export function outside(pending: Pending, paths: readonly string[]): Step {
  const next = new Map(pending)
  for (const path of paths) next.delete(path)
  return { pending: next, commits: batches(paths, 'outside') }
}

// Every note that waits and each of more, whatever its time. A held note waits, one new to the set QUIET_MS from now
function flush(pending: Pending, more: Iterable<string>, now: number, held: Held, cause: Cause): Step {
  const next = new Map(pending)
  for (const path of more) if (!next.has(path)) next.set(path, now + QUIET_MS)
  const ready: string[] = []
  for (const path of [...next.keys()]) {
    if (held(path)) continue
    ready.push(path)
    next.delete(path)
  }
  return { pending: next, commits: batches(ready, cause) }
}

// At stop every note that waits is committed but a held one, which is kept to the next start
export function stop(pending: Pending, now: number, held: Held): Step {
  return flush(pending, [], now, held, 'stop')
}

// At start what was kept is committed, since its changes may be minutes old
export function start(kept: unknown, now: number, held: Held): Step {
  return resumed(none, kept, now, held)
}

// What was kept, read once a read of it passes, committed as at start. A path that already waits keeps its own time
export function resumed(pending: Pending, kept: unknown, now: number, held: Held): Step {
  const step = flush(none, [...restored(kept, now).keys()].filter(path => !pending.has(path)), now, held, 'start')
  return { pending: new Map([...pending, ...step.pending]), commits: step.commits }
}

// Events were dropped, so a change may have gone unheard: every note it knows of is committed now. A commit of a note
// that didn't change writes nothing
export function dropped(pending: Pending, heardOf: Iterable<string>, now: number, held: Held): Step {
  return flush(pending, heardOf, now, held, 'dropped')
}

// The notes of a listing in name order. A path the contract's own check refuses is left out, as history.commit refuses
// a whole commit for one such path
export function notesOf(listed: readonly string[]): string[] {
  return listed.filter(path => isNote(path) && actionPathProblem(path) === null).sort()
}

export function isNote(path: string): boolean {
  return path.toLowerCase().endsWith('.md')
}

// How many of the kept notes a start checks in history, so it costs at most that many calls
const SAMPLED = 8

// Up to SAMPLED of the paths spread over the list, its two ends among them
export function sample(paths: readonly string[]): string[] {
  if (paths.length <= SAMPLED) return [...paths]
  return Array.from({ length: SAMPLED }, (_, n) => paths[Math.floor(n * (paths.length - 1) / (SAMPLED - 1))]!)
}

// The next batch of the baseline and the held notes met on the way, which are left to the next start. A note that
// waits is skipped, as it is left to its own commit
export function baseline(from: Iterable<string>, skipped: Held, held: Held): { readonly paths: string[], readonly held: string[] } {
  const paths: string[] = []
  const locked: string[] = []
  for (const path of from) {
    if (paths.length === MAX_COMMIT_PATHS) break
    if (skipped(path)) continue
    if (held(path)) locked.push(path)
    else paths.push(path)
  }
  return { paths, held: locked }
}

// What waits as the worker keeps it in its storage, the paths alone
export function saved(pending: Pending): string[] {
  return [...pending.keys()].sort()
}

// The paths kept, due now. Anything but a list of strings is read as nothing waiting. A path the contract's own check
// refuses is dropped, as history.commit refuses a whole commit for one such path
export function restored(kept: unknown, now: number): Pending {
  if (!Array.isArray(kept) || !kept.every(path => typeof path === 'string')) return none
  return new Map(kept.filter(path => actionPathProblem(path) === null).map(path => [path, now]))
}
