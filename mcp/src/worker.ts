import { definePlugin, Refused } from '@hetu/sdk'
import { respond } from './mcp.ts'

// door.handle: one MCP message an agent sent through hetu's door, passed on as it came, answered as a status and a
// body the door writes back. The core delivers it only to the plugin holding the role and only from the door's own
// process. Every call for the agent goes on the incoming call's own client, which carries the agent's label and never
// on ctx, which holds mcp's whole grant. A call naming no agent is refused, since it carries no pair and a tool would
// be judged on mcp's grant alone
export default definePlugin({
  start: ctx => ctx.provide('door.handle', (call, args) => {
    if (call.onBehalf === undefined) throw new Refused('invalid', 'door.handle')
    return respond(args, call.ctx)
  }),
})
