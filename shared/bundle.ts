import { copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { buildPlugin, type BuiltOutput } from './sdk-build.ts'

// A plugin's worker and the script of its one frame bundled, then the frame's page and stylesheet copied beside them,
// each where the manifest names it. name is the frame's, whose files are src/frame/<name>
export async function bundleFrame(root: string, name: string): Promise<BuiltOutput[]> {
  const outputs = await buildPlugin(root, { entries: { 'dist/worker.js': 'src/worker.ts', [`dist/${name}.js`]: `src/frame/${name}.ts` }, workers: ['dist/worker.js'], sources: ['../shared'] })
  for (const type of ['html', 'css']) {
    const to = path.join(root, 'dist', `${name}.${type}`)
    await mkdir(path.dirname(to), { recursive: true })
    await copyFile(path.join(root, 'src', 'frame', `${name}.${type}`), to)
  }
  return outputs
}
