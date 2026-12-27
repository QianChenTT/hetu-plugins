import { readFileSync } from 'node:fs'
import path from 'node:path'
import { definePlugin, type UiNode } from '@hetu/sdk'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HistoryCommit } from '../../hetu/core/api/actions.ts'
import { MAX_LOG_PAGE } from '../../hetu/core/api/exec.ts'
import { doorId } from '../../hetu/core/api/ids.ts'
import { parseDrawerCall, styleProblem } from '../../hetu/core/api/ui.ts'
import { QUIET_MS } from '../src/schedule.ts'
import { type Clock, Committer, MESSAGES } from '../src/committer.ts'
import { LOG_LIMIT, rowText, viewOf } from '../src/view.ts'
import { RELOAD_MS, Viewer } from '../src/viewer.ts'

const manifestPath = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const declared = JSON.parse(readFileSync(manifestPath, 'utf8')) as { capabilities: unknown[] }
// The note history view's grant with luoshu.write added, so a restore that writes would reach the disk and a test would see it
const withWrite = { ...declared, capabilities: [...declared.capabilities, { type: 'luoshu.write', paths: ['**'] }] }

const committer = [{ type: 'history' as const, access: 'commit' as const, paths: ['**'] }]
const reader = [{ type: 'history' as const, access: 'read' as const, paths: ['**'] }]
const MiB = 1024 * 1024

class TestClock implements Clock {
  at = 0
  private timers: { due: number, fn: () => void }[] = []

  now(): number {
    return this.at
  }

  after(ms: number, fn: () => void): () => void {
    const timer = { due: this.at + ms, fn }
    this.timers.push(timer)
    return () => { this.timers = this.timers.filter(other => other !== timer) }
  }

  advance(ms: number): void {
    this.at += ms
    const ready = this.timers.filter(timer => timer.due <= this.at)
    this.timers = this.timers.filter(timer => timer.due > this.at)
    for (const timer of ready) timer.fn()
  }
}

const cores: FakeCore[] = []
afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

function core(manifest: unknown = manifestPath): { fake: FakeCore, drawer: FakeDrawer } {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer })
  cores.push(fake)
  return { fake, drawer }
}

// The view and the committer as the worker starts them, on a clock the test moves
// logged hears each history.log the view makes
function noteHistory(clock: Clock = new TestClock(), logged?: () => void) {
  return definePlugin({
    start: async ctx => {
      const made = new Committer(ctx, { clock })
      const log: typeof ctx.history.log = (args, options) => {
        logged?.()
        return ctx.history.log(args, options)
      }
      await new Viewer({ ...ctx, history: { ...ctx.history, log } }, made).start()
      await made.start()
    },
  })
}

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  for (let waited = 0; !(await check()); waited += 10) {
    if (waited > ms) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

function nodes(tree: UiNode | null): UiNode[] {
  if (tree === null) return []
  const kids = [...((tree as { children?: UiNode[] }).children ?? []), ...((tree as { rows?: UiNode[] }).rows ?? [])]
  return [tree, ...kids.flatMap(nodes)]
}

const instance = (drawer: FakeDrawer) => drawer.instances()[0]!.instance
const all = (drawer: FakeDrawer) => nodes(drawer.instances().length === 0 ? null : drawer.tree(instance(drawer)))
const find = (drawer: FakeDrawer, id: string) => all(drawer).find(node => node.id === id)
const textOf = (node: UiNode | undefined) => (node as { text?: string } | undefined)?.text
const rows = (drawer: FakeDrawer) => ((find(drawer, 'log') as { rows?: UiNode[] } | undefined)?.rows ?? []).map(textOf)
// The text a side of the texts shows, its title left out
const side = (drawer: FakeDrawer, id: string) => all(drawer).filter(node => new RegExp(`^${id}[0-9]+$`).test(node.id)).map(textOf).join('')

function click(drawer: FakeDrawer, node: string): void {
  drawer.emit({ topic: 'view.event', instance: instance(drawer), node, type: 'click' })
}

async function commit(fake: FakeCore, note: string, text: string, onBehalf?: string): Promise<void> {
  await fake.luoshu.write(note, text)
  const options = onBehalf === undefined ? { as: 'writer', grants: committer } : { as: 'writer', grants: committer, onBehalf, pairGrants: committer }
  const reply = await fake.call('history.commit', { paths: [note], message: 'test' }, options)
  if (!reply.ok) throw new Error(`commit refused: ${reply.refusal.code}`)
}

async function log(fake: FakeCore, note: string): Promise<HistoryCommit[]> {
  const reply = await fake.call('history.log', { path: note }, { grants: reader })
  if (!reply.ok) throw new Error(`log refused: ${reply.refusal.code}`)
  return (reply.result as { commits: HistoryCommit[] }).commits
}

describe('the note history view', () => {
  it('lists the open note\'s commits newest first, each with its time and who recorded it', async () => {
    const { fake, drawer } = core()
    await commit(fake, 'n/a.md', 'one')
    await commit(fake, 'n/a.md', 'two', 'han')
    await commit(fake, 'n/b.md', 'other')
    await fake.start(noteHistory())
    await until(() => textOf(find(drawer, 'empty')) !== undefined)
    drawer.openNote('n/a.md', 'two')
    await until(() => rows(drawer).length === 2)
    const [newest, oldest] = await log(fake, 'n/a.md')
    expect(newest!.author).toBe('han')
    expect(newest!.committer).toBe('writer')
    expect(oldest!.author).toBe('writer')
    const time = (entry: HistoryCommit) => entry.date.slice(0, 19).replace('T', ' ')
    expect(rows(drawer)).toEqual([
      `${time(newest!)} · Recorded by writer for han`,
      `${time(oldest!)} · Recorded by writer`,
    ])
  })

  it('reads the worker\'s own commits of a save in hetu and a change from outside as those', async () => {
    const { fake, drawer } = core(withWrite)
    const clock = new TestClock()
    await fake.start(noteHistory(clock))
    await until(() => textOf(find(drawer, 'empty')) !== undefined)
    await fake.luoshu.write('n/a.md', 'typed')
    drawer.openNote('n/a.md', 'typed')
    await tick()
    clock.advance(QUIET_MS)
    await until(() => rows(drawer).length === 1)
    await fake.luoshu.write('n/a.md', 'pulled', { outside: true })
    await tick()
    clock.advance(RELOAD_MS)
    await until(() => rows(drawer).length === 2)
    expect(rows(drawer).map(row => row!.slice(row!.indexOf(' · ') + 3))).toEqual(['Changed outside hetu', 'Edited in hetu'])
  })

  // history.log takes no cursor, so the view asks for the most one call gives and says when a full page may hold more.
  // A page of exactly LOG_LIMIT can't be told from one with older commits behind it, so it says so too
  it('lists up to the 200 newest commits a log call gives and says older ones may not be shown', async () => {
    expect(LOG_LIMIT).toBe(MAX_LOG_PAGE)
    const { fake, drawer } = core()
    for (let n = 0; n < 199; n++) await commit(fake, 'n/a.md', `text ${n}`)
    await fake.start(noteHistory())
    drawer.openNote('n/a.md', 'text 198')
    await until(() => rows(drawer).length === 199)
    expect(find(drawer, 'more')).toBeUndefined()
    await commit(fake, 'n/a.md', 'text 199')
    await commit(fake, 'n/a.md', 'text 200')
    drawer.openNote('n/a.md', 'text 200')
    await until(() => textOf(find(drawer, 'more')) === 'Only the newest 200 commits are shown')
    expect(rows(drawer)).toHaveLength(200)
  })

  it('reads the log once for a burst of commits rather than once a commit', async () => {
    const { fake, drawer } = core()
    let logs = 0
    await commit(fake, 'n/a.md', 'one')
    await fake.start(noteHistory(new TestClock(), () => { logs++ }))
    drawer.openNote('n/a.md', 'one')
    await until(() => rows(drawer).length === 1)
    const before = logs
    for (let n = 0; n < 10; n++) {
      await fake.luoshu.write(`n/x${n}.md`, 'pulled', { outside: true })
      await tick(60)
    }
    await tick(300)
    expect(logs - before).toBeLessThanOrEqual(3)
  })

  it('still reads the log while commits keep coming closer together than the wait', async () => {
    const { fake, drawer } = core()
    await commit(fake, 'n/a.md', 'one')
    await fake.start(noteHistory())
    drawer.openNote('n/a.md', 'one')
    await until(() => rows(drawer).length === 1)
    for (let n = 0; n < 20; n++) {
      await fake.luoshu.write('n/a.md', `pulled ${n}`, { outside: true })
      await tick(60)
    }
    expect(rows(drawer).length).toBeGreaterThan(1)
  })

  it('shows the note last opened and another when the human picks it', async () => {
    const { fake, drawer } = core()
    await commit(fake, 'n/a.md', 'one')
    await commit(fake, 'n/b.md', 'other')
    await commit(fake, 'n/b.md', 'other two')
    await fake.start(noteHistory())
    const a = drawer.openNote('n/a.md', 'one')
    drawer.openNote('n/b.md', 'other two')
    await until(() => rows(drawer).length === 2)
    drawer.emit({ topic: 'view.event', instance: instance(drawer), node: 'note', type: 'change', value: a })
    await until(() => rows(drawer).length === 1)
  })

  it('shows a picked commit\'s text beside the note\'s text as it is, as plain text', async () => {
    const { fake, drawer } = core()
    await commit(fake, 'n/a.md', 'first line\nsecond')
    await commit(fake, 'n/a.md', 'now')
    await fake.start(noteHistory())
    drawer.openNote('n/a.md', 'now, edited')
    await until(() => rows(drawer).length === 2)
    const [, oldest] = await log(fake, 'n/a.md')
    click(drawer, `c${oldest!.commit}`)
    await until(() => side(drawer, 'old') !== '')
    expect(side(drawer, 'old')).toBe('first line\nsecond')
    expect(side(drawer, 'now')).toBe('now, edited')
  })

  // A restore is an edit the human sees and saves. With luoshu.write held, a restore that wrote would land on the disk
  it('restores into the editor as an edit and writes nothing to the disk, a write grant at hand', async () => {
    const { fake, drawer } = core(withWrite)
    await commit(fake, 'n/a.md', 'old text')
    await commit(fake, 'n/a.md', 'on disk')
    await fake.start(noteHistory())
    const note = drawer.openNote('n/a.md', 'on disk, typed')
    await until(() => rows(drawer).length === 2)
    const [, oldest] = await log(fake, 'n/a.md')
    click(drawer, `c${oldest!.commit}`)
    await until(() => find(drawer, 'restore') !== undefined)
    click(drawer, 'restore')
    await until(() => drawer.text(note) === 'old text')
    await tick(50)
    expect(fake.luoshu.read('n/a.md')).toBe('on disk')
    expect(await log(fake, 'n/a.md')).toHaveLength(2)
  })

  // The human may pick another note while a restore's edit is on its way. The restored text is the first note's
  it('leaves a note picked during a restore with no commit picked', async () => {
    const { fake, drawer } = core()
    await commit(fake, 'n/a.md', 'a old')
    await commit(fake, 'n/a.md', 'a now')
    await commit(fake, 'n/b.md', 'b now')
    await fake.start(noteHistory())
    const b = drawer.openNote('n/b.md', 'b now')
    drawer.openNote('n/a.md', 'a now')
    await until(() => rows(drawer).length === 2)
    const [, oldest] = await log(fake, 'n/a.md')
    click(drawer, `c${oldest!.commit}`)
    await until(() => find(drawer, 'restore') !== undefined)
    const release = drawer.delay('editor.edit')
    click(drawer, 'restore')
    await tick(50)
    drawer.emit({ topic: 'view.event', instance: instance(drawer), node: 'note', type: 'change', value: b })
    await until(() => rows(drawer).length === 1)
    release()
    await tick(100)
    expect(find(drawer, 'restore')).toBeUndefined()
    expect(textOf(find(drawer, 'status'))).toBeUndefined()
  })

  it('restores nothing on a note it can\'t edit and says why', async () => {
    const { fake, drawer } = core({ ...declared, capabilities: declared.capabilities.filter(granted => (granted as { type: string }).type !== 'ui.edit') })
    await commit(fake, 'n/a.md', 'old text')
    await fake.start(noteHistory())
    const note = drawer.openNote('n/a.md', 'typed')
    await until(() => rows(drawer).length === 1)
    click(drawer, `c${(await log(fake, 'n/a.md'))[0]!.commit}`)
    await until(() => find(drawer, 'restore') !== undefined)
    click(drawer, 'restore')
    await until(() => textOf(find(drawer, 'status')) === 'Restore refused: not-granted')
    expect(drawer.text(note)).toBe('typed')
  })

  // A pick takes at most 200 options, so 201 open notes make a tree the drawer refuses whole
  it('says so when the drawer refuses a draw, rather than stop updating', async () => {
    const { fake, drawer } = core()
    await fake.start(noteHistory())
    await until(() => textOf(find(drawer, 'empty')) !== undefined)
    drawer.refuseNext('view.draw', 'throttled')
    drawer.openNote('n/a.md', 'text')
    await until(() => textOf(find(drawer, 'status')) === 'Draw refused: throttled')
  })

  // A select takes 200 options of 200 characters (core/api/ui.ts), and a path may be 512
  it('cuts a long path between characters', () => {
    const tree = viewOf({ notes: new Map([['e1', `n/\u{1F600}${'a'.repeat(198)}`]]), note: 'e1', commits: [], picked: null, parked: null, status: null })
    const select = nodes(tree).find(node => node.id === 'note') as unknown as { options: { text: string }[] }
    expect(select.options[0]!.text).toBe(`…${'a'.repeat(198)}`)
  })

  it('cuts the open notes to what the select takes and keeps the note shown among them', async () => {
    const { fake, drawer } = core()
    await fake.start(noteHistory())
    const long = `n/${'x'.repeat(300)}.md`
    const first = drawer.openNote(long, 'text')
    for (let n = 0; n < 200; n++) drawer.openNote(`n/${n}.md`, 'text')
    await until(() => ((find(drawer, 'note') as { options?: unknown[] } | undefined)?.options?.length ?? 0) === 200)
    drawer.emit({ topic: 'view.event', instance: instance(drawer), node: 'note', type: 'change', value: first })
    await until(() => (find(drawer, 'note') as { value?: string } | undefined)?.value === first)
    const select = find(drawer, 'note') as unknown as { options: { value: string, text: string }[] }
    expect(select.options).toHaveLength(200)
    const shown = select.options.find(option => option.value === first)!
    expect(shown.text).toHaveLength(200)
    expect(shown.text.endsWith('xxx.md')).toBe(true)
    expect(find(drawer, 'status')).toBeUndefined()
  })

  // D-659: a note history refuses for good is told on that note until a change of it commits
  it('shows a note history never took as not in history with the reason, until a change of it commits', async () => {
    const { fake, drawer } = core()
    const clock = new TestClock()
    await fake.start(noteHistory(clock))
    drawer.openNote('n/big.md', 'big')
    await until(() => textOf(find(drawer, 'empty')) === undefined)
    await fake.luoshu.write('n/big.md', 'x'.repeat(17 * MiB))
    await tick(50)
    clock.advance(QUIET_MS)
    await until(() => textOf(find(drawer, 'parked')) === 'Not in history: too large')
    await fake.luoshu.write('n/big.md', 'small now')
    await tick(50)
    expect(textOf(find(drawer, 'parked'))).toBe('Not in history: too large')
    clock.advance(QUIET_MS)
    await until(() => find(drawer, 'parked') === undefined && rows(drawer).length === 1)
  })

  it('still shows a note history never took after a restart', async () => {
    const { fake, drawer } = core()
    await fake.start(noteHistory())
    drawer.openNote('n/big.md', 'big')
    await fake.luoshu.write('n/big.md', 'x'.repeat(17 * MiB))
    await tick(50)
    await fake.stop()
    await fake.start(noteHistory())
    await until(() => textOf(find(drawer, 'parked')) === 'Not in history: too large')
  })
})

// The view's tree on its own, one note open and a commit picked whose text is old
const SHOWN = 128 * 1024
function picked(old: string, now = ''): UiNode {
  return viewOf({ notes: new Map([['e1', 'n/a.md']]), note: 'e1', commits: [], picked: { commit: 'c', atCommit: old, inEditor: now }, parked: null, status: null })
}
const chunks = (tree: UiNode, id: string) => nodes(tree).filter(node => new RegExp(`^${id}[0-9]+$`).test(node.id)).map(node => textOf(node)!)
const cutLine = (tree: UiNode, id: string) => textOf(nodes(tree).find(node => node.id === `${id}-cut`))
// Half a pair: a high surrogate with no low one after it, or a low one with no high one before it
const lone = (text: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)

describe('a note with no history', () => {
  const look = { notes: new Map([['e1', 'n/a.md']]), note: 'e1', commits: [], picked: null, parked: null, status: null }
  function all(tree: UiNode): UiNode[] {
    const kids = [...((tree as { children?: UiNode[] }).children ?? []), ...((tree as { rows?: UiNode[] }).rows ?? [])]
    return [tree, ...kids.flatMap(all)]
  }
  const texts = (tree: UiNode) => all(tree).flatMap(node => ('text' in node ? [node.text] : []))
  const entry: HistoryCommit = { commit: 'c1', date: '2026-11-23T10:00:00Z', author: 'a', committer: 'c', message: 's' }
  const line = 'No history yet, the first version is kept once 30 seconds pass with no save'

  // The line names the wait the committer holds to, so a save alone never makes it untrue
  it('says when the first version is kept once its log comes back empty', () => {
    expect(texts(viewOf(look))).toContain(line)
    expect(QUIET_MS).toBe(30_000)
  })

  it('says nothing of it beside commits, a refused log or a note history never took', () => {
    for (const other of [{ commits: [entry] }, { status: 'History refused: not-granted' }, { parked: 'too-large' }]) {
      expect(texts(viewOf({ ...look, ...other } as Parameters<typeof viewOf>[0]))).not.toContain(line)
    }
  })
})

describe('the commit list', () => {
  const entry: HistoryCommit = { commit: 'c1', date: '2026-11-23T10:00:00Z', author: 'note-history', committer: 'note-history', message: 's' }

  // The drawer places each row at the height the list names, so a row that wraps is drawn under the next one
  it('keeps each row to one line cut with an ellipsis, its words whole, in styles the drawer takes', () => {
    const tree = viewOf({ notes: new Map([['e1', 'n/a.md']]), note: 'e1', commits: [entry], picked: null, parked: null, status: null })
    const list = (tree as { children: UiNode[] }).children.find(node => node.id === 'log') as Extract<UiNode, { kind: 'list' }>
    const row = list.rows[0]!
    expect(row.style).toMatchObject({ 'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis' })
    expect(styleProblem(row.style!)).toBeNull()
    expect(textOf(row)).toBe('2026-11-23 10:00:00 · Kept by history')
  })

  // Beside a long note the list would shrink to nothing, and with one version four rows of room would be wasted
  it.each([[0, '0px'], [1, '28px'], [4, '112px'], [30, '112px']])('keeps room for its rows, four at most: %i versions, %s', (versions, room) => {
    const commits = Array.from({ length: versions }, (_, n) => ({ ...entry, commit: `c${n}` }))
    const tree = viewOf({ notes: new Map([['e1', 'n/a.md']]), note: 'e1', commits, picked: null, parked: null, status: null })
    const list = (tree as { children: UiNode[] }).children.find(node => node.id === 'log')!
    expect(list.style).toMatchObject({ 'min-height': room })
    expect(styleProblem(list.style!)).toBeNull()
  })

  const words = (over: Partial<HistoryCommit>) => rowText({ ...entry, ...over }).replace('2026-11-23 10:00:00 · ', '')

  it('says by the message of its own commits whether the note was edited in hetu or changed outside it', () => {
    const rows: Record<keyof typeof MESSAGES, string> = {
      quiet: 'Edited in hetu',
      outside: 'Changed outside hetu',
      stop: 'Kept when hetu closed',
      start: 'Kept when hetu started',
      // A change that went unheard may have come from anywhere
      dropped: 'Kept after missed events',
      baseline: 'Kept as on disk',
    }
    for (const [cause, row] of Object.entries(rows)) expect(words({ message: MESSAGES[cause as keyof typeof MESSAGES] }), cause).toBe(row)
  })

  it('names the agent of a commit made through the door, without its session number', () => {
    const agent = { committer: doorId, message: 'write_note a.md' }
    expect(words({ ...agent, author: 'claude-code#1731000000000' })).toBe('Edited in hetu by claude-code')
    expect(words({ ...agent, author: 'codex' })).toBe('Edited in hetu by codex')
  })

  // A message and an author are the committer's own words, so neither alone says whose a commit is
  it('claims no more than the names of a commit another plugin made', () => {
    expect(words({ committer: 'sync', author: 'sync', message: MESSAGES.quiet })).toBe('Recorded by sync')
    expect(words({ committer: 'sync', author: 'note-history', message: MESSAGES.outside })).toBe('Recorded by sync for note-history')
    expect(words({ author: 'claude-code#1', message: MESSAGES.quiet })).toBe('Recorded by note-history for claude-code#1')
  })
})

describe('the texts the view shows', () => {
  it('shows a text up to 128 Ki whole and cuts a longer one there, saying how much is left out', () => {
    const whole = picked('a'.repeat(SHOWN))
    expect(chunks(whole, 'old').join('')).toBe('a'.repeat(SHOWN))
    expect(cutLine(whole, 'old')).toBeUndefined()
    const long = picked('a'.repeat(SHOWN + 10))
    expect(chunks(long, 'old').join('')).toBe('a'.repeat(SHOWN))
    expect(cutLine(long, 'old')).toBe('10 more characters left out')
  })

  it('never cuts a chunk inside a surrogate pair', () => {
    const text = `${'a'.repeat(3999)}\u{1F600}`
    const parts = chunks(picked(text), 'old')
    expect(parts.join('')).toBe(text)
    expect(parts.filter(lone)).toEqual([])
  })

  it('cuts before a pair at 128 Ki and counts what is left out in characters the human sees', () => {
    const tree = picked(`${'a'.repeat(SHOWN - 1)}\u{1F600}\u{1F600}`)
    const parts = chunks(tree, 'old')
    expect(parts.join('')).toBe('a'.repeat(SHOWN - 1))
    expect(parts.filter(lone)).toEqual([])
    expect(cutLine(tree, 'old')).toBe('2 more characters left out')
  })

  // The bridge measures a draw call's plain data, the UTF-8 bytes of each string, against 1 MiB. Its JSON text, six
  // characters a control character, is held to the same, as the SDK's weigh counts the larger of the two
  it('cuts both sides further so the draw call stays under 1 MiB, by the bridge\'s measure and as JSON', () => {
    const call = (tree: UiNode) => JSON.stringify({ v: 1, kind: 'call', id: 1, verb: 'view.draw', args: { instance: 'v1', ops: [{ op: 'tree', root: tree }] } })
    const control = picked('\u0001'.repeat(SHOWN), '\u0001'.repeat(SHOWN))
    expect(call(control).length).toBeLessThanOrEqual(MiB)
    expect(parseDrawerCall(call(control))).not.toBeNull()
    expect(cutLine(control, 'old')).toMatch(/^[0-9]+ more characters left out$/)
    expect(cutLine(control, 'now')).toMatch(/^[0-9]+ more characters left out$/)
    // Three bytes a unit, the most UTF-8 takes, still fits whole
    const wide = picked('中'.repeat(SHOWN), '中'.repeat(SHOWN))
    expect(parseDrawerCall(call(wide))).not.toBeNull()
    expect(chunks(wide, 'now').join('')).toBe('中'.repeat(SHOWN))
  })
})

// A throw that isn't a refusal is a bug. The SDK's try passes it on, so each task the view leaves running logs it
describe('a throw that is no refusal', () => {
  const unhandled: unknown[] = []
  const heard = (err: unknown) => void unhandled.push(err)
  beforeEach(() => {
    unhandled.length = 0
    process.on('unhandledRejection', heard)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    process.off('unhandledRejection', heard)
    vi.restoreAllMocks()
  })
  const broken = () => Promise.reject(new TypeError('broken'))
  type Ctx = Parameters<NonNullable<Parameters<typeof definePlugin>[0]['start']>>[0]

  // The view and the committer with parts of the context swapped
  function wrapped(swap: (ctx: Ctx) => Partial<Ctx>) {
    return definePlugin({
      start: async ctx => {
        const made = new Committer(ctx, { clock: new TestClock() })
        await new Viewer({ ...ctx, ...swap(ctx) }, made).start()
        await made.start()
      },
    })
  }
  const logged = () => expect(console.error).toHaveBeenCalledWith('note-history: a task threw', expect.any(TypeError))

  it('in a draw or a list of the open notes is logged and leaves the plugin running', async () => {
    const { fake } = core()
    const ui = (ctx: Ctx) => ({ ...ctx.ui, on: ctx.ui.on.bind(ctx.ui), views: { ...ctx.ui.views, draw: broken } })
    const editor = (ctx: Ctx) => ({ ...ctx.editor, on: ctx.editor.on.bind(ctx.editor), instances: broken })
    expect(await fake.start(wrapped(ctx => ({ ui: ui(ctx), editor: editor(ctx) })))).toEqual({ state: 'ready' })
    await tick(100)
    expect(unhandled).toEqual([])
    logged()
  })

  // Each way a log is read: an open, a pick in the select and a commit heard
  it('in a log read is logged and not left unhandled', async () => {
    const { fake, drawer } = core()
    await commit(fake, 'n/a.md', 'one')
    await fake.start(wrapped(ctx => ({ history: { ...ctx.history, log: broken } })))
    // The baseline's commit is heard with no note open, so it reads no log
    await until(() => (fake.stored('storage', 'baselined') as unknown[] | null | undefined)?.length === 1)
    await tick(2 * RELOAD_MS)
    const calls = () => vi.mocked(console.error).mock.calls.filter(([text]) => text === 'note-history: a task threw').length
    const a = drawer.openNote('n/a.md', 'one')
    await until(() => calls() === 1)
    drawer.openNote('n/b.md', 'two')
    await until(() => calls() === 2)
    drawer.emit({ topic: 'view.event', instance: instance(drawer), node: 'note', type: 'change', value: a })
    await until(() => calls() === 3)
    await fake.luoshu.write('n/a.md', 'pulled', { outside: true })
    await until(() => calls() === 4)
    await tick(100)
    expect(unhandled).toEqual([])
    logged()
  })

  it('in a pick or a restore is logged and not left unhandled', async () => {
    const { fake, drawer } = core()
    await commit(fake, 'n/a.md', 'one')
    await commit(fake, 'n/a.md', 'two')
    let breaking = false
    // The editor's methods sit on its prototype, so a proxy swaps read and binds the rest
    const editor = (ctx: Ctx) => new Proxy(ctx.editor, {
      get: (target, key) => {
        if (key === 'read') return (instance: string) => (breaking ? broken() : target.read(instance))
        const value = Reflect.get(target, key) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    await fake.start(wrapped(ctx => ({ editor: editor(ctx) })))
    drawer.openNote('n/a.md', 'two')
    await until(() => rows(drawer).length === 2)
    const [, oldest] = await log(fake, 'n/a.md')
    click(drawer, `c${oldest!.commit}`)
    await until(() => find(drawer, 'restore') !== undefined)
    breaking = true
    click(drawer, 'restore')
    click(drawer, `c${oldest!.commit}`)
    await tick(100)
    expect(unhandled).toEqual([])
    expect(vi.mocked(console.error).mock.calls.filter(([text]) => text === 'note-history: a task threw')).toHaveLength(2)
  })
})
