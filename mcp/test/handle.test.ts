import path from 'node:path'
import { type FakeCore, fakeCore } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import plugin from '../src/worker.ts'
import { type Door, door } from './door.ts'

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const cores: FakeCore[] = []
const doors: Door[] = []

async function started(): Promise<{ fake: FakeCore, through: Door }> {
  const fake = fakeCore({ manifest, notes: { 'a.md': 'x' } })
  cores.push(fake)
  expect(await fake.start(plugin)).toEqual({ state: 'ready' })
  const through = door(fake, 'mcp')
  doors.push(through)
  return { fake, through }
}

afterEach(async () => {
  for (const made of doors.splice(0)) made.close()
  for (const made of cores.splice(0)) await made.close()
})

const initialized = { body: '{"jsonrpc":"2.0","method":"notifications/initialized"}', headers: {} }
const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
const read = { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_note', arguments: { path: 'a.md' }, _meta: meta } }), headers: {} }

// The tool's text from an answer the door would write back
function toolText(reply: unknown): { isError: boolean, text: string } {
  const { status, body } = (reply as { ok: true, result: { status: number, body: string } }).result
  expect(status).toBe(200)
  const { result } = JSON.parse(body) as { result: { content: { text: string }[], isError: boolean } }
  return { isError: result.isError, text: result.content[0]!.text }
}

describe('door.handle through the core', () => {
  it('answers the door a status and a body', async () => {
    const { through } = await started()
    expect(await through.handle(initialized, 'claude-code#1')).toEqual({ ok: true, result: { status: 202, body: null } })
  })

  it('reads a note for an agent whose client holds read, on the pair of the door and that client', async () => {
    const { through } = await started()
    const answer = toolText(await through.handle(read, 'claude-code#1', [{ type: 'luoshu.read', paths: ['**'] }]))
    expect(answer.isError).toBe(false)
    expect(JSON.parse(answer.text)).toMatchObject({ path: 'a.md', text: 'x' })
  })

  // mcp's own grant covers every note, so only the pair refuses it
  it('refuses a read to an agent whose client holds nothing, though mcp holds read on every note', async () => {
    const { through } = await started()
    const answer = toolText(await through.handle(read, 'other#1'))
    expect(answer).toEqual({ isError: true, text: 'Refused: not-granted. This agent holds no grant for that in hetu. request_access asks the human for one' })
  })

  // The role's from is the door, which the floor knows by its process alone, so a plugin granted every call is refused.
  // mcp.handle is served no longer
  it('is refused to any plugin but the door, even one granted the call', async () => {
    const { fake } = await started()
    const grants = [{ type: 'plugin.call' as const, targets: ['mcp'] }]
    const reply = await fake.call('door.handle', initialized, { as: 'other', grants, onBehalf: 'claude-code#1' })
    expect(reply).toEqual({ ok: false, refusal: { code: 'not-granted', action: 'door.handle' } })
    const old = await fake.call('mcp.handle', initialized, { as: 'mcp-http-handler', grants, onBehalf: 'claude-code#1' })
    expect(old).toEqual({ ok: false, refusal: { code: 'not-found', action: 'mcp.handle' } })
  })

  // With no label the call carries no pair, so a tool would be judged on mcp's grant alone
  it('refuses a call naming no agent', async () => {
    const { through } = await started()
    expect(await through.handle(initialized)).toEqual({ ok: false, refusal: { code: 'invalid', action: 'door.handle' } })
  })
})
