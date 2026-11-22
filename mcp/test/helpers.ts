import { expect } from 'vitest'
import { respond } from '../src/mcp.ts'

// The answer with its body read back, null when it has none
export function answered(body: unknown, headers: Record<string, string> = {}): { status: number, body: unknown } {
  const answer = respond({ body: typeof body === 'string' ? body : JSON.stringify(body), headers })
  expect(Object.keys(answer).sort()).toEqual(['body', 'status'])
  if (answer.body === null) return { status: answer.status, body: null }
  expect(answer.body).not.toContain('\n')
  return { status: answer.status, body: JSON.parse(answer.body) }
}
