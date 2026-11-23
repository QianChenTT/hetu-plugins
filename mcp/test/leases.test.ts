import path from 'node:path'
import { type FakeCore, fakeCore } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_LOCKS_PER_CLIENT, MAX_LOCKS_PER_ROOT } from '../../hetu/core/backend/lock/header.ts'
import plugin from '../src/worker.ts'
import { type Door, door } from './door.ts'

// lease_notes and release_notes through the real router and lock of the SDK's fake core, each call made as hetu's door
// makes it: door.handle on behalf of the agent's label, so the gate judges the pair's grants as well
const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const MINUTE = 60_000

type Grants = NonNullable<NonNullable<Parameters<FakeCore['call']>[2]>['grants']>
// What the human gave the agents' pair, claude-code, which each session's field shares up to its #
const PAIR: Grants = [{ type: 'lock.set', paths: ['**'] }, { type: 'luoshu.read', paths: ['**'] }, { type: 'luoshu.write', paths: ['**'] }]

const cores: FakeCore[] = []
const doors = new Map<FakeCore, Door>()
afterEach(async () => {
  for (const through of doors.values()) through.close()
  doors.clear()
  for (const core of cores.splice(0)) await core.close()
})

// The fake core running mcp, its lock on a clock a test moves
async function started(): Promise<{ fake: FakeCore, clock: { now: number } }> {
  const clock = { now: 0 }
  const notes = { 'projects/a.md': 'a', 'projects/b.md': 'b', 'projects/c.md': 'c', 'inbox/d.md': 'd' }
  const fake = fakeCore({ manifest, notes, clock: () => clock.now })
  cores.push(fake)
  expect(await fake.start(plugin)).toEqual({ state: 'ready' })
  doors.set(fake, door(fake, 'mcp'))
  return { fake, clock }
}

const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }

// An agent: session n of claude-code as a number, its field claude-code#n, or another client's whole label as a text
type Who = number | string
const label = (n: Who) => (typeof n === 'number' ? `claude-code#${n}` : n)

// One tools/call from the agent: the tool's data or its error text
async function tool(fake: FakeCore, n: Who, name: string, args: unknown, pairGrants = PAIR): Promise<{ data?: unknown, error?: string }> {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta: meta } })
  const reply = await doors.get(fake)!.handle({ body, headers: {} }, label(n), pairGrants)
  if (!reply.ok) throw new Error(`handle was refused ${reply.refusal.code}`)
  const answer = (reply.result as { body: string }).body
  const { result } = JSON.parse(answer) as { result?: { content: { text: string }[], isError: boolean } }
  if (result === undefined) throw new Error(`no tool result: ${answer}`)
  return result.isError ? { error: result.content[0].text } : { data: JSON.parse(result.content[0].text) }
}

// A lease's answer with until checked against the wall clock around the call and left out
async function lease(fake: FakeCore, n: Who, args: unknown, pairGrants?: Grants): Promise<{ data?: unknown, error?: string }> {
  const before = Date.now()
  const answer = await tool(fake, n, 'lease_notes', args, pairGrants)
  if (answer.data === undefined) return answer
  const { until, ...rest } = answer.data as { until: string, minutes: number }
  const from = Date.parse(until) - rest.minutes * MINUTE
  expect(from).toBeGreaterThanOrEqual(before)
  expect(from).toBeLessThanOrEqual(Date.now())
  return { data: rest }
}

const release = (fake: FakeCore, n: Who, paths: string[], pairGrants?: Grants) => tool(fake, n, 'release_notes', { paths }, pairGrants)

// A write as an agent makes it: read_note, then write_note over the version read
async function write(fake: FakeCore, n: Who, at: string): Promise<string> {
  const read = await tool(fake, n, 'read_note', { path: at })
  const written = await tool(fake, n, 'write_note', { path: at, text: `by ${n}`, base_version: (read.data as { version: string }).version })
  return written.error ?? 'written'
}

const granted = (minutes: number, ...paths: string[]) => ({ data: { lease: 'granted', paths, minutes } })
const released = (...paths: string[]) => ({ data: { lease: 'released', paths } })
const names = (count: number, from = 0) => Array.from({ length: count }, (_, i) => `many/n${from + i}.md`)

const LOCKED = { error: 'Locked: another agent or plugin leases at least one of these notes, so none was leased. Lease the others alone or try again later' }
const NOT_GRANTED = { error: 'Not granted: this agent holds no lock in hetu on at least one of these notes, so none was leased. request_access with access lock asks the human for it' }
const TOO_MANY = { error: 'Too many: this agent\'s client or all agents together hold as many leases as hetu takes. Release notes no longer needed or try again later' }
const WRITE_LOCKED = 'Refused: locked. Another agent or plugin leases this note and writes it alone until the lease ends. Try again later'

describe('lease_notes and release_notes', () => {
  it('takes, renews by taking again and releases a lease', async () => {
    const { fake, clock } = await started()
    expect(await lease(fake, 1, { paths: ['projects/a.md'] })).toEqual(granted(10, 'projects/a.md'))
    expect(await write(fake, 1, 'projects/a.md')).toBe('written')
    expect(await write(fake, 2, 'projects/a.md')).toBe(WRITE_LOCKED)
    clock.now = 9 * MINUTE
    expect(await lease(fake, 1, { paths: ['projects/a.md'] })).toEqual(granted(10, 'projects/a.md'))
    clock.now = 18 * MINUTE
    expect(await write(fake, 2, 'projects/a.md')).toBe(WRITE_LOCKED)
    expect(await release(fake, 1, ['projects/a.md'])).toEqual(released('projects/a.md'))
    expect(await write(fake, 2, 'projects/a.md')).toBe('written')
  })

  it('refuses a second agent all or none with no holder named and its release frees nothing', async () => {
    const { fake } = await started()
    expect(await lease(fake, 1, { paths: ['projects/a.md', 'projects/b.md'] })).toEqual(granted(10, 'projects/a.md', 'projects/b.md'))
    const refused = await lease(fake, 2, { paths: ['projects/b.md', 'projects/c.md'] })
    expect(refused).toEqual(LOCKED)
    expect(JSON.stringify(refused)).not.toMatch(/claude|mcp|#1/)
    // c was left free, so a third session leases it
    expect(await lease(fake, 3, { paths: ['projects/c.md'] })).toEqual(granted(10, 'projects/c.md'))
    // A release answers the same for a note another agent leases and frees nothing
    expect(await release(fake, 2, ['projects/a.md'])).toEqual(released('projects/a.md'))
    expect(await write(fake, 2, 'projects/a.md')).toBe(WRITE_LOCKED)
    expect(await write(fake, 1, 'projects/a.md')).toBe('written')
  })

  it('leases up to 64 notes a call and answers too many once one client or every agent holds as many leases as hetu takes', async () => {
    const { fake } = await started()
    const sessions = MAX_LOCKS_PER_CLIENT / 64
    const clients = MAX_LOCKS_PER_ROOT / MAX_LOCKS_PER_CLIENT
    let from = 0
    const fill = async (client: string) => {
      for (let n = 1; n <= sessions; n++, from += 64) {
        expect(await lease(fake, `${client}#${n}`, { paths: names(64, from) })).toEqual(granted(10, ...names(64, from)))
      }
    }
    await fill('claude-code')
    // A client's sessions count together, so one more session of it is refused while another client still leases
    expect(await lease(fake, `claude-code#${sessions + 1}`, { paths: ['projects/a.md'] })).toEqual(TOO_MANY)
    for (let n = 2; n <= clients; n++) await fill(`agent${n}`)
    expect(await lease(fake, 'late#1', { paths: ['projects/a.md'] })).toEqual(TOO_MANY)
    // Taking again what a session holds renews it and counts nothing more
    expect(await lease(fake, 'claude-code#1', { paths: names(64, 0) })).toEqual(granted(10, ...names(64, 0)))
    expect(await release(fake, 'claude-code#1', names(1, 0))).toEqual(released(...names(1, 0)))
    expect(await lease(fake, 'late#1', { paths: ['projects/a.md'] })).toEqual(granted(10, 'projects/a.md'))
  })

  it('leases for 10 minutes unless told and at most 30, a longer time cut to 30', async () => {
    const { fake, clock } = await started()
    expect(await lease(fake, 1, { paths: ['projects/a.md'], minutes: 45 })).toEqual(granted(30, 'projects/a.md'))
    expect(await lease(fake, 1, { paths: ['projects/b.md'] })).toEqual(granted(10, 'projects/b.md'))
    expect(await lease(fake, 1, { paths: ['projects/c.md'], minutes: 3 })).toEqual(granted(3, 'projects/c.md'))
    // Past what a lock takes as a time once in milliseconds and past a safe integer, still cut to 30
    expect(await lease(fake, 1, { paths: ['inbox/d.md'], minutes: 10 ** 12 })).toEqual(granted(30, 'inbox/d.md'))
    expect(await lease(fake, 1, { paths: ['inbox/e.md'], minutes: 10 ** 16 })).toEqual(granted(30, 'inbox/e.md'))
    clock.now = 3 * MINUTE - 1
    expect(await write(fake, 2, 'projects/c.md')).toBe(WRITE_LOCKED)
    clock.now = 3 * MINUTE
    expect(await write(fake, 2, 'projects/c.md')).toBe('written')
    clock.now = 10 * MINUTE - 1
    expect(await write(fake, 2, 'projects/b.md')).toBe(WRITE_LOCKED)
    clock.now = 10 * MINUTE
    expect(await write(fake, 2, 'projects/b.md')).toBe('written')
    clock.now = 30 * MINUTE - 1
    expect(await write(fake, 2, 'projects/a.md')).toBe(WRITE_LOCKED)
    expect(await write(fake, 2, 'inbox/d.md')).toBe(WRITE_LOCKED)
    clock.now = 30 * MINUTE
    expect(await write(fake, 2, 'projects/a.md')).toBe('written')
    expect(await write(fake, 2, 'inbox/d.md')).toBe('written')
  })

  it('refuses a path hetu refuses as invalid and leases none of the others', async () => {
    const { fake } = await started()
    expect(await lease(fake, 1, { paths: ['projects/a.md', '../x.md'] })).toEqual({ error: 'Refused: invalid. hetu refused the path or an argument' })
    expect(await lease(fake, 2, { paths: ['projects/a.md'] })).toEqual(granted(10, 'projects/a.md'))
  })

  it('refuses a pattern or a folder, leasing none of the others and nothing under it', async () => {
    const { fake } = await started()
    const error = 'Invalid arguments: paths must be notes\' exact paths, with no * and no / at the end'
    expect(await lease(fake, 1, { paths: ['projects/a.md', 'projects/*'] })).toEqual({ error })
    expect(await lease(fake, 1, { paths: ['projects/'] })).toEqual({ error })
    expect(await write(fake, 2, 'projects/a.md')).toBe('written')
    expect(await write(fake, 2, 'projects/b.md')).toBe('written')
  })

  it('leases a name holding ? [ ] { } as that one note', async () => {
    const { fake } = await started()
    const paths = ['projects/a?.md', 'projects/a[1].md', 'projects/{a,b}.md']
    expect(await lease(fake, 1, { paths })).toEqual(granted(10, ...paths))
    expect(await lease(fake, 2, { paths: ['projects/a[1].md'] })).toEqual(LOCKED)
    expect(await lease(fake, 2, { paths: ['projects/a.md', 'projects/a1.md'] })).toEqual(granted(10, 'projects/a.md', 'projects/a1.md'))
  })

  it('renews only when taken again, with its own minutes, a write renewing nothing', async () => {
    const { fake, clock } = await started()
    expect(await lease(fake, 1, { paths: ['projects/a.md'] })).toEqual(granted(10, 'projects/a.md'))
    expect(await lease(fake, 1, { paths: ['projects/c.md'] })).toEqual(granted(10, 'projects/c.md'))
    clock.now = 9 * MINUTE
    expect(await write(fake, 1, 'projects/a.md')).toBe('written')
    expect(await lease(fake, 1, { paths: ['projects/c.md'], minutes: 20 })).toEqual(granted(20, 'projects/c.md'))
    clock.now = 10 * MINUTE
    expect(await write(fake, 2, 'projects/a.md')).toBe('written')
    clock.now = 29 * MINUTE - 1
    expect(await write(fake, 2, 'projects/c.md')).toBe(WRITE_LOCKED)
    clock.now = 29 * MINUTE
    expect(await write(fake, 2, 'projects/c.md')).toBe('written')
  })

  it('ends a lease taken again its minutes from then, sooner than before when fewer are named', async () => {
    const { fake, clock } = await started()
    expect(await lease(fake, 1, { paths: ['projects/a.md'], minutes: 30 })).toEqual(granted(30, 'projects/a.md'))
    clock.now = MINUTE
    expect(await lease(fake, 1, { paths: ['projects/a.md'] })).toEqual(granted(10, 'projects/a.md'))
    clock.now = 11 * MINUTE - 1
    expect(await write(fake, 2, 'projects/a.md')).toBe(WRITE_LOCKED)
    clock.now = 11 * MINUTE
    expect(await write(fake, 2, 'projects/a.md')).toBe('written')
  })

  it('lets a quiet agent\'s lease run out on the lock\'s clock', async () => {
    const { fake, clock } = await started()
    expect(await lease(fake, 1, { paths: ['projects/a.md'] })).toEqual(granted(10, 'projects/a.md'))
    clock.now = 10 * MINUTE - 1
    expect(await lease(fake, 2, { paths: ['projects/a.md'] })).toEqual(LOCKED)
    clock.now = 10 * MINUTE
    expect(await lease(fake, 2, { paths: ['projects/a.md'] })).toEqual(granted(10, 'projects/a.md'))
    // The first agent's late write and lease take nothing back
    expect(await write(fake, 1, 'projects/a.md')).toBe(WRITE_LOCKED)
    expect(await lease(fake, 1, { paths: ['projects/a.md'] })).toEqual(LOCKED)
  })

  it('holds the lease for the agent\'s own chain, judged for its pair', async () => {
    const { fake } = await started()
    const projects: Grants = [{ type: 'lock.set', paths: ['projects/**'] }, { type: 'luoshu.read', paths: ['**'] }, { type: 'luoshu.write', paths: ['**'] }]
    expect(await lease(fake, 1, { paths: ['projects/a.md'] }, projects)).toEqual(granted(10, 'projects/a.md'))
    // The pair leases only the notes the human gave it the lock for, all or none
    expect(await lease(fake, 1, { paths: ['projects/b.md', 'inbox/d.md'] }, projects)).toEqual(NOT_GRANTED)
    expect(await lease(fake, 1, { paths: ['projects/b.md'] }, [])).toEqual(NOT_GRANTED)
    expect(await lease(fake, 2, { paths: ['projects/b.md'] })).toEqual(granted(10, 'projects/b.md'))
    // The holder is the whole field: two sessions of one pair hold apart
    expect(await write(fake, 1, 'projects/a.md')).toBe('written')
    expect(await write(fake, 2, 'projects/a.md')).toBe(WRITE_LOCKED)
    expect(await write(fake, 1, 'projects/b.md')).toBe(WRITE_LOCKED)
  })

  it('refuses write_note and edit_note by another agent onto a leased note locked, the holder\'s own passing', async () => {
    const { fake } = await started()
    expect(await lease(fake, 1, { paths: ['projects/a.md', 'projects/b.md'] })).toEqual(granted(10, 'projects/a.md', 'projects/b.md'))
    expect(await write(fake, 2, 'projects/a.md')).toBe(WRITE_LOCKED)
    const { version } = (await tool(fake, 2, 'read_note', { path: 'projects/b.md' })).data as { version: string }
    const edit = { path: 'projects/b.md', old_text: 'b', new_text: 'x', base_version: version }
    expect(await tool(fake, 2, 'edit_note', edit)).toEqual({ error: WRITE_LOCKED })
    expect(await tool(fake, 1, 'edit_note', edit)).toMatchObject({ data: { path: 'projects/b.md' } })
    expect(fake.luoshu.read('projects/b.md')).toBe('x')
  })

  // until is read on the wall clock around the call and the lease ends on the lock's, so the two are compared through
  // the lease's start on the lock's clock
  it('ends the lease at until on the lock\'s own clock', async () => {
    const { fake, clock } = await started()
    clock.now = 5 * MINUTE
    const before = Date.now()
    const { data } = await tool(fake, 1, 'lease_notes', { paths: ['projects/a.md'], minutes: 7 })
    const after = Date.now()
    const until = Date.parse((data as { until: string }).until)
    clock.now = 5 * MINUTE + (until - after) - 1
    expect(await write(fake, 2, 'projects/a.md')).toBe(WRITE_LOCKED)
    clock.now = 5 * MINUTE + (until - before)
    expect(await write(fake, 2, 'projects/a.md')).toBe('written')
  })

  it('judges another client by its own pair and holds its leases apart', async () => {
    const { fake } = await started()
    const readWrite: Grants = [{ type: 'luoshu.read', paths: ['**'] }, { type: 'luoshu.write', paths: ['**'] }]
    expect(await lease(fake, 1, { paths: ['projects/a.md'] })).toEqual(granted(10, 'projects/a.md'))
    // The other client's pair holds no lock, whatever claude-code's holds
    expect(await lease(fake, 'other#1', { paths: ['projects/b.md'] }, readWrite)).toEqual(NOT_GRANTED)
    expect(await lease(fake, 'other#1', { paths: ['projects/a.md', 'projects/b.md'] })).toEqual(LOCKED)
    expect(await lease(fake, 'other#1', { paths: ['projects/b.md'] })).toEqual(granted(10, 'projects/b.md'))
    expect(await write(fake, 1, 'projects/b.md')).toBe(WRITE_LOCKED)
    expect(await write(fake, 'other#1', 'projects/a.md')).toBe(WRITE_LOCKED)
    expect(await write(fake, 'other#1', 'projects/b.md')).toBe('written')
  })

  // lock.clear needs no grant, so a pair with no lock may still end its own lease and no one else's
  it('lets a pair with no lock release its own lease and no other', async () => {
    const { fake } = await started()
    expect(await lease(fake, 1, { paths: ['projects/a.md', 'projects/b.md'] })).toEqual(granted(10, 'projects/a.md', 'projects/b.md'))
    expect(await release(fake, 'other#1', ['projects/a.md'], [])).toEqual(released('projects/a.md'))
    expect(await write(fake, 2, 'projects/a.md')).toBe(WRITE_LOCKED)
    expect(await release(fake, 1, ['projects/a.md'], [])).toEqual(released('projects/a.md'))
    expect(await write(fake, 2, 'projects/a.md')).toBe('written')
    expect(await write(fake, 2, 'projects/b.md')).toBe(WRITE_LOCKED)
  })
})
