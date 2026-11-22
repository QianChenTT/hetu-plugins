import { definePlugin } from '@hetu/sdk'
import { Committer } from './committer.ts'
import { Viewer } from './viewer.ts'

// Commits the human's edits to hetu's history and shows a note's past. Held is always false until the lock step wires
// it to lock.held. The view's handlers go before the committer's start, so events held for start reach them
export default definePlugin({
  start: async ctx => {
    const committer = new Committer(ctx)
    await new Viewer(ctx, committer).start()
    await committer.start()
  },
})
