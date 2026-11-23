import path from 'node:path'
import { type FakeCore, fakeCore } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import plugin from '../src/worker.ts'

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const cores: FakeCore[] = []

async function started(): Promise<FakeCore> {
  const fake = fakeCore({ manifest })
  cores.push(fake)
  expect(await fake.start(plugin)).toEqual({ state: 'ready' })
  return fake
}

afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

const handler = { as: 'mcp-http-handler', grants: [{ type: 'plugin.call' as const, targets: ['mcp'] }], onBehalf: 'claude-code#1' }
const initialized = { body: '{"jsonrpc":"2.0","method":"notifications/initialized"}', headers: {} }

describe('mcp.handle through the core', () => {
  it('answers mcp-http-handler a status and a body', async () => {
    const fake = await started()
    expect(await fake.call('mcp.handle', initialized, handler)).toEqual({ ok: true, result: { status: 202, body: null } })
  })

  // The same grant as the handler's, so only the from list refuses it, with not-granted and no reason
  it('is refused to any other plugin, even one granted the call', async () => {
    const fake = await started()
    const reply = await fake.call('mcp.handle', initialized, { ...handler, as: 'other' })
    expect(reply).toEqual({ ok: false, refusal: { code: 'not-granted', action: 'mcp.handle' } })
  })

  // With no label the call carries no pair, so a tool would be judged on mcp's grant alone
  it('refuses a call naming no agent invalid', async () => {
    const fake = await started()
    const { onBehalf: _, ...unnamed } = handler
    expect(await fake.call('mcp.handle', initialized, unnamed)).toEqual({ ok: false, refusal: { code: 'invalid', action: 'mcp.handle' } })
  })
})
