import type { Client } from '@hetu/sdk'
import { expect } from 'vitest'
import { respond } from '../src/mcp.ts'
import type { Answer } from '../src/rpc.ts'

// The agent's client for a request that must never reach one
export const untouched = new Proxy({}, { get: (_target, key) => { throw new Error(`the agent's client was touched at ${String(key)}`) } }) as Client

// The answer with its body read back, null when it has none
function read(answer: Answer): { status: number, body: unknown } {
  expect(Object.keys(answer).sort()).toEqual(['body', 'status'])
  if (answer.body === null) return { status: answer.status, body: null }
  expect(answer.body).not.toContain('\n')
  return { status: answer.status, body: JSON.parse(answer.body) }
}

const args = (body: unknown, headers: Record<string, string>) => ({ body: typeof body === 'string' ? body : JSON.stringify(body), headers })

export function answered(body: unknown, headers: Record<string, string> = {}): { status: number, body: unknown } {
  return read(respond(args(body, headers), untouched) as Answer)
}

export async function answeredFor(agent: Client, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number, body: unknown }> {
  return read(await respond(args(body, headers), agent))
}
