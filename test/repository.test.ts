import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.join(import.meta.dirname, '..')
const read = async (file: string) => (await readFile(path.join(root, file), 'utf8')).replaceAll('\r\n', '\n')

// Each plugin's folder, found as build.ts finds them: a folder at the root holding a hetu-plugin.json
async function plugins(): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'hetu' || entry.name.startsWith('.') || entry.name === 'node_modules') continue
    if ((await readdir(path.join(root, entry.name))).includes('hetu-plugin.json')) found.push(entry.name)
  }
  return found.sort()
}

describe('the repository', () => {
  // Installed as a dependency it runs nothing and pulls nothing: npm runs these scripts of a package it installs, and
  // never installs a dependency's dev dependencies
  it('declares no dependency, no install script and only the SDK by its file link as a dev dependency', async () => {
    const manifest = JSON.parse(await read('package.json')) as Record<string, unknown>
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
      expect(manifest[field], field).toBeUndefined()
    }
    expect(manifest.devDependencies).toEqual({ '@hetu/sdk': 'file:hetu/core/sdk' })
    const scripts = (manifest.scripts ?? {}) as Record<string, string>
    for (const name of ['preinstall', 'install', 'postinstall', 'prepare']) expect(scripts[name], name).toBeUndefined()
  })

  it('holds hetu as its one submodule, from GitHub', async () => {
    expect(await read('.gitmodules')).toBe('[submodule "hetu"]\n\tpath = hetu\n\turl = https://github.com/QianChenTT/hetu.git\n')
  })

  it('keeps line endings LF on every system', async () => {
    expect(await read('.gitattributes')).toBe('* text=auto eol=lf\n')
  })

  it('holds the file explorer, footnotes, hidden marks, images, links, mcp, note history, quick open and search as its plugins', async () => {
    expect(await plugins()).toEqual(['file-explorer', 'footnotes', 'hidden-marks', 'images', 'links', 'mcp', 'note-history', 'quick-open', 'search'])
  })

  it('names each plugin\'s folder as the plugin\'s id', async () => {
    for (const folder of await plugins()) {
      const declared = JSON.parse(await read(path.join(folder, 'hetu-plugin.json'))) as { id: unknown }
      expect(declared.id, folder).toBe(folder)
    }
  })

  // A folder left out of include is never typechecked, and tsc says nothing of an include that names no folder
  it('typechecks every plugin', async () => {
    const config = JSON.parse(await read('tsconfig.json')) as { include: string[] }
    for (const folder of await plugins()) expect(config.include, folder).toContain(folder)
  })

  it('holds one listing of every page for links and search, in shared/', async () => {
    for (const plugin of ['links', 'search']) {
      for (const file of await readdir(path.join(root, plugin, 'src'))) {
        if (file.endsWith('.ts')) expect(await read(`${plugin}/src/${file}`), `${plugin}/src/${file}`).not.toContain('function listAll')
      }
      expect(await read(`${plugin}/src/worker.ts`), plugin).toContain("from '../../shared/listing.ts'")
    }
  })
})
