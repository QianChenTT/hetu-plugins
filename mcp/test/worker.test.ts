import type { Handler, IncomingCall, PluginContext } from '@hetu/sdk'
import { describe, expect, it } from 'vitest'
import plugin from '../src/worker.ts'
import { agentClient, COMMIT } from './fakes.ts'

// The plugin's own ctx holds mcp's whole grant, so a provider reached through it for an agent would skip the agent's
// pair. Here it serves provide alone and throws on anything else
async function started(): Promise<{ handle: Handler, touched: string[] }> {
  const touched: string[] = []
  const handlers = new Map<string, Handler>()
  const ctx = new Proxy({}, {
    get: (_target, key) => {
      if (key === 'provide') return (name: string, handler: Handler) => handlers.set(name, handler)
      touched.push(String(key))
      throw new Error(`the plugin's own ctx was touched at ${String(key)}`)
    },
  }) as PluginContext
  await plugin.spec.start(ctx)
  expect([...handlers.keys()]).toEqual(['door.handle'])
  return { handle: handlers.get('door.handle') as Handler, touched }
}

const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
const body = (name: string, args: Record<string, unknown>) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta: meta } })

describe('the worker', () => {
  it('makes every call for the agent on the handle call\'s own client and none on its own ctx', async () => {
    const { handle, touched } = await started()
    const agent = agentClient({ 'a.md': 'x' })
    const call = { onBehalf: 'claude-code#1', ctx: agent.client } as unknown as IncomingCall
    const read = await handle(call, { body: body('read_note', { path: 'a.md' }), headers: {} }) as { status: number, body: string }
    expect(read.status).toBe(200)
    expect(JSON.parse(read.body).result.isError).toBe(false)
    const written = await handle(call, { body: body('write_note', { path: 'a.md', text: 'y', base_version: agent.held.get('a.md')?.version }), headers: {} }) as { body: string }
    expect(JSON.parse(JSON.parse(written.body).result.content[0].text).commit).toEqual({ outcome: 'recorded', commit: COMMIT })
    expect(agent.made.map(made => made.action)).toEqual(['luoshu.read', 'history.log', 'luoshu.write', 'history.commit'])
    expect(touched).toEqual([])
  })

  it('refuses a door.handle call naming no agent invalid and calls nothing', async () => {
    const { handle, touched } = await started()
    const agent = agentClient({ 'a.md': 'x' })
    const call = { ctx: agent.client } as unknown as IncomingCall
    await expect(async () => handle(call, { body: body('read_note', { path: 'a.md' }), headers: {} })).rejects.toMatchObject({ code: 'invalid' })
    expect(agent.made).toEqual([])
    expect(touched).toEqual([])
  })
})
