import { definePlugin } from '@hetu/sdk'
import { respond } from './mcp.ts'

// mcp.handle: one MCP message an agent sent, which mcp-http-handler passes on as it came, answered as a status and a
// body the handler writes back
export default definePlugin({
  start: ctx => ctx.provide('handle', (_call, args) => respond(args)),
})
