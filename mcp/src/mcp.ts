import {
  type Answer, errorAnswer, HEADER_MISMATCH, INVALID_PARAMS, INVALID_REQUEST, isObject, METHOD_NOT_FOUND, parse, type Request,
  resultAnswer, UNSUPPORTED_VERSION,
} from './rpc.ts'

// The versions a request may name in its _meta, served with no handshake, newest first
const VERSIONS = Object.freeze(['2026-07-28', '2025-11-25'])
// The versions initialize agrees to: the one asked when it is among them, else the newest
const HANDSHAKE_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18'])

const SERVER = Object.freeze({ name: 'hetu', version: '0.1.0' })
const CAPABILITIES = Object.freeze({ tools: {} })
// The same for every client and changed only by a new mcp, so any cache may keep it for five minutes
const KEEP = Object.freeze({ ttlMs: 300000, cacheScope: 'public' })

const MCP_PREFIX = 'io.modelcontextprotocol/'
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities'
const SERVER_KEY = 'io.modelcontextprotocol/serverInfo'

// The handler's args: the body as the agent sent it and its mcp- headers, none over the pipe. A notification gets
// no answer, so its body is none. A request showing anything of 2026-07-28 is served alone as that version has it, any
// other as after the handshake of 2025-11-25. A header is checked against the body only when the door passed it,
// since the pipe passes none
export function respond(args: unknown): Answer {
  if (!isObject(args) || typeof args.body !== 'string' || !isObject(args.headers)) return errorAnswer(400, undefined, INVALID_REQUEST)
  if (!Object.values(args.headers).every(value => typeof value === 'string')) return errorAnswer(400, undefined, INVALID_REQUEST)
  const headers = args.headers as Record<string, string>
  const message = parse(args.body)
  if ('answer' in message) return message.answer
  if ('notification' in message) return { status: 202, body: null }
  const { request } = message
  if (headers['mcp-method'] !== undefined && headers['mcp-method'] !== request.method) return errorAnswer(400, request.id, HEADER_MISMATCH)
  const header = headers['mcp-protocol-version']
  return servedAlone(request, header) ? served(request, header) : handshaken(request)
}

// Anything of 2026-07-28: _meta that is no object or holds a key of MCP's, or a header naming a version the handshake
// never agrees to. A client of 2025-11-25 shows none of them
function servedAlone(request: Request, header: string | undefined): boolean {
  if (request.method === 'initialize') return false
  const meta = request.params._meta
  if (meta !== undefined && (!isObject(meta) || Object.keys(meta).some(key => key.startsWith(MCP_PREFIX)))) return true
  return header !== undefined && !HANDSHAKE_VERSIONS.includes(header)
}

// The version is checked before the capabilities, so a client of a later revision hears -32022, which keeps it from
// taking hetu for a server of the handshake
function served(request: Request, header: string | undefined): Answer {
  const meta = isObject(request.params._meta) ? request.params._meta : {}
  const version = meta[VERSION_KEY]
  if (typeof version !== 'string') return errorAnswer(400, request.id, INVALID_PARAMS)
  if (header !== undefined && header !== version) return errorAnswer(400, request.id, HEADER_MISMATCH)
  if (!VERSIONS.includes(version)) return errorAnswer(400, request.id, UNSUPPORTED_VERSION, { supported: VERSIONS, requested: version })
  if (!isObject(meta[CAPABILITIES_KEY])) return errorAnswer(400, request.id, INVALID_PARAMS)
  const complete = (result: Record<string, unknown>) => resultAnswer(request.id, { resultType: 'complete', ...result, _meta: { [SERVER_KEY]: SERVER } })
  if (request.method === 'server/discover') return complete({ supportedVersions: VERSIONS, capabilities: CAPABILITIES, ...KEEP })
  if (request.method === 'tools/list') return complete({ tools: [], ...KEEP })
  return errorAnswer(404, request.id, METHOD_NOT_FOUND)
}

// An error goes as 200, since a 404 told a client of 2025-11-25 over HTTP that its session ended. server/discover
// lacks the _meta it needs
function handshaken(request: Request): Answer {
  const { id, method, params } = request
  if (method === 'initialize') {
    const asked = params.protocolVersion
    if (typeof asked !== 'string') return errorAnswer(200, id, INVALID_PARAMS)
    const version = HANDSHAKE_VERSIONS.includes(asked) ? asked : HANDSHAKE_VERSIONS[0]
    return resultAnswer(id, { protocolVersion: version, capabilities: CAPABILITIES, serverInfo: SERVER })
  }
  if (method === 'ping') return resultAnswer(id, {})
  if (method === 'tools/list') return resultAnswer(id, { tools: [] })
  if (method === 'server/discover') return errorAnswer(400, id, INVALID_PARAMS)
  return errorAnswer(200, id, METHOD_NOT_FOUND)
}
