import { checkManifest } from '@hetu/sdk/check-manifest'
import { writeNotices } from '../notices.ts'
import { bundle } from './bundle.ts'

const root = import.meta.dirname
const outputs = await bundle(root)
for (const output of outputs) {
  console.log(`${output.path}: ${output.bytes} bytes`)
}
// The licenses of the third-party packages the bundles hold, beside them
const licensed = await writeNotices(root, outputs)
if (licensed.length > 0) console.log(`dist/THIRD_PARTY_NOTICES.txt: ${licensed.join(', ')}`)
const problems = await checkManifest(root, { built: true })
for (const problem of problems) console.error(problem)
process.exitCode = problems.length === 0 ? 0 : 1
