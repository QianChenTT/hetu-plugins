import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { pack, packedFiles, pluginFolders, zip } from '../pack.ts'

const root = path.join(import.meta.dirname, '..')
const made: string[] = []

afterEach(async () => {
  for (const folder of made.splice(0)) await rm(folder, { recursive: true, force: true })
})

async function tree(files: Record<string, string>): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'hetu-plugins-pack-'))
  made.push(folder)
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await writeFile(path.join(folder, name), text)
  }
  return folder
}

type Entry = { name: string, method: number, flags: number, data: Buffer }

// Every entry by the central directory, each checked against its local header and its CRC
function unzip(bytes: Buffer): Entry[] {
  const end = bytes.length - 22
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50)
  const count = bytes.readUInt16LE(end + 10)
  let at = bytes.readUInt32LE(end + 16)
  const entries: Entry[] = []
  for (let i = 0; i < count; i++) {
    expect(bytes.readUInt32LE(at)).toBe(0x02014b50)
    const flags = bytes.readUInt16LE(at + 8)
    const method = bytes.readUInt16LE(at + 10)
    const crc = bytes.readUInt32LE(at + 16)
    const packed = bytes.readUInt32LE(at + 20)
    const size = bytes.readUInt32LE(at + 24)
    const nameLength = bytes.readUInt16LE(at + 28)
    const extra = bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
    const local = bytes.readUInt32LE(at + 42)
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    expect(bytes.readUInt32LE(local)).toBe(0x04034b50)
    expect(bytes.subarray(local + 30, local + 30 + nameLength).toString('utf8')).toBe(name)
    const start = local + 30 + nameLength + bytes.readUInt16LE(local + 28)
    const raw = bytes.subarray(start, start + packed)
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw)
    expect(data.length, name).toBe(size)
    expect(crc32(data) >>> 0, name).toBe(crc)
    entries.push({ name, method, flags, data })
    at += 46 + nameLength + extra
  }
  return entries
}

describe('the pack', () => {
  it('finds the plugin folders the build finds, by their hetu-plugin.json', async () => {
    const folder = await tree({
      'one/hetu-plugin.json': '{"id":"one"}',
      'two/hetu-plugin.json': '{"id":"two"}',
      'notes/readme.md': 'no manifest',
      'hetu/hetu-plugin.json': '{"id":"hetu"}',
      'node_modules/hetu-plugin.json': '{}',
      '.hidden/hetu-plugin.json': '{"id":"hidden"}',
      'stray.txt': 'a file at the root',
    })
    expect(await pluginFolders(folder)).toEqual(['one', 'two'])
  })

  // Each folder at the root holding a hetu-plugin.json, hetu's own left out, whichever plugins the repository holds. A dot
  // folder is another test's, there for a moment
  it('finds this repository\'s plugins', async () => {
    const folders = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name)
    const held = await Promise.all(folders.map(async name => (await readdir(path.join(root, name))).includes('hetu-plugin.json')))
    const plugins = folders.filter((name, i) => held[i] && name !== 'hetu').sort()
    expect(plugins.length).toBeGreaterThan(0)
    expect(await pluginFolders(root)).toEqual(plugins)
  })

  it('takes a plugin\'s manifest and what is in its dist and nothing else, under the folder\'s name', async () => {
    const folder = await tree({
      'one/hetu-plugin.json': '{"id":"one"}',
      'one/dist/worker.js': 'worker',
      'one/dist/views/view.html': '<p>view</p>',
      'one/src/worker.ts': 'source',
      'one/test/worker.test.ts': 'test',
      'one/README.md': 'readme',
      'one/build.ts': 'build',
      'one/stray.txt': 'left here',
    })
    const files = await packedFiles(folder, 'one')
    expect(files.map(file => file.name)).toEqual(['one/dist/views/view.html', 'one/dist/worker.js', 'one/hetu-plugin.json'])
    expect(files.map(file => file.data.toString('utf8'))).toEqual(['<p>view</p>', 'worker', '{"id":"one"}'])
  })

  it('refuses a plugin with no dist or an empty one, which was never built', async () => {
    const folder = await tree({ 'one/hetu-plugin.json': '{"id":"one"}', 'one/src/worker.ts': 'source' })
    await expect(packedFiles(folder, 'one')).rejects.toThrow('one has no dist')
    await mkdir(path.join(folder, 'one', 'dist'))
    await expect(packedFiles(folder, 'one')).rejects.toThrow('one has no dist')
  })

  it('names the folder of a manifest that is no JSON', async () => {
    const folder = await tree({ 'one/hetu-plugin.json': '{"id":', 'one/dist/worker.js': 'worker' })
    await expect(packedFiles(folder, 'one')).rejects.toThrow('one/hetu-plugin.json is not JSON')
  })

  it('refuses a plugin whose folder is not named by its id', async () => {
    const folder = await tree({ 'one/hetu-plugin.json': '{"id":"other"}', 'one/dist/worker.js': 'worker' })
    await expect(packedFiles(folder, 'one')).rejects.toThrow('one holds the plugin other')
  })

  // A junction on Windows, which needs no right to make links. A link to the folder elsewhere
  it('refuses a link in a dist', async () => {
    const folder = await tree({ 'one/hetu-plugin.json': '{"id":"one"}', 'one/dist/worker.js': 'worker', 'elsewhere/secret.txt': 'outside' })
    await symlink(path.join(folder, 'elsewhere'), path.join(folder, 'one', 'dist', 'linked'), 'junction')
    await expect(packedFiles(folder, 'one')).rejects.toThrow('one/dist/linked is not a plain file or folder')
  })

  it('refuses a dist that is itself a link, never packing what it leads to', async () => {
    const folder = await tree({ 'one/hetu-plugin.json': '{"id":"one"}', 'elsewhere/worker.js': 'outside' })
    await symlink(path.join(folder, 'elsewhere'), path.join(folder, 'one', 'dist'), 'junction')
    await expect(packedFiles(folder, 'one')).rejects.toThrow('one/dist is not a plain folder')
  })

  it('zips each file deflated under its UTF-8 name, the same bytes for the same files', () => {
    const files = [
      { name: 'one/dist/worker.js', data: Buffer.from('x'.repeat(1000)) },
      { name: 'one/hetu-plugin.json', data: Buffer.from('{"id":"one","name":"\u00e9"}') },
      { name: 'one/dist/empty.js', data: Buffer.alloc(0) },
    ]
    const bytes = zip(files)
    expect(zip(files).equals(bytes)).toBe(true)
    const entries = unzip(bytes)
    expect(entries.map(entry => entry.name)).toEqual(files.map(file => file.name))
    expect(entries.map(entry => entry.data.toString('utf8'))).toEqual(files.map(file => file.data.toString('utf8')))
    expect(entries.every(entry => entry.method === 8 && (entry.flags & 0x0800) !== 0)).toBe(true)
    expect(bytes.length).toBeLessThan(1000)
  })

  // A root of two plugins whose build.ts writes each plugin's worker, one plugin's build writing nothing when skip names it
  const BUILD = `import { mkdirSync, writeFileSync } from 'node:fs'
const skip = process.env.HETU_PACK_TEST_SKIP
for (const id of ['one', 'two']) {
  if (id === skip) continue
  mkdirSync(id + '/dist', { recursive: true })
  writeFileSync(id + '/dist/worker.js', 'built ' + id)
}
`
  const plugins = () => tree({
    'build.ts': BUILD,
    'one/hetu-plugin.json': '{"id":"one"}',
    'one/dist/stale.js': 'left by an earlier build',
    'one/stray.txt': 'left in the folder',
    'two/hetu-plugin.json': '{"id":"two"}',
  })

  it('builds every plugin from an empty dist and zips each one\'s manifest and dist to release/ beside its SHA256SUMS', async () => {
    const folder = await plugins()
    const written = await pack(folder, 'hetu-plugins-v1.0.0')
    expect(written.file).toBe(path.join(folder, 'release', 'hetu-plugins-v1.0.0.zip'))
    const entries = unzip(await readFile(written.file))
    expect(entries.map(entry => [entry.name, entry.data.toString('utf8')])).toEqual([
      ['one/dist/worker.js', 'built one'],
      ['one/hetu-plugin.json', '{"id":"one"}'],
      ['two/dist/worker.js', 'built two'],
      ['two/hetu-plugin.json', '{"id":"two"}'],
    ])
    const sums = await readFile(path.join(folder, 'release', 'SHA256SUMS'), 'utf8')
    expect(sums).toBe(`${createHash('sha256').update(await readFile(written.file)).digest('hex')}  hetu-plugins-v1.0.0.zip\n`)
    expect(written.sha256).toBe(sums.slice(0, 64))
  })

  it('refuses when a plugin\'s build wrote nothing and leaves no zip of that name or sums, earlier ones taken away', async () => {
    const folder = await plugins()
    await mkdir(path.join(folder, 'release'))
    await writeFile(path.join(folder, 'release', 'hetu-plugins.zip'), 'an earlier zip')
    await writeFile(path.join(folder, 'release', 'SHA256SUMS'), 'earlier sums')
    process.env.HETU_PACK_TEST_SKIP = 'two'
    try {
      await expect(pack(folder, 'hetu-plugins')).rejects.toThrow('two has no dist')
    } finally {
      delete process.env.HETU_PACK_TEST_SKIP
    }
    await expect(readFile(path.join(folder, 'release', 'hetu-plugins.zip'))).rejects.toThrow('ENOENT')
    await expect(readFile(path.join(folder, 'release', 'SHA256SUMS'))).rejects.toThrow('ENOENT')
  })

  it('refuses a failed build', async () => {
    const folder = await tree({ 'build.ts': 'process.exitCode = 1\n', 'one/hetu-plugin.json': '{"id":"one"}' })
    await expect(pack(folder, 'hetu-plugins')).rejects.toThrow('the build failed')
  })

  it('refuses a zip name that is no plain file name', async () => {
    const folder = await plugins()
    for (const name of ['../out', 'a/b', '', '.hidden', 'a b']) await expect(pack(folder, name), name).rejects.toThrow('is not a zip name')
  })

  it('keeps release/ out of git', async () => {
    expect((await readFile(path.join(root, '.gitignore'), 'utf8')).split(/\r?\n/)).toContain('release/')
  })
})
