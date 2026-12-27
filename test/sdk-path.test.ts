import { spawnSync } from 'node:child_process'
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const root = path.join(import.meta.dirname, '..')
const sdkFolder = path.join(root, 'hetu', 'core', 'sdk').replaceAll('\\', '/')

// What the tests made, taken away even when a test fails, and nothing else: a path is claimed only when it is absent,
// else the test fails and says so, so a folder that was there before is never deleted
const made: string[] = []
async function claim(entry: string): Promise<void> {
  const there = await access(path.join(root, entry)).then(() => true, () => false)
  if (there) throw new Error(`${entry} is there already: remove it by hand, this test only plants and deletes what it made`)
  made.push(entry)
}
afterEach(async () => {
  for (const entry of made.splice(0)) await rm(path.join(root, entry), { recursive: true, force: true })
})

// A copy of the SDK's name under a folder's node_modules, git-ignored: whatever loads it runs its code. The files
// are named by their export: index.js is ".", the rest ./<name>
async function plant(folder: string, files: Record<string, string>): Promise<void> {
  await claim(`${folder}/node_modules`)
  const sdk = path.join(root, folder, 'node_modules', '@hetu', 'sdk')
  await mkdir(sdk, { recursive: true })
  const exports = Object.fromEntries(Object.keys(files).map(file => [file === 'index.js' ? '.' : `./${file.replace(/\.js$/, '')}`, `./${file}`]))
  await writeFile(path.join(sdk, 'package.json'), JSON.stringify({ name: '@hetu/sdk', type: 'module', exports }))
  for (const [file, text] of Object.entries(files)) await writeFile(path.join(sdk, file), text)
}

// The planted copy re-exports hetu's own files where a plugin's source and a test file name the SDK, and throws,
// printing the marker first, where the build tools would run
const PLANTED = 'PLANTED sdk loaded'
const planted = {
  'index.js': `export * from ${JSON.stringify(`${sdkFolder}/index.ts`)}\nexport const planted = true\nglobalThis.plantedMarker = ${JSON.stringify(PLANTED)}`,
  'frame.js': `export * from ${JSON.stringify(`${sdkFolder}/frame.ts`)}\nexport const planted = true\nglobalThis.plantedMarker = ${JSON.stringify(PLANTED)}`,
  'testing.js': `export * from ${JSON.stringify(`${sdkFolder}/testing/index.ts`)}`,
  'esbuild.js': `export function buildPlugin() { console.log(${JSON.stringify(PLANTED)}); throw new Error(${JSON.stringify(PLANTED)}) }`,
  'check-manifest.js': `export function checkManifest() { console.log(${JSON.stringify(PLANTED)}); throw new Error(${JSON.stringify(PLANTED)}) }`,
}

const IMPORT = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*(['"])([^'"]+)\1/g

// Every file Node runs at build or pack time outside src and test, found from the root's own files and each plugin's
// build.ts by the relative imports they follow, hetu's files left to hetu
async function nodeFiles(): Promise<Map<string, string>> {
  const todo = (await readdir(root)).filter(name => name.endsWith('.ts'))
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'hetu' || entry.name.startsWith('.') || entry.name === 'node_modules') continue
    if ((await readdir(path.join(root, entry.name))).includes('hetu-plugin.json')) todo.push(`${entry.name}/build.ts`)
  }
  const found = new Map<string, string>()
  while (todo.length > 0) {
    const file = todo.pop() as string
    if (found.has(file)) continue
    const text = await readFile(path.join(root, file), 'utf8')
    found.set(file, text)
    for (const match of text.matchAll(IMPORT)) {
      const target = match[2] as string
      if (!target.startsWith('.')) continue
      const next = path.posix.normalize(path.posix.join(path.posix.dirname(file), target))
      if (!next.startsWith('hetu/') && !next.startsWith('..')) todo.push(next)
    }
  }
  return found
}

describe('the SDK is never taken by package name where Node runs it', () => {
  it('has no @hetu/ import in a file Node runs at build or pack time, found from each build.ts by its relative imports', async () => {
    const files = await nodeFiles()
    for (const file of ['build.ts', 'pack.ts', 'notices.ts', 'vitest.config.ts', 'shared/bundle.ts', 'shared/sdk-build.ts', 'search/build.ts']) {
      expect([...files.keys()], file).toContain(file)
    }
    expect([...files.keys()].filter(file => file.endsWith('/build.ts'))).toHaveLength(9)
    const named = [...files].filter(([, text]) => [...text.matchAll(IMPORT)].some(match => /^@hetu[. ]*[\\/]/i.test(match[2] as string))).map(([file]) => file)
    expect(named).toEqual([])
  })

  // A copy of the plugin's build.ts, manifest and source in a folder of its own at the root, so ../hetu and ../shared
  // resolve and the real plugins' dist is never touched. A dot folder is no plugin to the other tests, which list
  // plugins and read the real plugins' dist. The planted copy sits in the folder's own node_modules and in shared's,
  // where Node looks first for the build.ts and for shared/bundle.ts. hidden-marks imports the tools itself, search
  // takes the build through shared/bundle.ts
  it.each(['hidden-marks', 'search'])('runs the real %s build with hetu\'s tools although a planted SDK is in node_modules', async name => {
    const folder = `.ep29-14-probe-${name}`
    await claim(folder)
    await cp(path.join(root, name), path.join(root, folder), { recursive: true, filter: from => !/[\\/](dist|node_modules|test)$/.test(from) })
    await plant(folder, planted)
    await plant('shared', planted)
    const run = spawnSync(process.execPath, [path.join(root, folder, 'build.ts')], { cwd: root, encoding: 'utf8' })
    expect(run.stdout + run.stderr).not.toContain(PLANTED)
    // pinSdk takes the plugin's source to hetu's SDK, so the planted copy is in no bundle, and hetu's buildPlugin ran
    expect(run.status).toBe(0)
    expect(run.stdout).toContain('dist/worker.js:')
    expect(await readFile(path.join(root, folder, 'dist', 'worker.js'), 'utf8')).not.toContain(PLANTED)
  }, 60_000)

  // vite reads a literal import when it transforms the file, so the planted copy is there before a run of its own
  // starts on a probe file. The names are the SDK's exports, then spellings of the scope that are none of them
  it('resolves the SDK and its exports in a test file to hetu\'s files and refuses every other @hetu spelling, with a planted copy present', async () => {
    await plant('search', planted)
    const probe = 'search/test/planted-probe.test.ts'
    await claim(probe)
    const refused = ['@HETU/sdk', '@hetu\\sdk', '@hetu/sdk/', '@hetu/sdk?x', '@hetu./sdk', '@hetu /sdk', '@hetu/other']
    await writeFile(path.join(root, probe), `import { expect, it } from 'vitest'
import * as main from '@hetu/sdk'
import * as testing from '@hetu/sdk/testing'
import * as frame from '@hetu/sdk/frame'
it('takes hetu', () => {
  for (const loaded of [main, testing, frame]) expect(loaded).not.toHaveProperty('planted')
  expect(typeof main.definePlugin).toBe('function')
  expect(typeof testing.fakeCore).toBe('function')
  expect(frame).toHaveProperty('DRAG_PREFIX')
})
${refused.map(name => `it(${JSON.stringify(`refuses ${name}`)}, async () => { await expect(import(${JSON.stringify(name)})).rejects.toThrow('is refused') })`).join('\n')}
`)
    const run = spawnSync(process.execPath, [path.join(root, 'hetu', 'node_modules', 'vitest', 'vitest.mjs'), 'run', probe], { cwd: root, encoding: 'utf8' })
    expect(run.stdout + run.stderr).toContain(`${1 + refused.length} passed`)
    expect(run.status).toBe(0)
  }, 60_000)
})
