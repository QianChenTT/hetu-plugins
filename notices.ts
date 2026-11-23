import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { bundledPackages, NOTICES_FILE, noticesText } from './hetu/core/build/notices.ts'

// Writes dist/THIRD_PARTY_NOTICES.txt for a plugin whose bundles hold a third-party package, from the inputs its build
// read, so the license of each travels in the release zip with the plugin's folder. The bundles keep no license comments
export async function writeNotices(root: string, outputs: readonly { inputs: readonly string[] }[]): Promise<string[]> {
  const inputs = Object.fromEntries(outputs.flatMap(output => output.inputs).map(input => [input, { bytes: 0, imports: [] }]))
  const packages = await bundledPackages([{ metafile: { inputs, outputs: {} }, from: root }])
  if (packages.length > 0) await writeFile(path.join(root, 'dist', NOTICES_FILE), noticesText(packages))
  return packages.map(each => each.name)
}
