import { definePlugin } from '@hetu/sdk'
import { Committer } from './committer.ts'

// Commits the human's edits to hetu's history. Held is always false until the lock step wires it to lock.held
export default definePlugin({
  start: ctx => new Committer(ctx).start(),
})
