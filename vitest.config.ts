import { readFileSync } from 'node:fs'
import path from 'node:path'

// The packages hidden-marks and links bundle, taken from hetu's own install as its lock pins them, as tsconfig.json's paths
// map them for the typecheck and the build
const fromHetu = ['@codemirror/language', '@codemirror/state', '@lezer/common', '@lezer/markdown']
const packages = fromHetu.map(name => ({ find: name, replacement: path.join(import.meta.dirname, 'hetu', 'node_modules', name, 'dist', 'index.js') }))

// The SDK and each subpath its package.json exports, each to its file in hetu's copy, so a test file keeps the name and
// no node_modules copy is ever loaded. The names are matched whole, so @hetu/sdk never takes @hetu/sdk/testing's place
const sdkFolder = path.join(import.meta.dirname, 'hetu', 'core', 'sdk')
const exported = (JSON.parse(readFileSync(path.join(sdkFolder, 'package.json'), 'utf8')) as { exports: Record<string, string> }).exports
const sdk = Object.entries(exported).map(([subpath, file]) => ({
  find: new RegExp(`^${`@hetu/sdk${subpath.slice(1)}`.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`),
  replacement: path.join(sdkFolder, file),
}))

// Every other spelling of an @hetu name (case, a backslash, dots or spaces before the slash, a trailing slash or query)
// goes to a file that throws, so none reaches a node_modules copy. It comes after the exact names above
const refused = { find: /^@hetu[. ]*[\\/][\s\S]*$/i, replacement: path.join(import.meta.dirname, 'test', 'refuse-hetu-name.ts') }

// A plain object, since vitest is hetu's and nothing at the root resolves vitest/config. hetu's own tests are its own
export default {
  resolve: { alias: [...sdk, refused, ...packages] },
  test: { include: ['test/**/*.test.ts', '*/test/**/*.test.ts'], exclude: ['hetu/**', '**/node_modules/**'] },
}
