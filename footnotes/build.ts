import { checkManifest } from '../hetu/core/sdk/build/check-manifest.ts'
import { writeNotices } from '../notices.ts'
import { bundleFrame } from '../shared/bundle.ts'

// Builds the worker and the frame, then checks the manifest against what was built
const root = import.meta.dirname
const outputs = await bundleFrame(root, 'footnotes')
for (const output of outputs) {
  console.log(`${output.path}: ${output.bytes} bytes`)
}
// The licenses of the third-party packages the bundles hold, beside them
const licensed = await writeNotices(root, outputs)
if (licensed.length > 0) console.log(`dist/THIRD_PARTY_NOTICES.txt: ${licensed.join(', ')}`)
const problems = await checkManifest(root, { built: true })
for (const problem of problems) console.error(problem)
process.exitCode = problems.length === 0 ? 0 : 1
