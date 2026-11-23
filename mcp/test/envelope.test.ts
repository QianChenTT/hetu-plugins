import { describe, expect, it } from 'vitest'
import { respond } from '../src/mcp.ts'
import { type Answer, MAX_ANSWER_BYTES, resultAnswer } from '../src/rpc.ts'
import { answered, untouched } from './helpers.ts'

const error = (code: number, message: string, id?: string | number) => ({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), error: { code, message } })

describe('a message that is no JSON-RPC request', () => {
  it.each([
    ['text that is no JSON', '{"jsonrpc":"2.0",', error(-32700, 'Parse error')],
    ['an empty body', '', error(-32700, 'Parse error')],
    ['a batch, which MCP dropped', [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }], error(-32600, 'Invalid Request')],
    ['a string', '"tools/list"', error(-32600, 'Invalid Request')],
    ['null', 'null', error(-32600, 'Invalid Request')],
    ['a version other than 2.0', { jsonrpc: '1.0', id: 1, method: 'tools/list' }, error(-32600, 'Invalid Request', 1)],
    ['no version', { id: 'a', method: 'tools/list' }, error(-32600, 'Invalid Request', 'a')],
    ['a method that is no string', { jsonrpc: '2.0', id: 1, method: 7 }, error(-32600, 'Invalid Request', 1)],
    ['a null id, which MCP refuses', { jsonrpc: '2.0', id: null, method: 'tools/list' }, error(-32600, 'Invalid Request')],
    ['an id that is no integer', { jsonrpc: '2.0', id: 1.5, method: 'tools/list' }, error(-32600, 'Invalid Request')],
    ['an id that is an object', { jsonrpc: '2.0', id: { a: 1 }, method: 'tools/list' }, error(-32600, 'Invalid Request')],
    ['params as a list', { jsonrpc: '2.0', id: 2, method: 'tools/list', params: [1] }, error(-32600, 'Invalid Request', 2)],
    ['params as null', { jsonrpc: '2.0', id: 2, method: 'tools/list', params: null }, error(-32600, 'Invalid Request', 2)],
    ['a response, which a client never sends', { jsonrpc: '2.0', id: 3, result: {} }, error(-32600, 'Invalid Request', 3)],
  ])('answers %s 400 with the error and the id only when it could be read', (_name, body, expected) => {
    expect(answered(body)).toEqual({ status: 400, body: expected })
  })

  it.each([
    ['no object', 'body'],
    ['no body', { headers: {} }],
    ['a body that is no text', { body: 1, headers: {} }],
    ['no headers', { body: '{}' }],
    ['headers as a list', { body: '{}', headers: [] }],
    ['a header that is no text', { body: '{}', headers: { 'mcp-method': 1 } }],
  ])('answers a handle call with %s as a request it can\'t read', (_name, args) => {
    const answer = respond(args, untouched) as Answer
    expect({ status: answer.status, body: JSON.parse(answer.body as string) }).toEqual({ status: 400, body: error(-32600, 'Invalid Request') })
  })
})

describe('a notification', () => {
  it.each([
    'notifications/initialized',
    'notifications/cancelled',
    'notifications/roots/list_changed',
    'something/else',
  ])('answers %s 202 with no body, as a notification gets no answer', method => {
    expect(answered({ jsonrpc: '2.0', method, params: { requestId: 1 } })).toEqual({ status: 202, body: null })
    expect(answered({ jsonrpc: '2.0', method })).toEqual({ status: 202, body: null })
  })
})

describe('an answer', () => {
  it('is one line of JSON within the handler\'s cap, past which it answers an internal error with the id', () => {
    const fits = resultAnswer(4, { text: 'a\nb' })
    expect(fits).toEqual({ status: 200, body: '{"jsonrpc":"2.0","id":4,"result":{"text":"a\\nb"}}' })
    const over = resultAnswer(4, { text: 'é'.repeat(MAX_ANSWER_BYTES / 2) })
    expect(over.status).toBe(200)
    expect(JSON.parse(over.body as string)).toEqual(error(-32603, 'Internal error', 4))
  })
})
