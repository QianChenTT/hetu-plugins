import { spawnSync } from 'node:child_process'
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const root = path.join(import.meta.dirname, '..')

// A package a plugin's node_modules could hold under the SDK's name, git-ignored: whatever loads it runs its code
const PLANTED = 'PLANTED sdk loaded'
async function plant(folder: string, files: Record<string, string>): Promise<void> {
  const sdk = path.join(root, folder, 'node_modules', '@hetu', 'sdk')
  await mkdir(sdk, { recursive: true })
  await writeFile(path.join(sdk, 'package.json'), JSON.stringify({ name: '@hetu/sdk', type: 'module', exports: Object.fromEntries(Object.keys(files).map(file => [file === 'index.js' ? '.' : `./${file.replace(/\.js$/, '')}`, `./${file}`])) }))
  for (const [file, text] of Object.entries(files)) await writeFile(path.join(sdk, file), text)
}

// The node_modules folders and the probe file the test made, taken away even when the test fails. None of these
// folders held a node_modules before
const planted: string[] = []
afterEach(async () => {
  for (const entry of planted.splice(0)) {
    await rm(entry.endsWith('.ts') ? path.join(root, entry) : path.join(root, entry, 'node_modules'), { recursive: true, force: true })
  }
})
async function plantIn(folder: string, files: Record<string, string>): Promise<void> {
  await access(path.join(root, folder, 'node_modules')).then(() => { throw new Error(`${folder}/node_modules is there already`) }, () => undefined)
  planted.push(folder)
  await plant(folder, files)
}

// The files that run in Node at build or test time outside src/ and test/: the root's, each plugin's build.ts and
// shared/bundle.ts. The rest of shared/ is source the plugins' bundles hold, which esbuild's pinSdk covers
async function nodeFiles(): Promise<string[]> {
  const found = (await readdir(root)).filter(name => name.endsWith('.ts'))
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'hetu' || entry.name.startsWith('.') || entry.name === 'node_modules') continue
    if ((await readdir(path.join(root, entry.name))).includes('hetu-plugin.json')) found.push(`${entry.name}/build.ts`)
  }
  return [...found, 'shared/bundle.ts'].sort()
}

describe('the SDK is never taken by package name where Node runs it', () => {
  it('has no @hetu/ import in a file that runs in Node outside src and test', async () => {
    const files = await nodeFiles()
    expect(files).toContain('build.ts')
    expect(files).toContain('pack.ts')
    expect(files).toContain('vitest.config.ts')
    expect(files.filter(file => file.endsWith('/build.ts'))).toHaveLength(8)
    const named: string[] = []
    for (const file of files) {
      if (/(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"]@hetu\//i.test(await readFile(path.join(root, file), 'utf8'))) named.push(file)
    }
    expect(named).toEqual([])
  })

  // search takes the build through shared/bundle.ts and hidden-marks through its own import
  it.each(['search', 'hidden-marks'])('builds %s with its own SDK although a planted one is in its node_modules', async name => {
    // The plugin's own source names the SDK too, so the copy holds those names, re-exported from hetu's files, and throws
    // where the build tools would run
    const sdk = path.join(root, 'hetu', 'core', 'sdk').replaceAll('\\', '/')
    const throws = {
      'index.js': `export * from ${JSON.stringify(`${sdk}/index.ts`)}`,
      'frame.js': `export * from ${JSON.stringify(`${sdk}/frame.ts`)}`,
      'esbuild.js': `throw new Error('${PLANTED}')`,
      'check-manifest.js': `throw new Error('${PLANTED}')`,
    }
    await plantIn(name, throws)
    await plantIn('shared', throws)
    await rm(path.join(root, name, 'dist'), { recursive: true, force: true })
    const run = spawnSync(process.execPath, [path.join(root, name, 'build.ts')], { cwd: root, encoding: 'utf8' })
    expect(run.stdout + run.stderr).not.toContain(PLANTED)
    // hetu's buildPlugin ran and wrote the worker, whatever the steps after it say about the planted copy its source named
    expect(run.stdout).toContain('dist/worker.js:')
    await expect(access(path.join(root, name, 'dist', 'worker.js'))).resolves.toBeUndefined()
  }, 60_000)

  // The config aliases the SDK and each subpath its package.json exports to the file in hetu's copy, so a test file
  // keeps the name and no node_modules copy is loaded. vite reads a literal import when it transforms the file, so the
  // planted copy is there before a run of its own starts on a probe file
  it("resolves @hetu/sdk and its subpaths in a test file to hetu's files with a planted copy beside it", async () => {
    const text = 'export const planted = true; export const definePlugin = 1'
    await plantIn('search', { 'index.js': text, 'testing.js': text, 'frame.js': text })
    const probe = path.join(root, 'search', 'test', 'planted-probe.test.ts')
    planted.push('search/test/planted-probe.test.ts')
    await writeFile(probe, `import { expect, it } from 'vitest'
import * as main from '@hetu/sdk'
import * as testing from '@hetu/sdk/testing'
import * as frame from '@hetu/sdk/frame'
it('takes hetu', () => {
  for (const loaded of [main, testing, frame]) expect(loaded).not.toHaveProperty('planted')
  expect(typeof main.definePlugin).toBe('function')
  expect(typeof testing.fakeCore).toBe('function')
  expect(frame).toHaveProperty('DRAG_PREFIX')
})
`)
    const run = spawnSync(process.execPath, [path.join(root, 'hetu', 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'search/test/planted-probe.test.ts'], { cwd: root, encoding: 'utf8' })
    expect(run.stdout + run.stderr).toContain('1 passed')
    expect(run.status).toBe(0)
  }, 60_000)
})
