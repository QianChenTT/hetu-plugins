import path from 'node:path'

// The packages hidden-marks and links bundle, taken from hetu's own install as its lock pins them, as tsconfig.json's paths
// map them for the typecheck and the build
const fromHetu = ['@codemirror/language', '@codemirror/state', '@lezer/common', '@lezer/markdown']
const alias = Object.fromEntries(fromHetu.map(name => [name, path.join(import.meta.dirname, 'hetu', 'node_modules', name, 'dist', 'index.js')]))

// A plain object, since vitest is hetu's and nothing at the root resolves vitest/config. hetu's own tests are its own
export default {
  resolve: { alias },
  test: { include: ['test/**/*.test.ts', '*/test/**/*.test.ts'], exclude: ['hetu/**', '**/node_modules/**'] },
}
