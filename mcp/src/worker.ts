import { definePlugin, Refused } from '@hetu/sdk'
import { respond } from './mcp.ts'

// mcp.handle: one MCP message an agent sent, which mcp-http-handler passes on as it came, answered as a status and a
// body the handler writes back. Every call for the agent goes on the handle call's own client, which carries the
// agent's label and never on ctx, which holds mcp's whole grant. A call naming no agent is refused, since it carries
// no pair and a tool would be judged on mcp's grant alone
export default definePlugin({
  start: ctx => ctx.provide('handle', (call, args) => {
    if (call.onBehalf === undefined) throw new Refused('invalid', 'mcp.handle')
    return respond(args, call.ctx)
  }),
})
