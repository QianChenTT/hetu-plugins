import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { checkManifest } from '@hetu/sdk/check-manifest'
import { describe, expect, it } from 'vitest'
import { bundleFrame } from '../../shared/bundle.ts'
import { manifest } from './helpers.ts'

const root = path.join(import.meta.dirname, '..')

describe('the explorer\'s manifest', () => {
  // A class 4 grant: list, read and write on every note. List or read lets hetu open a row's note as the human's, read
  // gives a note's version before a delete, write is for create, rename and delete
  it('asks for exactly the explorer\'s grant and nothing else', async () => {
    const declared = JSON.parse(await readFile(manifest, 'utf8')) as Record<string, unknown>
    expect(declared).toEqual({
      id: 'file-explorer',
      name: 'Files',
      version: '0.1.0',
      api: '^3',
      entries: { worker: 'dist/worker.js', frames: { files: 'dist/files.html' } },
      requires: ['luoshu'],
      views: { files: { title: 'Files', kind: 'view', frame: 'files' } },
      capabilities: [
        { type: 'luoshu.list', paths: ['**'] },
        { type: 'luoshu.read', paths: ['**'] },
        { type: 'luoshu.write', paths: ['**'] },
        { type: 'events.subscribe', topics: ['luoshu.changed', 'luoshu.outside'] },
        { type: 'ui.view' },
        { type: 'storage' },
      ],
    })
  })

  it('passes the checks hetu\'s loader makes, built as its build script builds it', async () => {
    await bundleFrame(root, 'files')
    expect(await checkManifest(root, { built: true })).toEqual([])
  })

  // The frame's policy takes scripts and styles only from the plugin's own files, so the page holds none of its own,
  // and hetu-theme.css sits at the root of the frame's ticket, one folder above the page
  it('builds a page that loads its script, its stylesheet and hetu\'s theme from files, with nothing inline', async () => {
    await bundleFrame(root, 'files')
    const page = await readFile(path.join(root, 'dist', 'files.html'), 'utf8')
    expect(page).toMatch(/<link rel="stylesheet" href="\.\.\/hetu-theme\.css">/)
    expect(page).toMatch(/<link rel="stylesheet" href="files\.css">/)
    expect(page).toMatch(/<script src="files\.js"><\/script>/)
    expect(page).not.toMatch(/style=|<style|<script>|on[a-z]+=/i)
    for (const file of ['files.js', 'files.css', 'worker.js']) await readFile(path.join(root, 'dist', file))
    // A view's frame runs classic scripts only
    expect(await readFile(path.join(root, 'dist', 'files.js'), 'utf8')).not.toMatch(/^\s*(?:import|export)\s/m)
  })
})
