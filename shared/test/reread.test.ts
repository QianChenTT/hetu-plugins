import { afterEach, describe, expect, it, vi } from 'vitest'
import { Reread, type RereadOptions } from '../reread.ts'

afterEach(() => { vi.useRealTimers() })

const idle: RereadOptions<string> = {
  read: async () => ({ ok: true, value: '' }),
  found: () => {},
  gone: () => {},
  drained: () => {},
  list: () => {},
  threw: err => { throw err },
}

describe('reading notes again', () => {
  // A note over the read cap fails for good, so the wait grows to half a minute
  it('starts its wait over at a resync', async () => {
    vi.useFakeTimers()
    let reads = 0
    const notes = new Reread({ ...idle, read: async () => { reads++; return { ok: false, refused: { code: 'failed' } } } })
    await notes.read(['big.md'])
    await vi.advanceTimersByTimeAsync(100_000)
    notes.resync([])
    await vi.advanceTimersByTimeAsync(0)
    const before = reads
    await vi.advanceTimersByTimeAsync(1000)
    expect(reads).toBe(before + 1)
    notes.stop()
  })

  it('lets only itself count the resyncs', () => {
    const notes = new Reread(idle)
    expect(() => { (notes as { generation: number }).generation = 5 }).toThrow(TypeError)
    expect(notes.generation).toBe(0)
  })
})
