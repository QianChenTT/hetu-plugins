// One JSON-RPC 2.0 message as MCP sends it, read by hand with the answer mcp-http-handler passes back: a status it
// takes and a body of one line of JSON or none

export type Status = 200 | 202 | 400 | 404
export type Answer = { status: Status, body: string | null }
export type Id = string | number

export const PARSE_ERROR = -32700
export const INVALID_REQUEST = -32600
export const METHOD_NOT_FOUND = -32601
export const INVALID_PARAMS = -32602
export const INTERNAL_ERROR = -32603
// MCP's own, from 2026-07-28
export const HEADER_MISMATCH = -32020
export const UNSUPPORTED_VERSION = -32022

const MESSAGES: Readonly<Record<number, string>> = Object.freeze({
  [PARSE_ERROR]: 'Parse error',
  [INVALID_REQUEST]: 'Invalid Request',
  [METHOD_NOT_FOUND]: 'Method not found',
  [INVALID_PARAMS]: 'Invalid params',
  [INTERNAL_ERROR]: 'Internal error',
  [HEADER_MISMATCH]: 'Header mismatch',
  [UNSUPPORTED_VERSION]: 'Unsupported protocol version',
})

// The handler's cap on an answer's body in bytes, past which it answers 502 for the whole call
export const MAX_ANSWER_BYTES = 4 * 1024 * 1024

export type Request = { id: Id, method: string, params: Record<string, unknown> }
export type Message = { request: Request } | { notification: string } | { answer: Answer }

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const utf8 = new TextEncoder()

// JSON.stringify writes a newline in a string as \n, so the body is always one line, as the pipe needs
function written(status: Status, message: Record<string, unknown>): string | null {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message })
  return utf8.encode(body).byteLength <= MAX_ANSWER_BYTES ? body : null
}

// An error with the id of the request when it could be read and with none when it couldn't
export function errorAnswer(status: Status, id: Id | undefined, code: number, data?: unknown): Answer {
  const error = { code, message: MESSAGES[code], ...(data === undefined ? {} : { data }) }
  const body = written(status, { ...(id === undefined ? {} : { id }), error })
  return body === null ? errorAnswer(status, id, INTERNAL_ERROR) : { status, body }
}

// A result past the cap answers instead the one given for that, or an internal error, since no part of it can go
export function resultAnswer(id: Id, result: Record<string, unknown>, tooLarge?: Record<string, unknown>): Answer {
  const body = written(200, { id, result })
  if (body !== null) return { status: 200, body }
  return tooLarge === undefined ? errorAnswer(200, id, INTERNAL_ERROR) : resultAnswer(id, tooLarge)
}

// MCP takes one message to a body and no batch. An id is a string or an integer and never null, params an object
export function parse(body: string): Message {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    return { answer: errorAnswer(400, undefined, PARSE_ERROR) }
  }
  if (!isObject(value)) return { answer: errorAnswer(400, undefined, INVALID_REQUEST) }
  const { jsonrpc, id, method, params } = value
  const idRead = typeof id === 'string' || (typeof id === 'number' && Number.isSafeInteger(id))
  if (jsonrpc !== '2.0' || typeof method !== 'string' || (id !== undefined && !idRead) || (params !== undefined && !isObject(params))) {
    return { answer: errorAnswer(400, idRead ? id : undefined, INVALID_REQUEST) }
  }
  if (id === undefined) return { notification: method }
  return { request: { id, method, params: params ?? {} } }
}
