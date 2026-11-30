import { describe, expect, it } from 'vitest'
import {
  baseline, changed, type Commit, dropped, due, halves, permanent, MAX_COMMIT_PATHS, none, notesOf, outside, type Pending, QUIET_MS, restored, sample, saved,
  start, stop, wake,
} from '../src/schedule.ts'
import { MAX_COMMIT_PATHS as hetuPaths } from '../../hetu/core/api/exec.ts'

const s = 1000
const free = () => false
const heldOnly = (...paths: string[]) => (path: string) => paths.includes(path)

// Each change at its time, in order
function changes(...made: [string, number][]): Pending {
  return made.reduce((pending, [path, at]) => changed(pending, path, at), none)
}

const paths = (commits: readonly Commit[]) => commits.map(commit => [...commit.paths])

describe('what the note history view commits and when', () => {
  it('holds hetu\'s cap on the paths of one commit', () => {
    expect(MAX_COMMIT_PATHS).toBe(hetuPaths)
  })

  it('reads a listing\'s notes in name order without the paths the contract refuses', () => {
    expect(notesOf(['b.md', 'a.MD', 'a.png', '../up.md', 'n/.hidden/a.md', 'md', ''])).toEqual(['a.MD', 'b.md'])
  })

  it('makes a batch of the first notes that neither wait nor are held and names the held it met', () => {
    const many = Array.from({ length: 200 }, (_, n) => `${String(n).padStart(3, '0')}.md`)
    const batch = baseline(many, changes(['001.md', 0]), heldOnly('000.md', '199.md'))
    expect(batch).toEqual({ paths: many.slice(2, 2 + MAX_COMMIT_PATHS), held: ['000.md'] })
    expect(baseline([], none, free)).toEqual({ paths: [], held: [] })
  })

  it('samples up to 8 paths spread over the list, its two ends among them', () => {
    const many = Array.from({ length: 200 }, (_, n) => `${String(n).padStart(3, '0')}.md`)
    expect(sample(many)).toEqual(['000.md', '028.md', '056.md', '085.md', '113.md', '142.md', '170.md', '199.md'])
    expect(sample(many.slice(0, 8))).toEqual(many.slice(0, 8))
    expect(sample(many.slice(0, 3))).toEqual(many.slice(0, 3))
    expect(sample([])).toEqual([])
  })

  it('makes a burst of changes one commit, 30 s after the last', () => {
    const pending = changes(['a.md', 0], ['a.md', 4 * s], ['a.md', 9 * s])
    expect(wake(pending)).toBe(9 * s + QUIET_MS)
    expect(due(pending, 9 * s + QUIET_MS - 1, free).commits).toEqual([])
    const step = due(pending, 9 * s + QUIET_MS, free)
    expect(step.commits).toEqual([{ paths: ['a.md'], cause: 'quiet' }])
    expect(step.pending.size).toBe(0)
    expect(wake(step.pending)).toBeNull()
  })

  it('commits the notes due together and leaves the rest waiting', () => {
    const pending = changes(['b.md', 0], ['a.md', 2 * s], ['c.md', 20 * s])
    const step = due(pending, 2 * s + QUIET_MS, free)
    expect(step.commits).toEqual([{ paths: ['a.md', 'b.md'], cause: 'quiet' }])
    expect([...step.pending.keys()]).toEqual(['c.md'])
    expect(wake(step.pending)).toBe(20 * s + QUIET_MS)
  })

  it('leaves a held note waiting and looks at it again 30 s later', () => {
    const pending = changes(['a.md', 0], ['b.md', 0])
    const held = due(pending, QUIET_MS, heldOnly('a.md'))
    expect(held.commits).toEqual([{ paths: ['b.md'], cause: 'quiet' }])
    expect([...held.pending.keys()]).toEqual(['a.md'])
    expect(wake(held.pending)).toBe(2 * QUIET_MS)
    expect(due(held.pending, 2 * QUIET_MS - 1, free).commits).toEqual([])
    expect(due(held.pending, 2 * QUIET_MS, heldOnly('a.md')).commits).toEqual([])
    expect(due(held.pending, 2 * QUIET_MS, free).commits).toEqual([{ paths: ['a.md'], cause: 'quiet' }])
  })

  // Row 10: a write from outside hetu is committed as one, whoever holds the note
  it('commits a change from outside hetu at once, a held note too, and drops it from what waits', () => {
    const pending = changes(['a.md', 0], ['b.md', 0])
    const step = outside(pending, ['a.md'])
    expect(step.commits).toEqual([{ paths: ['a.md'], cause: 'outside' }])
    expect([...step.pending.keys()]).toEqual(['b.md'])
    expect(outside(none, ['c.md']).commits).toEqual([{ paths: ['c.md'], cause: 'outside' }])
  })

  it('flushes what waits at stop, a held note left waiting', () => {
    const pending = changes(['a.md', 0], ['b.md', 1 * s], ['c.md', 2 * s])
    const step = stop(pending, 3 * s, heldOnly('c.md'))
    expect(step.commits).toEqual([{ paths: ['a.md', 'b.md'], cause: 'stop' }])
    expect(saved(step.pending)).toEqual(['c.md'])
  })

  it('keeps what waits so it survives a restart, and commits it at the next start', () => {
    const kept = saved(changes(['b.md', 0], ['a.md', 1 * s]))
    expect(kept).toEqual(['a.md', 'b.md'])
    const step = start(JSON.parse(JSON.stringify(kept)), 60 * s, free)
    expect(step.commits).toEqual([{ paths: ['a.md', 'b.md'], cause: 'start' }])
    expect(step.pending.size).toBe(0)
  })

  it('leaves a note still held at start waiting its 30 s', () => {
    const step = start(['a.md', 'b.md'], 60 * s, heldOnly('b.md'))
    expect(step.commits).toEqual([{ paths: ['a.md'], cause: 'start' }])
    expect(wake(step.pending)).toBe(60 * s + QUIET_MS)
  })

  it('reads anything but a list of paths from its storage as nothing waiting', () => {
    for (const value of [undefined, null, 'a.md', { a: 1 }, [1, 'a.md'], [['a.md']]]) {
      expect(restored(value, 0).size, JSON.stringify(value)).toBe(0)
    }
    expect([...restored(['a.md', 'a.md'], 0).keys()]).toEqual(['a.md'])
  })

  // One path history.commit refuses would refuse the whole commit, at every start
  it('restores what it kept without a path the contract refuses', () => {
    const kept = ['.obsidian/a.md', `${'x'.repeat(510)}.md`, 'b.md', 'c/.github/d.md']
    expect([...restored(kept, 0).keys()]).toEqual(['b.md'])
    expect(start(kept, 60 * s, free).commits).toEqual([{ paths: ['b.md'], cause: 'start' }])
  })

  it('commits everything it knows of when events were dropped, a held note left waiting', () => {
    const pending = changes(['a.md', 0], ['b.md', 0])
    const step = dropped(pending, ['c.md', 'd.md', 'a.md'], 5 * s, heldOnly('d.md'))
    expect(step.commits).toEqual([{ paths: ['a.md', 'b.md', 'c.md'], cause: 'dropped' }])
    expect([...step.pending.keys()]).toEqual(['d.md'])
    expect(wake(step.pending)).toBe(5 * s + QUIET_MS)
  })

  it('splits 65 paths into a commit of 64 and one of 1', () => {
    const many = Array.from({ length: 65 }, (_, i) => `n${String(i).padStart(2, '0')}.md`)
    const pending = many.reduce((waiting, path) => changed(waiting, path, 0), none)
    const step = due(pending, QUIET_MS, free)
    expect(step.commits.map(commit => commit.paths.length)).toEqual([64, 1])
    expect(paths(step.commits).flat()).toEqual(many)
    expect(outside(none, many).commits.map(commit => commit.paths.length)).toEqual([64, 1])
    expect(stop(pending, 0, free).commits.map(commit => commit.paths.length)).toEqual([64, 1])
  })

  it('makes exactly 64 paths one commit of 64', () => {
    const many = Array.from({ length: 64 }, (_, i) => `n${String(i).padStart(2, '0')}.md`)
    const pending = many.reduce((waiting, path) => changed(waiting, path, 0), none)
    expect(due(pending, QUIET_MS, free).commits).toEqual([{ paths: many, cause: 'quiet' }])
    expect(outside(none, many).commits).toEqual([{ paths: many, cause: 'outside' }])
    expect(stop(pending, 0, free).commits).toEqual([{ paths: many, cause: 'stop' }])
  })

  it('makes no commit at stop with nothing waiting', () => {
    const step = stop(none, 0, free)
    expect(step.commits).toEqual([])
    expect(step.pending.size).toBe(0)
  })

  it('commits a path named twice in one outside change once', () => {
    const step = outside(changes(['a.md', 0], ['c.md', 0]), ['b.md', 'a.md', 'b.md', 'a.md'])
    expect(step.commits).toEqual([{ paths: ['a.md', 'b.md'], cause: 'outside' }])
    expect([...step.pending.keys()]).toEqual(['c.md'])
  })

  it('leaves what it was given as it was', () => {
    const pending = changes(['a.md', 0])
    due(pending, QUIET_MS, free)
    outside(pending, ['a.md'])
    stop(pending, 0, free)
    changed(pending, 'b.md', 0)
    expect([...pending.entries()]).toEqual([['a.md', QUIET_MS]])
  })
  it('tells a refusal that lasts from one that may pass later', () => {
    for (const code of ['invalid', 'not-granted', 'switched-off', 'guard-refused', 'needs-confirm']) expect(permanent({ code })).toBe(true)
    expect(permanent({ code: 'failed', reason: 'too-large' })).toBe(true)
    for (const code of ['timeout', 'unavailable', 'stale', 'throttled', 'starting', 'stopped', 'crashed', 'failed', 'policy-down', 'guard-down', 'not-found']) {
      expect(permanent({ code })).toBe(false)
    }
    expect(permanent({ code: 'failed', reason: 'quota' })).toBe(false)
  })

  it('cuts a commit in halves, the first the larger', () => {
    expect(halves({ paths: ['a', 'b', 'c'], cause: 'quiet' })).toEqual([{ paths: ['a', 'b'], cause: 'quiet' }, { paths: ['c'], cause: 'quiet' }])
    expect(halves({ paths: ['a', 'b'], cause: 'stop' })).toEqual([{ paths: ['a'], cause: 'stop' }, { paths: ['b'], cause: 'stop' }])
  })
})
