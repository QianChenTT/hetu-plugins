import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { buildPlugin } from '@hetu/sdk/esbuild'
import { describe, expect, it } from 'vitest'

const root = path.join(import.meta.dirname, '..')

describe('the manifest of mcp', () => {
  // door.handle, the role the door calls, which needs API version 5. The notes, their history and their lock
  // everywhere, the most an agent's pair may be granted on top of, since a call for an agent needs mcp's grant and its
  // pair's. No action of its own, so nothing but the door reaches it
  it('holds door.handle and asks for the notes, their history and their lock and nothing else', async () => {
    const declared = JSON.parse(await readFile(path.join(root, 'hetu-plugin.json'), 'utf8')) as Record<string, unknown>
    expect(declared).toEqual({
      id: 'mcp',
      name: 'MCP',
      version: '0.1.0',
      api: '^5',
      entries: { worker: 'dist/worker.js' },
      requires: ['luoshu'],
      capabilities: [
        { type: 'door.handle' },
        { type: 'luoshu.list', paths: ['**'] },
        { type: 'luoshu.read', paths: ['**'] },
        { type: 'luoshu.write', paths: ['**'] },
        { type: 'history', access: 'read', paths: ['**'] },
        { type: 'history', access: 'commit', paths: ['**'] },
        { type: 'lock.set', paths: ['**'] },
      ],
    })
  })

  it('passes the checks hetu\'s loader makes, built as its build script builds it', async () => {
    await buildPlugin(root, { entries: { 'dist/worker.js': 'src/worker.ts' }, workers: ['dist/worker.js'] })
    expect(await checkManifest(root, { built: true })).toEqual([])
  })
})
