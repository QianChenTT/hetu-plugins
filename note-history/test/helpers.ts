import path from 'node:path'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import type { HistoryCommit } from '../../hetu/core/api/actions.ts'
import type { Clock } from '../src/committer.ts'

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')

export class TestClock implements Clock {
  at = 0
  private timers: { due: number, fn: () => void }[] = []

  now(): number {
    return this.at
  }

  after(ms: number, fn: () => void): () => void {
    const timer = { due: this.at + ms, fn }
    this.timers.push(timer)
    return () => { this.timers = this.timers.filter(other => other !== timer) }
  }

  advance(ms: number): void {
    this.at += ms
    const ready = this.timers.filter(timer => timer.due <= this.at)
    this.timers = this.timers.filter(timer => timer.due > this.at)
    for (const timer of ready) timer.fn()
  }
}

const cores: FakeCore[] = []
export async function close(): Promise<void> {
  for (const made of cores.splice(0)) await made.close()
}

export const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

export async function until(check: () => boolean | Promise<boolean>, ms = 4000): Promise<void> {
  for (let waited = 0; !(await check()); waited += 10) {
    if (waited > ms) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

// Notes folders behind one luoshu, each with a history of its own as hetu keeps one per folder. pick puts another in
// place and tells no one, and lose takes a note off the disk the same way
export function folders(first: Record<string, string>, drawer = new FakeDrawer()) {
  const fake = fakeCore({ manifest, notes: first, drawer })
  cores.push(fake)
  const { memory, history } = fake as unknown as { memory: { notes: Map<string, string> }, history: { commits: unknown[] } }
  const kept = new Map<string, { notes: [string, string][], commits: unknown[] }>()
  let now = 'work'
  return {
    fake,
    drawer,
    pick(name: string, notes: Record<string, string> = {}): void {
      kept.set(now, { notes: [...memory.notes], commits: [...history.commits] })
      const next = kept.get(name) ?? { notes: [], commits: [] }
      now = name
      memory.notes.clear()
      for (const [note, text] of [...next.notes, ...Object.entries(notes)]) memory.notes.set(note, text)
      history.commits.splice(0, Infinity, ...next.commits)
    },
    lose: (note: string): void => { memory.notes.delete(note) },
  }
}

export async function log(fake: FakeCore, note: string): Promise<HistoryCommit[]> {
  const reply = await fake.call('history.log', { path: note }, { grants: [{ type: 'history', access: 'read', paths: ['**'] }] })
  if (!reply.ok) throw new Error(`log refused: ${reply.refusal.code}`)
  return (reply.result as { commits: HistoryCommit[] }).commits
}
