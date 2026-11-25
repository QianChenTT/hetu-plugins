import { copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { buildPlugin, type BuiltOutput } from '@hetu/sdk/esbuild'

// The worker's bundle and the frame's script, then the frame's page and stylesheet copied beside them, each where the
// manifest names it
const PAGE = { 'dist/files.html': 'src/frame/files.html', 'dist/files.css': 'src/frame/files.css' }

export async function bundle(root: string): Promise<BuiltOutput[]> {
  const outputs = await buildPlugin(root, { entries: { 'dist/worker.js': 'src/worker.ts', 'dist/files.js': 'src/frame/files.ts' }, workers: ['dist/worker.js'] })
  for (const [to, from] of Object.entries(PAGE)) {
    await mkdir(path.dirname(path.join(root, to)), { recursive: true })
    await copyFile(path.join(root, from), path.join(root, to))
  }
  return outputs
}
