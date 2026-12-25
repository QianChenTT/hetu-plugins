import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAX_ANSWER_BYTES } from '../src/rpc.ts'
import { agentClient, COMMIT, type Commit } from './fakes.ts'
import { answered, answeredFor } from './helpers.ts'

const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
const serverInfo = { 'io.modelcontextprotocol/serverInfo': { name: 'hetu', version: '0.1.0' } }
const call = (name: unknown, args?: unknown, id = 1) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, ...(args === undefined ? {} : { arguments: args }), _meta: meta } })
const version = (n: number) => n.toString(16).padStart(64, '0')
const last: Commit = { commit: COMMIT, author: 'claude-code#1731000000000', committer: 'mcp-http-handler', date: '2026-11-20T10:00:00Z', message: 'write_note a.md' }

// The tool's data as the agent reads it, from the one text block, or the error text
async function tool(agent: ReturnType<typeof agentClient>, name: unknown, args?: unknown): Promise<{ data?: unknown, error?: string }> {
  const { status, body } = await answeredFor(agent.client, call(name, args))
  expect(status).toBe(200)
  const result = (body as { result: { resultType: string, content: { type: string, text: string }[], isError: boolean, _meta: unknown } }).result
  expect(result.resultType).toBe('complete')
  expect(result._meta).toEqual(serverInfo)
  expect(result.content).toHaveLength(1)
  expect(result.content[0].type).toBe('text')
  return result.isError ? { error: result.content[0].text } : { data: JSON.parse(result.content[0].text) }
}

describe('the tools mcp lists', () => {
  it('are the ones written in mcp, as the snapshot holds them, in both eras', async () => {
    const snapshot = JSON.parse(await readFile(path.join(import.meta.dirname, 'tools-list.json'), 'utf8')) as unknown
    const modern = answered({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta } })
    expect(modern).toEqual({ status: 200, body: { jsonrpc: '2.0', id: 1, result: { resultType: 'complete', tools: snapshot, _meta: serverInfo, ttlMs: 300000, cacheScope: 'public' } } })
    expect(answered({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).toEqual({ status: 200, body: { jsonrpc: '2.0', id: 2, result: { tools: snapshot } } })
  })

  // A cursor only ever comes from a page that gave one while the single page gives none
  it('answers a cursor 400 as invalid params', () => {
    const asked = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { cursor: 'x', _meta: meta } }
    expect(answered(asked)).toEqual({ status: 400, body: { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Invalid params' } } })
  })
})

describe('read_note', () => {
  it('reads the note and names the last change history recorded for it, both on the agent\'s client', async () => {
    const agent = agentClient({ 'a.md': 'one\ntwo' }, { log: [last, { ...last, author: 'hetu' }] })
    expect(await tool(agent, 'read_note', { path: 'a.md' })).toEqual({
      data: { path: 'a.md', version: version(1), text: 'one\ntwo', last_recorded_change: { outcome: 'found', author: last.author, date: last.date, message: last.message } },
    })
    expect(agent.made).toEqual([
      { action: 'luoshu.read', args: { path: 'a.md' } },
      { action: 'history.log', args: { path: 'a.md', limit: 1 } },
    ])
  })

  it.each([
    ['none when history holds no commit for it', {}, { outcome: 'none' }],
    ['not read when the agent may not read history', { refuse: { 'history.log': 'not-granted' } }, { outcome: 'not read', reason: 'not-granted' }],
    ['not read when the history call broke', { throws: 'history.log' }, { outcome: 'not read', reason: 'failed' }],
  ])('gives the note and says the last change is %s', async (_name, options, change) => {
    const agent = agentClient({ 'a.md': 'x' }, options)
    expect(await tool(agent, 'read_note', { path: 'a.md' })).toEqual({ data: { path: 'a.md', version: version(1), text: 'x', last_recorded_change: change } })
  })

  // The answer goes back as JSON within the handler's 4 MiB, with the text a second time escaped
  it('answers a note too large to send back as a tool error', async () => {
    const agent = agentClient({ 'a.md': 'é'.repeat(MAX_ANSWER_BYTES / 2) })
    expect(await tool(agent, 'read_note', { path: 'a.md' })).toEqual({ error: 'Too large: the answer would pass the 4 MiB hetu can send back' })
  })

  it.each([
    ['not-granted', 'Refused: not-granted. This agent holds no grant for that in hetu. request_access asks the human for one'],
    ['invalid', 'Refused: invalid. hetu refused the path or an argument'],
    ['throttled', 'Refused: throttled'],
  ])('answers a read refused %s as a tool error', async (code, text) => {
    const agent = agentClient({ 'a.md': 'x' }, { refuse: { 'luoshu.read': code } })
    expect(await tool(agent, 'read_note', { path: 'a.md' })).toEqual({ error: text })
    expect(agent.made.map(made => made.action)).toEqual(['luoshu.read'])
  })

  it('answers a note that isn\'t there as a tool error', async () => {
    expect(await tool(agentClient(), 'read_note', { path: 'b.md' })).toEqual({ error: 'Refused: not-found. No note has that path' })
  })

  it('answers a call that broke as a tool error, never a throw', async () => {
    expect(await tool(agentClient({ 'a.md': 'x' }, { throws: 'luoshu.read' }), 'read_note', { path: 'a.md' })).toEqual({ error: 'Failed: hetu could not finish the call' })
  })
})

describe('list_notes', () => {
  it('passes the folder and the page on and gives the paths and next', async () => {
    const agent = agentClient({ 'b.md': 'x', 'a.md': 'y' })
    expect(await tool(agent, 'list_notes', { folder: 'f', after: 'e.md' })).toEqual({ data: { paths: ['a.md', 'b.md'], next: null } })
    expect(await tool(agent, 'list_notes', {})).toEqual({ data: { paths: ['a.md', 'b.md'], next: null } })
    expect(agent.made).toEqual([{ action: 'luoshu.list', args: { folder: 'f', after: 'e.md' } }, { action: 'luoshu.list', args: {} }])
  })
})

describe('write_note', () => {
  it('writes over the version read and then commits the note to history, both on the agent\'s client', async () => {
    const agent = agentClient({ 'a.md': 'x' })
    expect(await tool(agent, 'write_note', { path: 'a.md', text: 'y', base_version: version(1) })).toEqual({ data: { path: 'a.md', version: version(100), commit: { outcome: 'recorded', commit: COMMIT } } })
    expect(agent.made).toEqual([
      { action: 'luoshu.write', args: { path: 'a.md', text: 'y', baseVersion: version(1) } },
      { action: 'history.commit', args: { paths: ['a.md'], message: 'write_note a.md' } },
    ])
    expect(agent.held.get('a.md')?.text).toBe('y')
  })

  it('creates a note with no base version', async () => {
    const agent = agentClient()
    expect(await tool(agent, 'write_note', { path: 'n/b.md', text: '' })).toMatchObject({ data: { path: 'n/b.md', commit: { outcome: 'recorded', commit: COMMIT } } })
    expect(agent.made[0]).toEqual({ action: 'luoshu.write', args: { path: 'n/b.md', text: '' } })
  })

  it('answers a write over a newer version stale and commits nothing', async () => {
    const agent = agentClient({ 'a.md': 'x' })
    expect(await tool(agent, 'write_note', { path: 'a.md', text: 'y', base_version: version(9) })).toEqual({
      error: 'Refused: stale. The note changed since base_version or exists while it was left out. Read it again and write with its version',
    })
    expect(agent.made.map(made => made.action)).toEqual(['luoshu.write'])
  })

  it.each([
    ['nothing to record when history held the note as written', { commit: null }, { outcome: 'nothing to record' }],
    ['not recorded when the commit is refused', { refuse: { 'history.commit': 'not-granted' } }, { outcome: 'not recorded', reason: 'not-granted' }],
    ['not recorded when the commit call broke', { throws: 'history.commit' }, { outcome: 'not recorded', reason: 'failed' }],
  ])('keeps the write as it landed and says the commit is %s', async (_name, options, commit) => {
    const agent = agentClient({ 'a.md': 'x' }, options)
    expect(await tool(agent, 'write_note', { path: 'a.md', text: 'y', base_version: version(1) })).toEqual({ data: { path: 'a.md', version: version(100), commit } })
    expect(agent.held.get('a.md')?.text).toBe('y')
  })
})

// What the tool asks of the lock. That the lease holds for the agent's own chain and its pair is in leases.test.ts, on the
// SDK's fake core
describe('lease_notes and release_notes', () => {
  it.each([
    [{}, 10],
    [{ minutes: 3 }, 3],
    [{ minutes: 30 }, 30],
    [{ minutes: 45 }, 30],
    [{ minutes: 10 ** 12 }, 30],
    [{ minutes: 10 ** 16 }, 30],
    [{ minutes: 1e300 }, 30],
  ])('asks lock.set on the agent\'s client for %j as %i minutes', async (minutes, asked) => {
    const agent = agentClient()
    expect(await tool(agent, 'lease_notes', { paths: ['a.md', 'b.md'], ...minutes })).toMatchObject({ data: { lease: 'granted', paths: ['a.md', 'b.md'], minutes: asked } })
    expect(agent.made).toEqual([{ action: 'lock.set', args: { paths: ['a.md', 'b.md'], ms: asked * 60_000 } }])
  })

  // hetu's grants read * alone as a pattern, so every other character names itself
  it('leases a name holding ? [ ] { } as it is', async () => {
    const agent = agentClient()
    const paths = ['a?.md', 'a[1].md', '{a,b}.md']
    expect(await tool(agent, 'lease_notes', { paths })).toMatchObject({ data: { lease: 'granted', paths } })
    expect(agent.made).toEqual([{ action: 'lock.set', args: { paths, ms: 10 * 60_000 } }])
  })

  it('releases through lock.clear on the agent\'s client', async () => {
    const agent = agentClient()
    expect(await tool(agent, 'release_notes', { paths: ['a.md'] })).toEqual({ data: { lease: 'released', paths: ['a.md'] } })
    expect(agent.made).toEqual([{ action: 'lock.clear', args: { paths: ['a.md'] } }])
  })
})

describe('note_history', () => {
  it('gives the commits history.log gives, with the limit when one is named', async () => {
    const agent = agentClient({}, { log: [last, last, last] })
    expect(await tool(agent, 'note_history', { path: 'a.md', limit: 2 })).toEqual({ data: { commits: [last, last] } })
    expect(await tool(agent, 'note_history', { path: 'a.md' })).toEqual({ data: { commits: [last, last, last] } })
    expect(agent.made).toEqual([{ action: 'history.log', args: { path: 'a.md', limit: 2 } }, { action: 'history.log', args: { path: 'a.md' } }])
  })
})

const NOT_EXACT = 'paths must be notes\' exact paths, with no * and no / at the end'

describe('a tool\'s arguments', () => {
  it.each([
    ['read_note', {}, 'path is required'],
    ['read_note', { path: 1 }, 'path must be a string'],
    ['read_note', { path: null }, 'path must be a string'],
    ['read_note', { path: 'a.md', mode: 'x' }, 'unknown argument "mode"'],
    ['write_note', { path: 'a.md' }, 'text is required'],
    ['note_history', { path: 'a.md', limit: 0 }, 'limit must be an integer from 1 to 200'],
    ['note_history', { path: 'a.md', limit: 201 }, 'limit must be an integer from 1 to 200'],
    ['note_history', { path: 'a.md', limit: 1.5 }, 'limit must be an integer from 1 to 200'],
    ['note_history', { path: 'a.md', limit: '2' }, 'limit must be an integer from 1 to 200'],
    ['lease_notes', { paths: ['a.md'], minutes: 0 }, 'minutes must be an integer of 1 or more'],
    ['lease_notes', { paths: ['a.md'], minutes: 1.5 }, 'minutes must be an integer of 1 or more'],
    ['lease_notes', { paths: ['a.md'], minutes: '5' }, 'minutes must be an integer of 1 or more'],
    ['lease_notes', { paths: [] }, 'paths must be a list of 1 to 64 texts'],
    ['lease_notes', { paths: Array.from({ length: 65 }, (_, i) => `n${i}.md`) }, 'paths must be a list of 1 to 64 texts'],
    ['release_notes', { paths: 'a.md' }, 'paths must be a list of 1 to 64 texts'],
    // The lock takes a pattern or a folder as one literal name, which would cover none of the notes the agent meant
    ['lease_notes', { paths: ['a.md', 'projects/*'] }, NOT_EXACT],
    ['lease_notes', { paths: ['a.md', 'projects/**'] }, NOT_EXACT],
    ['lease_notes', { paths: ['a.md', 'a*.md'] }, NOT_EXACT],
    ['lease_notes', { paths: ['a.md', 'projects/'] }, NOT_EXACT],
  ])('answers %s with %j as a tool error and calls nothing', async (name, args, problem) => {
    const agent = agentClient({ 'a.md': 'x' })
    expect(await tool(agent, name, args)).toEqual({ error: `Invalid arguments: ${problem}` })
    expect(agent.made).toEqual([])
  })

  it('takes no arguments as none given', async () => {
    expect(await tool(agentClient(), 'list_notes')).toEqual({ data: { paths: [], next: null } })
  })
})

describe('a tools/call MCP can\'t serve', () => {
  const invalid = (id: number) => ({ status: 400, body: { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } } })

  it.each([
    ['an unknown tool', 'remove_note', {}],
    ['a name that is no text', 7, {}],
    ['arguments that are no object', 'read_note', ['a.md']],
  ])('answers %s 400 as invalid params and calls nothing', async (_name, name, args) => {
    const agent = agentClient({ 'a.md': 'x' })
    expect(await answeredFor(agent.client, call(name, args))).toEqual(invalid(1))
    expect(agent.made).toEqual([])
  })

  it('answers a tool error 200 and an unknown tool 200 as invalid params after the handshake, with no resultType', async () => {
    const agent = agentClient({ 'a.md': 'x' })
    const plain = (name: string) => ({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: { path: 'a.md' } } })
    expect(await answeredFor(agent.client, plain('read_note'))).toEqual({
      status: 200,
      body: { jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: JSON.stringify({ path: 'a.md', version: version(1), text: 'x', last_recorded_change: { outcome: 'none' } }) }], isError: false } },
    })
    expect(await answeredFor(agent.client, plain('nope'))).toEqual({ status: 200, body: { jsonrpc: '2.0', id: 3, error: { code: -32602, message: 'Invalid params' } } })
  })
})

describe('the Mcp-Name header', () => {
  it.each([
    ['plain', 'read_note'],
    ['in Base64', `=?base64?${btoa('read_note')}?=`],
  ])('serves a call whose header names the tool %s', async (_name, header) => {
    const { status } = await answeredFor(agentClient({ 'a.md': 'x' }).client, call('read_note', { path: 'a.md' }), { 'mcp-name': header })
    expect(status).toBe(200)
  })

  it.each([
    ['another tool', 'write_note'],
    ['another tool in Base64', `=?base64?${btoa('write_note')}?=`],
    ['Base64 that is no UTF-8', '=?base64?/w==?='],
  ])('answers a call whose header names %s 400 with -32020 and calls nothing', async (_name, header) => {
    const agent = agentClient({ 'a.md': 'x' })
    expect(await answeredFor(agent.client, call('read_note', { path: 'a.md' }), { 'mcp-name': header })).toEqual({
      status: 400, body: { jsonrpc: '2.0', id: 1, error: { code: -32020, message: 'Header mismatch' } },
    })
    expect(agent.made).toEqual([])
  })
})

describe('edit_note', () => {
  const edit = (args: Record<string, unknown> = {}) => ({ path: 'a.md', old_text: 'two', new_text: '2', base_version: version(1), ...args })

  it('replaces the one place the old text is, writes over the version it read and commits, all on the agent\'s client', async () => {
    const agent = agentClient({ 'a.md': 'one two three' })
    expect(await tool(agent, 'edit_note', edit())).toEqual({ data: { path: 'a.md', version: version(100), commit: { outcome: 'recorded', commit: COMMIT } } })
    expect(agent.made).toEqual([
      { action: 'luoshu.read', args: { path: 'a.md' } },
      { action: 'luoshu.write', args: { path: 'a.md', text: 'one 2 three', baseVersion: version(1) } },
      { action: 'history.commit', args: { paths: ['a.md'], message: 'edit_note a.md' } },
    ])
  })

  it('puts the new text in as it is, with no pattern read in it', async () => {
    const agent = agentClient({ 'a.md': 'one two three' })
    await tool(agent, 'edit_note', edit({ new_text: '$& $1 $$' }))
    expect(agent.held.get('a.md')?.text).toBe('one $& $1 $$ three')
  })

  const stale = 'Refused: stale. The note changed since base_version or exists while it was left out. Read it again and write with its version'

  it('answers an edit from a version older than the note\'s stale and writes nothing', async () => {
    const agent = agentClient({ 'a.md': 'one two three' })
    expect(await tool(agent, 'edit_note', edit({ base_version: version(9) }))).toEqual({ error: stale })
    expect(agent.made.map(made => made.action)).toEqual(['luoshu.read'])
  })

  // The write carries the version read, so another write landing after the read refuses it and is kept
  it('answers an edit whose note changed after its read stale and keeps the newer text', async () => {
    const agent = agentClient({ 'a.md': 'one two three' }, { changedAfterRead: 'one two three four' })
    expect(await tool(agent, 'edit_note', edit())).toEqual({ error: stale })
    expect(agent.held.get('a.md')?.text).toBe('one two three four')
    expect(agent.made.map(made => made.action)).toEqual(['luoshu.read', 'luoshu.write'])
  })

  it.each([
    ['isn\'t in the note', 'four', 'Not found: old_text is not in the note'],
    ['is in the note twice', 'o', 'Not one place: old_text is in the note more than once. Give more of the text around it'],
    ['overlaps itself in the note', 'aa', 'Not one place: old_text is in the note more than once. Give more of the text around it'],
  ])('answers old text that %s as a tool error and writes nothing', async (_name, old, error) => {
    const agent = agentClient({ 'a.md': 'one two aaa' })
    expect(await tool(agent, 'edit_note', edit({ old_text: old }))).toEqual({ error })
    expect(agent.made.map(made => made.action)).toEqual(['luoshu.read'])
  })

  // luoshu.read gives bytes that aren't UTF-8 as U+FFFD, so writing the text back would change them outside the edit
  it('answers a note holding U+FFFD as a tool error and writes nothing', async () => {
    const agent = agentClient({ 'a.md': 'one two \uFFFD three' })
    expect(await tool(agent, 'edit_note', edit())).toEqual({
      error: 'Not text: the note holds bytes hetu reads as U+FFFD, which an edit would overwrite. It can only be written whole with write_note',
    })
    expect(agent.made.map(made => made.action)).toEqual(['luoshu.read'])
  })

  it.each([
    [{ old_text: '' }, 'old_text must not be empty'],
    [{ base_version: undefined }, 'base_version is required'],
  ])('answers %j as a tool error and calls nothing', async (args, problem) => {
    const agent = agentClient({ 'a.md': 'one two three' })
    expect(await tool(agent, 'edit_note', edit(args))).toEqual({ error: `Invalid arguments: ${problem}` })
    expect(agent.made).toEqual([])
  })
})

describe('request_access', () => {
  const ask = (access: unknown, paths: unknown = ['projects/**']) => ({ access, paths })

  // read covers list_notes too while a write is committed to history after it, so write asks for the commit with it
  it.each([
    [['read'], [{ type: 'luoshu.read', paths: ['projects/**'] }]],
    [['write'], [{ type: 'luoshu.write', paths: ['projects/**'] }, { type: 'history', access: 'commit', paths: ['projects/**'] }]],
    [['history'], [{ type: 'history', access: 'read', paths: ['projects/**'] }]],
    [['history', 'read', 'read'], [{ type: 'history', access: 'read', paths: ['projects/**'] }, { type: 'luoshu.read', paths: ['projects/**'] }]],
    [['lock'], [{ type: 'lock.set', paths: ['projects/**'] }]],
  ])('asks for %j on the paths the agent named alone, in one core.identityAsk on its client', async (access, capabilities) => {
    const agent = agentClient()
    await tool(agent, 'request_access', ask(access))
    expect(agent.made).toEqual([{ action: 'core.identityAsk', args: { capabilities } }])
  })

  it('carries every path named, as it was named', async () => {
    const agent = agentClient()
    const paths = ['a.md', 'notes/**', 'x/*.md', 'b', 'c', 'd', 'e', 'f']
    await tool(agent, 'request_access', ask(['read'], paths))
    expect(agent.made).toEqual([{ action: 'core.identityAsk', args: { capabilities: [{ type: 'luoshu.read', paths }] } }])
  })

  it('says granted when the agent holds it all already', async () => {
    expect(await tool(agentClient({}, { asked: 'granted' }), 'request_access', ask(['read']))).toEqual({
      data: { access: 'granted', lasts: 'until hetu quits or another notes folder is picked' },
    })
  })

  it('says waiting and how to learn the answer while the human decides', async () => {
    expect(await tool(agentClient(), 'request_access', ask(['read']))).toEqual({
      data: { access: 'waiting', next: 'Call request_access again with the same access and paths in a while to learn the answer. An ask nobody answers lapses after 5 minutes' },
    })
  })

  it.each([
    ['throttled', 'Paused: the human cancelled an ask from this agent in the last minute or another of its asks waits. Ask again in a minute, with the same access and paths when one waits'],
    ['not-granted', 'Revoked: the human revoked this agent in hetu for the rest of the run'],
    ['invalid', 'Invalid: hetu takes no ask for these paths or the agent\'s grants would pass their caps'],
    ['timeout', 'Refused: timeout'],
  ])('answers an ask refused %s as a tool error', async (code, error) => {
    expect(await tool(agentClient({}, { refuse: { 'core.identityAsk': code } }), 'request_access', ask(['read']))).toEqual({ error })
  })

  it.each([
    [ask([]), 'access must be a list of 1 to 4 of read, write, history, lock'],
    [ask(['remove']), 'access must be a list of 1 to 4 of read, write, history, lock'],
    [ask('read'), 'access must be a list of 1 to 4 of read, write, history, lock'],
    [ask(['read'], []), 'paths must be a list of 1 to 8 texts'],
    [ask(['read'], ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']), 'paths must be a list of 1 to 8 texts'],
    [ask(['read'], [1]), 'paths must be a list of 1 to 8 texts'],
  ])('answers %j as a tool error and asks nothing', async (args, problem) => {
    const agent = agentClient()
    expect(await tool(agent, 'request_access', args)).toEqual({ error: `Invalid arguments: ${problem}` })
    expect(agent.made).toEqual([])
  })
})
