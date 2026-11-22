import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { buildPlugin } from '@hetu/sdk/esbuild'
import { describe, expect, it } from 'vitest'

const root = path.join(import.meta.dirname, '..')

describe('the manifest of mcp', () => {
  // handle is called by mcp-http-handler alone, the one plugin that holds the door and the pipe. The notes, their
  // history and their lock everywhere, the most an agent's pair may be granted on top of, since a call for an agent
  // needs mcp's grant and its pair's
  it('serves handle to mcp-http-handler alone and asks for the notes, their history and their lock and nothing else', async () => {
    const declared = JSON.parse(await readFile(path.join(root, 'hetu-plugin.json'), 'utf8')) as Record<string, unknown>
    expect(declared).toEqual({
      id: 'mcp',
      name: 'MCP',
      version: '0.1.0',
      api: '^4',
      entries: { worker: 'dist/worker.js' },
      requires: ['luoshu'],
      provides: { actions: { handle: { from: ['mcp-http-handler'] } } },
      capabilities: [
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
