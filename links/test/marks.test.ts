import { readFileSync } from 'node:fs'
import path from 'node:path'
import { type FakeCore, fakeCore, type FakeCoreOptions, FakeDrawer } from '@hetu/sdk/testing'
import { MarkdownParser } from '@lezer/markdown'
import { afterEach, describe, expect, it, vi } from 'vitest'
import hiddenMarks from '../../hidden-marks/src/worker.ts'
import { MARGIN, MAX_LENGTH, MAX_MARKS } from '../src/marks.ts'
import links from '../src/worker.ts'

const root = path.join(import.meta.dirname, '..')
const manifest = path.join(root, 'hetu-plugin.json')
const cores: FakeCore[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  // Stopped first, so no pass still due runs in the next test
  for (const made of cores.splice(0)) await made.stop().then(() => made.close())
})

async function started(notes: Record<string, string>, options: Partial<FakeCoreOptions> = {}): Promise<{ fake: FakeCore, drawer: FakeDrawer }> {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer, notes, ...options })
  cores.push(fake)
  await fake.start(links)
  return { fake, drawer }
}

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

// Long enough for a pass over the text and its answer
const PASSED = 250

async function until(check: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !check() && Date.now() < end;) await tick()
}

// Polls until read answers what is wanted, then checks it once more so a miss names what it last read
async function becomes<T>(read: () => T, wanted: T, ms = 3000): Promise<void> {
  await until(() => JSON.stringify(read()) === JSON.stringify(wanted), ms)
  expect(read()).toEqual(wanted)
}

type Link = { kind: 'link', from: number, to: number, id: string }
const laid = (drawer: FakeDrawer, instance: string) => [...drawer.marks].filter(([key]) => key.startsWith(`${instance} `))
  .flatMap(([, marks]) => marks).filter(mark => mark.kind === 'link').sort((a, b) => a.from - b.from) as Link[]
// The text each link mark covers, in the order of the text
const texts = (drawer: FakeDrawer, instance: string) => laid(drawer, instance).map(({ from, to }) => drawer.text(instance)!.slice(from, to))
const idOf = (drawer: FakeDrawer, instance: string, text: string) => laid(drawer, instance)[texts(drawer, instance).indexOf(text)]?.id ?? ''
const count = (drawer: FakeDrawer, verb: string) => drawer.calls.filter(call => call === verb).length
// The text of the note in front
const front = (drawer: FakeDrawer) => drawer.text(drawer.front()!)
// The link event with no press behind it, as any plugin may be told one
function told(drawer: FakeDrawer, instance: string, version: number, id: string): void {
  (drawer as unknown as { emit: (body: unknown) => void }).emit({ topic: 'editor.link', instance, version, id })
}
async function move(fake: FakeCore, from: string, to: string): Promise<void> {
  const grants = [{ type: 'luoshu.read' as const, paths: ['**'] }, { type: 'luoshu.write' as const, paths: ['**'] }]
  expect(await fake.call('luoshu.move', { from, to }, { as: 'mover', grants })).toMatchObject({ ok: true })
}

const NOTES = { 'in/n.md': '', 'in/a.md': 'in a', 'in/b c.md': 'in b c', 'top.md': 'the top', 'in/Re\u0301sume\u0301.md': 'cv' }

describe('the marks of links', () => {
  it('marks the text of each inline link to a note, resolved as the index resolves it, whose click opens that note', async () => {
    const { drawer } = await started(NOTES)
    const opens = [
      ['in a', '[one](a.md)'], ['in b c', '[two](<./b c.md> "title")'], ['in b c', '[three](b%20c)'], ['the top', '[four](../TOP.md#Part)'],
      ['the top', '[five](top.md)'], ['cv', '[six](R%C3%A9sum%C3%A9.md)'], ['cv', '[*se*`ve`n](/in/R\u00e9sum\u00e9)'], ['in a', '[![p](p.png)](a.md)'],
    ]
    const text = `---\nup: x\n---\n${opens.map(([, link]) => `- **${link}** x`).join('\n')}\n\n> | t |\n> | - |\n> | [cell](a.md) |\n`
    const note = drawer.openNote('in/n.md', text)
    await becomes(() => texts(drawer, note), ['one', 'two', 'three', 'four', 'five', 'six', '*se*`ve`n', '![p](p.png)', 'cell'])
    for (const [nth, [wanted]] of opens.entries()) {
      expect(drawer.clickLink(note, laid(drawer, note)[nth]!.from)).toBe(true)
      await becomes(() => front(drawer), wanted!)
      expect(drawer.isHuman(drawer.front()!)).toBe(false)
    }
    expect(drawer.opened).toEqual([])
  })

  it('marks no image, reference link, autolink, wikilink, link in code, frontmatter or a comment, link outside the notes, empty text or link to no note', async () => {
    const { drawer } = await started(NOTES)
    const none = [
      '![a](a.md)', '![x [a](a.md) y](p.png)', '[a][r]', '[r][]', '[r]', '<a.md>', 'https://x.test/a.md', '[[a]]', '[[a]](a.md)', '`[a](a.md)`', '<!-- [a](a.md) -->',
      'x <!-- [a](a.md) --> y', '[a](https://x.test/a.md)', '[a](mailto:a.md)', '[a](//x.test/a.md)', '[a](#Part)', '[a](#)', '[](a.md)', '[ ](a.md)', '[a]()',
      '[a](missing.md)', '[a](../../top.md)', '[a](b)', '[a](.)', '[a](p.png)', '\\[a](a.md)', '```\n[a](a.md)\n```', '    [a](a.md)', '<div>\n[a](a.md)\n</div>',
    ]
    const note = drawer.openNote('in/n.md', `---\nup: "[f](a.md)"\n---\n[last](a.md)\n\n${none.join('\n\n')}\n\n[r]: a.md\n`)
    await becomes(() => texts(drawer, note), ['last'])
  })

  it('marks a link once the note it names was read at start', async () => {
    const { drawer } = await started(NOTES, { latencyMs: 80 })
    const note = drawer.openNote('in/n.md', '[one](a.md)')
    await becomes(() => texts(drawer, note), ['one'])
  })
})

describe('a click on a link', () => {
  it('opens the note in front at once, one for each click', async () => {
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', '[one](a.md) [two](../top.md)')
    await becomes(() => texts(drawer, note), ['one', 'two'])
    drawer.clickLink(note, idOf(drawer, note, 'two'))
    // The event and the ask each take a microtask
    await tick(0)
    expect(count(drawer, 'editor.open')).toBe(1)
    expect(front(drawer)).toBe('the top')
    drawer.clickLink(note, idOf(drawer, note, 'one'))
    await becomes(() => front(drawer), 'in a')
    expect(count(drawer, 'editor.open')).toBe(2)
  })

  it('opens nothing by an id never laid, of another note or no longer laid', async () => {
    const { fake, drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', '[one](a.md) [two](../top.md)')
    const other = drawer.openNote('top.md', 'none')
    await becomes(() => texts(drawer, note), ['one', 'two'])
    const gone = idOf(drawer, note, 'one')
    await fake.luoshu.remove('in/a.md')
    await becomes(() => texts(drawer, note), ['two'])
    for (const [instance, id] of [[note, gone], [note, 'nope'], [note, 'constructor'], [other, idOf(drawer, note, 'two')], ['n999', gone]] as const) told(drawer, instance, 0, id)
    await tick(PASSED)
    expect(count(drawer, 'editor.open')).toBe(0)
    told(drawer, note, 0, idOf(drawer, note, 'two'))
    await becomes(() => count(drawer, 'editor.open'), 1)
  })

  it('opens the note its link named at the version of the click and nothing for a link changed since it was marked', async () => {
    const { drawer } = await started(NOTES)
    const text = '[one](a.md) x'
    const note = drawer.openNote('in/n.md', text)
    await becomes(() => texts(drawer, note), ['one'])
    const id = idOf(drawer, note, 'one')
    // Clicked, then changed
    drawer.clickLink(note, id)
    drawer.type(note, { from: text.indexOf('a.md'), to: text.indexOf(')'), insert: '../top.md' })
    await tick(0)
    expect(front(drawer)).toBe('in a')
    // Told in the other order
    told(drawer, note, 0, id)
    await tick(0)
    expect(count(drawer, 'editor.open')).toBe(2)
    // Changed, then clicked on the mark laid before
    drawer.clickLink(note, id)
    await tick(0)
    expect(count(drawer, 'editor.open')).toBe(2)
    await until(() => idOf(drawer, note, 'one') !== id)
    drawer.clickLink(note, idOf(drawer, note, 'one'))
    await becomes(() => front(drawer), 'the top')
    // A change not heard may have changed it
    told(drawer, note, 9, idOf(drawer, note, 'one'))
    await tick(0)
    expect(count(drawer, 'editor.open')).toBe(3)
  })

  it('counts on a mark there until the marks in its place are taken', async () => {
    const { fake, drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', '[one](a.md) [two](../top.md)')
    await becomes(() => texts(drawer, note), ['one', 'two'])
    const id = idOf(drawer, note, 'one')
    const go = drawer.delay('editor.decorate')
    const before = count(drawer, 'editor.decorate')
    await fake.luoshu.remove('in/a.md')
    await until(() => count(drawer, 'editor.decorate') > before)
    told(drawer, note, 0, id)
    await tick(0)
    expect(count(drawer, 'editor.open')).toBe(1)
    go()
    await tick(0)
    told(drawer, note, 0, id)
    await tick(0)
    expect(count(drawer, 'editor.open')).toBe(1)
  })

  it('opens nothing for a link changed while its mark was on its way', async () => {
    const { drawer } = await started(NOTES)
    const go = drawer.delay('editor.decorate')
    const note = drawer.openNote('in/n.md', '[one](a.md)')
    await becomes(() => texts(drawer, note), ['one'])
    const id = idOf(drawer, note, 'one')
    drawer.type(note, { from: 6, to: 10, insert: '../top.md' })
    await tick(0)
    go()
    await tick(0)
    drawer.clickLink(note, id)
    await tick(0)
    expect(count(drawer, 'editor.open')).toBe(0)
    await until(() => idOf(drawer, note, 'one') !== id)
    drawer.clickLink(note, idOf(drawer, note, 'one'))
    await becomes(() => front(drawer), 'the top')
  })

  it('takes a refusal quietly and answers the next click', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', '[one](a.md)')
    await becomes(() => texts(drawer, note), ['one'])
    for (const code of ['not-granted', 'not-found', 'unavailable', 'failed']) {
      drawer.refuseNext('editor.open', code)
      drawer.clickLink(note, idOf(drawer, note, 'one'))
      await tick(20)
      expect(drawer.front()).toBe(note)
    }
    drawer.clickLink(note, idOf(drawer, note, 'one'))
    await becomes(() => front(drawer), 'in a')
    expect(logged).not.toHaveBeenCalled()
  })
})

describe('the marks as the note changes', () => {
  it('follow the text in the editor, unsaved, with a link typed, changed and taken out', async () => {
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', 'x [one](a.md)')
    const type = (from: number, to: number, insert: string) => drawer.type(note, { from, to, insert })
    const at = (words: string) => drawer.text(note)!.indexOf(words)
    await becomes(() => texts(drawer, note), ['one'])
    type(0, 0, '[two](../top.md) ')
    await becomes(() => texts(drawer, note), ['two', 'one'])
    // Both are frontmatter, then the first alone
    type(0, 0, '---\na: ')
    type(drawer.text(note)!.length, drawer.text(note)!.length, '\n---\n')
    await becomes(() => texts(drawer, note), [])
    type(at(' x'), at(' x') + 1, '\n---\n')
    await becomes(() => texts(drawer, note), ['one'])
    type(0, at('x ['), '`')
    type(drawer.text(note)!.indexOf(')') + 1, drawer.text(note)!.length, '`')
    await becomes(() => texts(drawer, note), [])
    type(0, 1, '')
    await becomes(() => texts(drawer, note), ['one'])
    type(at('a.md'), at('a.md'), 'no')
    await becomes(() => texts(drawer, note), [])
  })

  it('are laid for the version they were read at and not sent again by typing that changes none', async () => {
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', 'x [one](a.md) y')
    await becomes(() => texts(drawer, note), ['one'])
    await tick(PASSED)
    const before = count(drawer, 'editor.decorate')
    for (let at = 0; at < 20; at++) drawer.type(note, { from: 0, insert: 'w' })
    await tick(PASSED)
    expect(texts(drawer, note)).toEqual(['one'])
    expect(count(drawer, 'editor.decorate')).toBe(before)
    drawer.type(note, { from: 0, insert: '[two](a.md)' })
    await becomes(() => texts(drawer, note), ['two', 'one'])
    expect(drawer.versions.get(`${note} links`)).toBe(21)
    expect(count(drawer, 'editor.read')).toBe(1)
  })

  it('come from the text read again when a change was missed', async () => {
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', 'x [one](a.md) y')
    await becomes(() => texts(drawer, note), ['one'])
    const id = idOf(drawer, note, 'one')
    drawer.type(note, { from: 0, to: 14, insert: 'some words [two](../top.md)' }, false)
    drawer.type(note, { from: 0, insert: 'w' })
    // Read again, the marks not yet laid again
    await until(() => count(drawer, 'editor.read') === 2)
    await tick(5)
    told(drawer, note, 2, id)
    await becomes(() => texts(drawer, note), ['two'])
    told(drawer, note, 2, id)
    await tick(0)
    expect(count(drawer, 'editor.open')).toBe(0)
  })

  it('take the changes told while the note is read', async () => {
    const { drawer } = await started(NOTES)
    const go = drawer.delay('editor.read')
    const note = drawer.openNote('in/n.md', 'x [one](a.md) y')
    await until(() => count(drawer, 'editor.read') === 1)
    drawer.type(note, { from: 0, insert: '[two](a.md) ' })
    await tick(20)
    go()
    await becomes(() => texts(drawer, note), ['two', 'one'])
  })

  it('are asked again for the newer text after a stale refusal, with no loop on one that stays', async () => {
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', 'x [one](a.md) y')
    await becomes(() => texts(drawer, note), ['one'])
    const kept = (drawer as unknown as { refusals: unknown }).refusals
    Object.assign(drawer, { refusals: { get: (verb: string) => (verb === 'editor.decorate' ? 'stale' : undefined), delete: () => {} } })
    const [decorates, reads] = [count(drawer, 'editor.decorate'), count(drawer, 'editor.read')]
    drawer.type(note, { from: 0, insert: '[two](a.md) ' })
    await until(() => count(drawer, 'editor.decorate') > decorates)
    await tick(500)
    expect(count(drawer, 'editor.decorate') - decorates).toBe(1)
    expect(count(drawer, 'editor.read') - reads).toBeLessThanOrEqual(1)
    Object.assign(drawer, { refusals: kept })
    await becomes(() => drawer.versions.get(`${note} links`), 1)
    expect(texts(drawer, note)).toEqual(['two', 'one'])
  })

  it('are asked again after a throttled read and a throttled decorate', async () => {
    const { drawer } = await started(NOTES)
    drawer.refuseNext('editor.read', 'throttled')
    drawer.refuseNext('editor.decorate', 'throttled')
    const note = drawer.openNote('in/n.md', 'x [one](a.md) y')
    await becomes(() => texts(drawer, note), ['one'], 4000)
  })

  it('follow a note made, removed and moved, the open one among them', async () => {
    const { fake, drawer } = await started({ 'in/n.md': '', 'in/a.md': 'in a', 'other/a.md': 'other a' })
    const note = drawer.openNote('in/n.md', '[one](a.md) [two](later.md) [three](gone.md)')
    await becomes(() => texts(drawer, note), ['one'])
    const id = idOf(drawer, note, 'one')
    await fake.luoshu.write('in/later.md', 'later')
    await becomes(() => texts(drawer, note), ['one', 'two'])
    expect(idOf(drawer, note, 'one')).toBe(id)
    await move(fake, 'in/later.md', 'in/gone.md')
    await becomes(() => texts(drawer, note), ['one', 'three'])
    await fake.luoshu.remove('in/gone.md', { outside: true })
    await becomes(() => texts(drawer, note), ['one'])
    drawer.clickLink(note, id)
    await becomes(() => front(drawer), 'in a')
    await move(fake, 'in/n.md', 'other/n.md')
    await until(() => idOf(drawer, note, 'one') !== id)
    drawer.clickLink(note, idOf(drawer, note, 'one'))
    await becomes(() => front(drawer), 'other a')
  })

  it('come from the text and the path read again when the instance is told opened again, as by a new editor page', async () => {
    const { drawer } = await started({ 'in/n.md': '', 'in/a.md': 'in a', 'other/n.md': '', 'other/a.md': 'other a' })
    const note = drawer.openNote('in/n.md', '[one](a.md)')
    await becomes(() => texts(drawer, note), ['one'])
    const id = idOf(drawer, note, 'one')
    const held = (drawer as unknown as { notes: Map<string, { path: string }> }).notes.get(note)!
    held.path = 'other/n.md'
    ;(drawer as unknown as { emit: (body: unknown) => void }).emit({ topic: 'editor.opened', instance: note })
    await until(() => idOf(drawer, note, 'one') !== id)
    drawer.clickLink(note, idOf(drawer, note, 'one'))
    await becomes(() => front(drawer), 'other a')
  })

  it('are laid around the range the editor draws and follow it', async () => {
    const { drawer } = await started(NOTES)
    const far = 'words '.repeat(2000)
    const note = drawer.openNote('in/n.md', `[one](a.md)\n\n${far}\n\n[two](a.md)\n\n${far}`, { from: 0, to: 100 })
    await becomes(() => texts(drawer, note), ['one'])
    drawer.viewport(note, far.length + MARGIN, far.length + MARGIN + 100)
    await becomes(() => texts(drawer, note), ['two'])
    drawer.viewport(note, 0, 2)
    await becomes(() => texts(drawer, note), ['one'])
    expect(count(drawer, 'editor.read')).toBe(1)
  })

  it('end with the note closed, one with no link too', async () => {
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', 'no link at all')
    await becomes(() => drawer.marks.get(`${note} links`), [])
    const linked = drawer.openNote('top.md', '[one](in/a.md)')
    await becomes(() => texts(drawer, linked), ['one'])
    const id = idOf(drawer, linked, 'one')
    drawer.closeNote(note)
    drawer.closeNote(linked)
    await tick(20)
    const before = drawer.calls.length
    told(drawer, linked, 0, id)
    await tick(PASSED)
    expect(drawer.calls.slice(before)).toEqual([])
  })
})

describe('a large or crafted note', () => {
  const large = Array.from({ length: 2000 }, (_, at) => `Some words of a paragraph that go on for a bit and then a [link ${at}](a.md) end of it all.\n\n`).join('')

  it('is parsed once for many keystrokes at once and marked again by none of them', async () => {
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', large, { from: 90_000, to: 95_000 })
    await until(() => texts(drawer, note).length > 50)
    await tick(PASSED)
    expect(texts(drawer, note).length).toBeGreaterThan(50)
    expect(texts(drawer, note).length).toBeLessThan(150)
    const parses = vi.spyOn(MarkdownParser.prototype, 'createParse')
    const before = count(drawer, 'editor.decorate')
    for (let at = 0; at < 200; at++) drawer.type(note, { from: 100, insert: 'w' })
    // A slow first parse puts the next pass off
    await until(() => parses.mock.calls.some(([input]) => input.length > 100_000), 10_000)
    await tick(500)
    const passes = parses.mock.calls.filter(([input]) => input.length > 100_000)
    expect(passes.length).toBeGreaterThan(0)
    expect(passes.length).toBeLessThanOrEqual(3)
    // Each starts from the last, so the blocks no key reached aren't read again
    for (const [, fragments] of passes) expect(fragments.length).toBeGreaterThan(0)
    expect(count(drawer, 'editor.decorate')).toBe(before)
  }, 20_000)

  it(`has the ${MAX_MARKS} links nearest the range drawn marked`, async () => {
    const { drawer } = await started(NOTES)
    const paragraph = `${'[a](a) '.repeat(900)}\n\n`
    const note = drawer.openNote('in/n.md', paragraph.repeat(8), { from: paragraph.length * 2, to: paragraph.length * 7 })
    await until(() => texts(drawer, note).length > 0)
    expect(laid(drawer, note)).toHaveLength(MAX_MARKS)
    // 4500 in the range drawn and 250 on each side of it
    const froms = laid(drawer, note).map(mark => mark.from)
    expect(Math.floor((paragraph.length * 2 - froms[0]!) / 7)).toBe(250)
    expect(Math.floor((froms.at(-1)! - paragraph.length * 7) / 7)).toBe(249)
    expect(count(drawer, 'editor.decorate')).toBe(1)
  })

  it(`past ${MAX_LENGTH} characters gets no mark and no parse until it is shorter`, async () => {
    const parses = vi.spyOn(MarkdownParser.prototype, 'createParse')
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', `[one](a.md)\n\n${'w'.repeat(MAX_LENGTH - 12)}`, { from: 0, to: 100 })
    await becomes(() => drawer.marks.get(`${note} links`), [])
    expect(parses.mock.calls.filter(([input]) => input.length > MAX_LENGTH / 2)).toEqual([])
    drawer.type(note, { from: 100, to: 101 })
    await becomes(() => texts(drawer, note), ['one'])
  })

  it('whose parse throws gets no mark, is logged by its length alone and leaves the next note its own', async () => {
    const real = MarkdownParser.prototype.createParse
    vi.spyOn(MarkdownParser.prototype, 'createParse').mockImplementation(function (this: MarkdownParser, input, ...rest) {
      if (input.read(0, 4) === 'deep') throw new RangeError('Maximum call stack size exceeded in secret')
      return real.call(this, input, ...rest)
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { drawer } = await started(NOTES)
    const bad = drawer.openNote('in/a.md', 'deep [one](a.md)')
    const note = drawer.openNote('in/n.md', 'x [one](a.md) y')
    await becomes(() => texts(drawer, note), ['one'])
    expect(texts(drawer, bad)).toEqual([])
    expect(logged.mock.calls).toEqual([['links: the links of a note of 16 characters could not be read, RangeError']])
    drawer.type(bad, { from: 0, insert: 'x' })
    await becomes(() => texts(drawer, bad), ['one'])
  })

  // One paragraph, so no change leaves any of it as it was read last. About 0.2 s a parse
  it('that takes long to parse leaves the worker free between passes, so a click on another note is answered', async () => {
    const { drawer } = await started(NOTES)
    const bad = drawer.openNote('in/a.md', '[a](b ('.repeat(28_000), { from: 0, to: 100 })
    const note = drawer.openNote('in/n.md', 'x [one](a.md) y')
    await becomes(() => texts(drawer, note), ['one'], 10_000)
    await tick(PASSED)
    let spent = 0
    const real = MarkdownParser.prototype.parse
    vi.spyOn(MarkdownParser.prototype, 'parse').mockImplementation(function (this: MarkdownParser, ...args) {
      const at = performance.now()
      try {
        return real.apply(this, args)
      } finally {
        spent += performance.now() - at
      }
    })
    const at = performance.now()
    for (const end = Date.now() + 4000; Date.now() < end; await tick(20)) drawer.type(bad, { from: 0, insert: 'w' })
    expect(spent).toBeGreaterThan(0)
    expect(spent / (performance.now() - at)).toBeLessThan(0.5)
    drawer.clickLink(note, idOf(drawer, note, 'one'))
    await becomes(() => front(drawer), drawer.text(bad)!)
  }, 30_000)
})

describe('with hidden-marks on', () => {
  it('lays one link mark inside the style of the link, over none of the brackets and the target it hides', async () => {
    const text = 'x [on*e*](a.md "t") y'
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', text)
    await becomes(() => texts(drawer, note), ['on*e*'])
    const other = new FakeDrawer()
    const fake = fakeCore({ manifest: path.join(root, '..', 'hidden-marks', 'hetu-plugin.json'), drawer: other, notes: NOTES })
    cores.push(fake)
    await fake.start(hiddenMarks)
    const same = other.openNote('in/n.md', text)
    await until(() => (other.marks.get(`${same} marks`) ?? []).length > 0)
    const held = other.marks.get(`${same} marks`)!
    expect([...drawer.marks.values()]).toEqual([[{ kind: 'link', from: 3, to: 8, id: expect.stringMatching(/^[a-z][a-zA-Z0-9]*$/) }]])
    expect(held.filter(mark => mark.kind === 'mark' && mark.style === 'link')).toEqual([{ kind: 'mark', from: 2, to: 19, style: 'link' }])
    const hidden = held.filter(mark => mark.kind === 'hide').map(({ from, to }) => ({ from, words: text.slice(from, to) })).sort((a, b) => a.from - b.from)
    expect(hidden.filter(({ from }) => from < 3 || from >= 8).map(({ words }) => words)).toEqual(['[', ']', '(', 'a.md', '"t"', ')'])
    expect(hidden.filter(({ from }) => from >= 3 && from < 8).map(({ words }) => words)).toEqual(['*', '*'])
    expect(held.some(mark => mark.kind === 'link')).toBe(false)
  })
})

describe('what links may not read', () => {
  it('is neither asked for nor marked', async () => {
    const declared = JSON.parse(readFileSync(manifest, 'utf8')) as { capabilities: { type: string }[] }
    const capabilities = declared.capabilities.map(item => (item.type === 'luoshu.read' ? { ...item, paths: ['own/**'] } : item))
    const { drawer } = await started({ 'own/n.md': '', 'own/a.md': 'own a', 'b.md': 'b' }, { manifest: { ...declared, capabilities } })
    const hidden = drawer.openNote('b.md', '[one](own/a.md)')
    const note = drawer.openNote('own/n.md', '[one](a.md) [two](../b.md)')
    await becomes(() => texts(drawer, note), ['one'])
    await tick(PASSED)
    expect(texts(drawer, hidden)).toEqual([])
    expect(count(drawer, 'editor.read')).toBe(1)
  })

  it('is neither read nor parsed while ui.decoration is withdrawn and marked again once a decorate is taken', async () => {
    const { drawer } = await started(NOTES)
    const note = drawer.openNote('in/n.md', '[one](a.md)')
    await becomes(() => texts(drawer, note), ['one'])
    const held = drawer as unknown as { granted: { type: string }[] }
    const all = held.granted
    held.granted = all.filter(item => item.type !== 'ui.decoration')
    const before = count(drawer, 'editor.decorate')
    drawer.type(note, { from: 0, insert: '[two](a.md) ' })
    await until(() => count(drawer, 'editor.decorate') > before)
    // The drawer takes the marks back
    drawer.marks.clear()
    const reads = count(drawer, 'editor.read')
    const parses = vi.spyOn(MarkdownParser.prototype, 'createParse')
    for (let at = 0; at < 25; at++) {
      drawer.type(note, { from: 0, insert: '[x](a.md) ' })
      await tick(60)
    }
    expect(count(drawer, 'editor.read')).toBe(reads)
    expect(parses.mock.calls.map(([input]) => input.length)).toEqual([])
    expect(count(drawer, 'editor.decorate') - before).toBeLessThanOrEqual(3)
    held.granted = all
    drawer.type(note, { from: 0, insert: 'w' })
    await becomes(() => texts(drawer, note), [...Array<string>(25).fill('x'), 'two', 'one'], 4000)
    drawer.clickLink(note, idOf(drawer, note, 'one'))
    await becomes(() => front(drawer), 'in a')
  })

  it('gets no call again after a read or a decorate refused', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { drawer } = await started(NOTES)
    drawer.refuseNext('editor.decorate', 'not-granted')
    const note = drawer.openNote('in/n.md', '[one](a.md)')
    await until(() => count(drawer, 'editor.decorate') === 1)
    drawer.refuseNext('editor.read', 'not-granted')
    drawer.openNote('in/a.md', '[one](n.md)')
    await tick(1500)
    expect(texts(drawer, note)).toEqual([])
    expect(count(drawer, 'editor.decorate')).toBe(1)
    expect(count(drawer, 'editor.read')).toBe(2)
    expect(logged).not.toHaveBeenCalled()
  })
})
