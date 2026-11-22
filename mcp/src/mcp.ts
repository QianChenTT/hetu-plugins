import { type Answer, errorAnswer, INVALID_REQUEST, isObject, METHOD_NOT_FOUND, parse } from './rpc.ts'

// The handler's args: the body as the agent sent it and its mcp- headers, none over the pipe. A notification gets
// no answer, so its body is none
export function respond(args: unknown): Answer {
  if (!isObject(args) || typeof args.body !== 'string' || !isObject(args.headers)) return errorAnswer(400, undefined, INVALID_REQUEST)
  if (!Object.values(args.headers).every(value => typeof value === 'string')) return errorAnswer(400, undefined, INVALID_REQUEST)
  const message = parse(args.body)
  if ('answer' in message) return message.answer
  if ('notification' in message) return { status: 202, body: null }
  return errorAnswer(404, message.request.id, METHOD_NOT_FOUND)
}
