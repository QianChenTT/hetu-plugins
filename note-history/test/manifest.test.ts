import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { buildPlugin } from '@hetu/sdk/esbuild'
import { describe, expect, it } from 'vitest'
import { API_VERSION } from '../../hetu/core/api/manifest.ts'

const root = path.join(import.meta.dirname, '..')

describe('the note history view\'s manifest', () => {
  // Commit and read on hetu's own history, read on the notes for the view, ui.edit for a restore the human then saves,
  // and one view.
  // No luoshu.write, so nothing it does reaches the disk but through the human's save, and no exec, so it runs no git
  it('asks for exactly the note history view\'s grant and nothing else', async () => {
    const declared = JSON.parse(await readFile(path.join(root, 'hetu-plugin.json'), 'utf8')) as Record<string, unknown>
    expect(declared).toEqual({
      id: 'note-history',
      name: 'Note history',
      version: '0.1.0',
      api: `^${API_VERSION}`,
      entries: { worker: 'dist/worker.js' },
      requires: ['luoshu', 'history'],
      views: { history: { title: 'History', kind: 'view' } },
      capabilities: [
        { type: 'history', access: 'commit', paths: ['**'] },
        { type: 'history', access: 'read', paths: ['**'] },
        { type: 'luoshu.read', paths: ['**'] },
        { type: 'ui.edit', paths: ['**'] },
        { type: 'events.subscribe', topics: ['luoshu.changed', 'luoshu.outside'] },
        { type: 'ui.view' },
        { type: 'storage' },
      ],
    })
  })

  it('passes the checks hetu\'s loader makes, built as its build script builds it', async () => {
    await buildPlugin(root, { entries: { 'dist/worker.js': 'src/worker.ts' }, workers: ['dist/worker.js'], sources: ['../shared'] })
    expect(await checkManifest(root, { built: true })).toEqual([])
  })
})
