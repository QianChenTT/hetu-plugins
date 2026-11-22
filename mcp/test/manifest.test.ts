import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { buildPlugin } from '@hetu/sdk/esbuild'
import { describe, expect, it } from 'vitest'

const root = path.join(import.meta.dirname, '..')

describe('the manifest of mcp', () => {
  // handle is called by mcp-http-handler alone, the one plugin that holds the door and the pipe. The notes and
  // their history everywhere, the most an agent's pair may be granted on top of, since a call for an agent needs both
  it('serves handle to mcp-http-handler alone and asks for the notes and their history and nothing else', async () => {
    const declared = JSON.parse(await readFile(path.join(root, 'hetu-plugin.json'), 'utf8')) as Record<string, unknown>
    expect(declared).toEqual({
      id: 'mcp',
      name: 'MCP',
      version: '0.1.0',
      api: '^3',
      entries: { worker: 'dist/worker.js' },
      requires: ['luoshu'],
      provides: { actions: { handle: { from: ['mcp-http-handler'] } } },
      capabilities: [
        { type: 'luoshu.list', paths: ['**'] },
        { type: 'luoshu.read', paths: ['**'] },
        { type: 'luoshu.write', paths: ['**'] },
        { type: 'history', access: 'read', paths: ['**'] },
        { type: 'history', access: 'commit', paths: ['**'] },
      ],
    })
  })

  it('passes the checks hetu\'s loader makes, built as its build script builds it', async () => {
    await buildPlugin(root, { entries: { 'dist/worker.js': 'src/worker.ts' }, workers: ['dist/worker.js'] })
    expect(await checkManifest(root, { built: true })).toEqual([])
  })
})
