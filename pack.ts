import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'

// The release zip: every plugin built from an empty dist, then one zip holding each plugin's folder with its
// hetu-plugin.json and its dist/ alone, at release/<name>.zip. `node pack.ts [name]`, hetu-plugins by default

export type Packed = { name: string, data: Buffer }

// The folders the build builds: one at the root holding a hetu-plugin.json, hetu, node_modules and dot folders left out
export async function pluginFolders(root: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'hetu' || entry.name.startsWith('.') || entry.name === 'node_modules') continue
    if ((await readdir(path.join(root, entry.name))).includes('hetu-plugin.json')) found.push(entry.name)
  }
  return found.sort()
}

// Each file under a folder by its path from root with / between names, sorted. A link or any other entry that is no
// plain file or folder is refused
async function filesUnder(root: string, relative: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const name = `${relative}/${entry.name}`
    if (entry.isDirectory()) files.push(...await filesUnder(root, name))
    else if (entry.isFile()) files.push(name)
    else throw new Error(`${name} is not a plain file or folder`)
  }
  return files.sort()
}

// A plugin's manifest and its dist, named under its folder. The folder must be named by the manifest's id and its dist
// must hold something, so a plugin never built is refused rather than shipped without its code
export async function packedFiles(root: string, folder: string): Promise<Packed[]> {
  const manifest = await readFile(path.join(root, folder, 'hetu-plugin.json'))
  let parsed: unknown
  try {
    parsed = JSON.parse(manifest.toString('utf8'))
  } catch (error) {
    throw new Error(`${folder}/hetu-plugin.json is not JSON: ${(error as Error).message}`)
  }
  const id = typeof parsed === 'object' && parsed !== null ? (parsed as { id?: unknown }).id : undefined
  if (id !== folder) throw new Error(`${folder} holds the plugin ${String(id)}, not one named by its folder`)
  // dist itself is looked at without following it, as filesUnder looks at each entry inside it
  const found = await lstat(path.join(root, folder, 'dist')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (found !== null && !found.isDirectory()) throw new Error(`${folder}/dist is not a plain folder`)
  const dist = found === null ? [] : await filesUnder(root, `${folder}/dist`)
  if (dist.length === 0) throw new Error(`${folder} has no dist, so it was never built`)
  const files = await Promise.all(dist.map(async name => ({ name, data: await readFile(path.join(root, name)) })))
  return [...files, { name: `${folder}/hetu-plugin.json`, data: manifest }]
}

// 1980-01-01 00:00 in DOS time for every entry, so the same files always make the same zip
const DOS_TIME = 0
const DOS_DATE = (1 << 5) | 1
const UTF8_NAMES = 0x0800
const DEFLATE = 8

// A plain zip of the files in order, each deflated, with no zip64, comments or extra fields
export function zip(files: readonly { name: string, data: Uint8Array }[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const packed = deflateRawSync(file.data, { level: 9 })
    const crc = crc32(file.data) >>> 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(UTF8_NAMES, 6)
    local.writeUInt16LE(DEFLATE, 8)
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(file.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE((3 << 8) | 20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(UTF8_NAMES, 8)
    header.writeUInt16LE(DEFLATE, 10)
    header.writeUInt16LE(DOS_TIME, 12)
    header.writeUInt16LE(DOS_DATE, 14)
    header.writeUInt32LE(crc, 16)
    header.writeUInt32LE(packed.length, 20)
    header.writeUInt32LE(file.data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt32LE((0o100644 << 16) >>> 0, 38)
    header.writeUInt32LE(offset, 42)
    parts.push(local, name, packed)
    central.push(header, name)
    offset += local.length + name.length + packed.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, end])
}

// Every plugin under root built by root's build.ts from an empty dist, so a file an earlier build left there never
// ships, then the zip at root/release/<name>.zip with release/SHA256SUMS beside it in sha256sum's format. A zip of
// that name and the sums from an earlier run are taken away first, so either is there only when every plugin packed
export async function pack(root: string, name: string): Promise<{ file: string, folders: string[], files: number, bytes: number, sha256: string }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`${name} is not a zip name of letters, digits, dots, dashes and underscores`)
  const file = path.join(root, 'release', `${name}.zip`)
  const sums = path.join(root, 'release', 'SHA256SUMS')
  await rm(file, { force: true })
  await rm(sums, { force: true })
  const folders = await pluginFolders(root)
  for (const folder of folders) await rm(path.join(root, folder, 'dist'), { recursive: true, force: true })
  const built = spawnSync(process.execPath, [path.join(root, 'build.ts')], { cwd: root, stdio: 'inherit' })
  if (built.status !== 0) throw new Error(`the build failed with ${built.status ?? built.signal}`)
  const files = (await Promise.all(folders.map(folder => packedFiles(root, folder)))).flat()
  const bytes = zip(files)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, bytes)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  await writeFile(sums, `${sha256}  ${name}.zip\n`)
  return { file, folders, files: files.length, bytes: bytes.length, sha256 }
}

if (import.meta.main) {
  const name = process.argv[2] ?? 'hetu-plugins'
  const written = await pack(import.meta.dirname, name)
  console.log(`release/${name}.zip: ${written.folders.join(', ')}, ${written.files} files, ${written.bytes} bytes, sha256 ${written.sha256}`)
}
