import path from 'node:path'
import { ChangeSet, EditorState, type Transaction, type TransactionSpec } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Mark } from '../../hetu/core/api/editor.ts'
import { Drawer, type Instance, type PortLike } from '../../hetu/core/frontend/editor/bridge.ts'
import { pluginMarks, revealClick, setMarks } from '../../hetu/core/frontend/editor/editor.ts'
import { hiddenRules, move, placeCaret, remove, settle, typedAt } from '../../hetu/core/frontend/editor/hidden-rules.ts'
import { CoreLink } from '../../hetu/core/frontend/editor/link.ts'
import { markdownSupport } from '../../hetu/core/frontend/editor/markdown.ts'
import { MAX_KEPT_VERSIONS } from '../../hetu/core/api/editor.ts'
import { Versions } from '../../hetu/core/frontend/editor/versions.ts'
import { history, redo, undo } from '../../hetu/node_modules/@codemirror/commands/dist/index.js'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { inlineLinks, parseNote } from '../../links/src/markdown.ts'
import hiddenMarks from '../src/worker.ts'

// Links typed by hand against hetu's own drawer: the plugin's worker on the fake core with its port on the real bridge,
// which answers its reads with the note's own selection and moves its marks, over hetu's editor state and rules

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const OWNER = 'hidden-marks'
// The turns the plugin sends nothing in once it is done
const QUIET = 10
const cores: FakeCore[] = []

afterEach(async () => {
  for (const core of cores.splice(0)) await core.close()
})

// The timer the plugin draws again on runs on the next turn, so how soon it fires on a busy machine changes nothing
const { setTimeout: later } = globalThis
beforeAll(() => {
  globalThis.setTimeout = ((run: () => void, ms?: number, ...args: unknown[]) => (ms === 0 ? setImmediate(run) : later(run, ms, ...args as []))) as typeof setTimeout
})
afterAll(() => {
  globalThis.setTimeout = later
})

const tick = (ms = 1) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, ms = 4000): Promise<void> {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('nothing arrived in time')
    await tick()
  }
}

const sets = (state: EditorState): DecorationSet[] => [state.field(pluginMarks).drawn.hidden]

// The plugin's port to the real drawer, its messages held or lost on the way as the test says
class Port extends FakeDrawer {
  readonly drawer: Drawer
  // The verb of each call sent and how many were not answered yet
  readonly posted: string[] = []
  waiting = 0
  // Marks held back until released, null for none held
  kept: (() => void)[] | null = null
  // Whether the next change told is lost
  lose = false

  constructor(drawer: Drawer) {
    super()
    this.drawer = drawer
  }

  override connect(): void {
    let heard: (message: unknown) => void = () => {}
    const port: PortLike = {
      onmessage: null,
      close() {},
      postMessage: message => {
        const got = JSON.parse(message as string) as { kind: string, topic?: string }
        if (got.kind === 'reply') this.waiting--
        if (got.topic === 'editor.changed' && this.lose) this.lose = false
        else queueMicrotask(() => heard(got))
      },
    }
    this.drawer.connect(OWNER, 1, port)
    this.editor.connect({
      listen: next => {
        heard = next
      },
      post: message => {
        const { verb } = message as { verb: string }
        this.posted.push(verb)
        this.waiting++
        const send = () => port.onmessage?.({ data: JSON.stringify(message) })
        if (verb === 'editor.decorate' && this.kept !== null) this.kept.push(send)
        else send()
      },
    })
  }

  release(): void {
    for (const send of this.kept?.splice(0) ?? []) send()
  }
}

// One open note as hetu's editor keeps it, its state settled after each update
class Note {
  state: EditorState
  readonly port: Port
  readonly drawer: Drawer
  readonly instance: Instance
  // Whether the links plugin marks the note's links too
  readonly linked: boolean
  // Whether an input method is composing
  composing = false

  constructor(text: string, linked: boolean) {
    this.linked = linked
    // Each key its own step of undo
    this.state = EditorState.create({ doc: text, extensions: [history({ newGroupDelay: 0 }), markdownSupport(), pluginMarks, hiddenRules] })
    const versions = new Versions(text.length)
    this.instance = {
      id: 'n1',
      path: 'notes/a.md',
      versions,
      text: () => this.text,
      composing: () => this.composing,
      selection: () => this.state.selection.ranges.map(({ anchor, head }) => ({ anchor, head })),
      apply: (changes, _plugin, selection) => this.apply(this.state.update({
        changes, ...selection === undefined ? {} : { selection, effects: placeCaret.of(selection.head) },
      })),
      setMarks: (owner, set, marks) => this.apply(this.state.update({ effects: setMarks.of({ owner, set, marks }) })),
      clearMarks() {},
    }
    let heard: (message: unknown) => void = () => {}
    const reach = { read: true, edit: true, uiRead: true, list: true, verbs: ['ui.decoration', 'ui.command', 'ui.view'] }
    const link = new CoreLink({
      send: message => {
        const { id, action } = message as { id: number, action: string }
        queueMicrotask(() => heard({ v: 1, kind: 'reply', id, ok: true, result: action === 'gate.reach' ? reach : { standing: [] } }))
      },
      listen: next => {
        heard = next
      },
    })
    link.start()
    this.drawer = new Drawer(link, () => [this.instance], () => {})
    this.port = new Port(this.drawer)
  }

  get head(): number {
    return this.state.selection.main.head
  }

  get text(): string {
    return this.state.doc.toString()
  }

  get marks(): Mark[] {
    return [...this.state.field(pluginMarks).owned.get(OWNER)?.get('marks') ?? []]
  }

  // Until the plugin sends nothing more and waits for nothing but marks held back
  async answered(): Promise<void> {
    const { port } = this
    let posted = -1
    for (let quiet = 0; quiet < QUIET; quiet++) {
      if (posted !== port.posted.length || port.waiting !== (port.kept?.length ?? 0)) [posted, quiet] = [port.posted.length, 0]
      await new Promise(resolve => setImmediate(resolve))
    }
  }

  apply(tr: Transaction): void {
    this.state = tr.state
    if (tr.docChanged) {
      this.instance.versions.push(tr.changes)
      this.drawer.changed(this.instance, tr.changes)
      if (this.linked) {
        const links = inlineLinks(parseNote(this.text), 0, this.text.length).map(({ text: { from, to } }, n): Mark => ({ kind: 'link', from, to, id: `l${n}` }))
        this.state = this.state.update({ effects: setMarks.of({ owner: 'links', set: 'links', marks: links }) }).state
      }
    }
    const selection = this.composing ? null : settle(this.state, sets(this.state))
    if (selection !== null) this.state = this.state.update({ selection }).state
  }

  async press(rule: (state: EditorState, given: DecorationSet[]) => TransactionSpec | null): Promise<void> {
    const spec = rule(this.state, sets(this.state))
    if (spec !== null) this.apply(this.state.update(spec))
    await this.answered()
  }

  async click(pos: number): Promise<void> {
    this.apply(this.state.update({ selection: { anchor: pos } }))
    await this.answered()
  }

  altClick(pos: number): void {
    this.apply(this.state.update(revealClick(this.state, pos) ?? { selection: { anchor: pos } }))
  }

  key(char: string): void {
    const pos = typedAt(this.state, sets(this.state), this.head, this.head) ?? this.head
    this.apply(this.state.update({ changes: { from: pos, insert: char }, selection: { anchor: pos + 1 }, userEvent: 'input.type' }))
  }

  // Text typed at the caret a key at a time, the plugin's marks in after each
  async keys(text: string): Promise<void> {
    for (const char of text) {
      this.key(char)
      await this.answered()
    }
  }

  // Text typed with no wait between keys but for the plugin, its marks held back until late keys on, or to the end for null
  async typeFast(text: string, late: number | null): Promise<void> {
    this.port.kept = []
    for (const [at, char] of [...text].entries()) {
      this.key(char)
      await this.answered()
      if (late !== null && at % (late + 1) === late) this.port.release()
    }
    this.port.release()
    this.port.kept = null
    await this.answered()
  }

  // Typed with the text from..to selected, which it replaces
  async over(from: number, to: number, char: string): Promise<void> {
    this.apply(this.state.update({ selection: { anchor: from, head: to } }))
    await this.answered()
    this.apply(this.state.update({ changes: { from, to, insert: char }, selection: { anchor: from + char.length }, userEvent: 'input.type' }))
    await this.answered()
  }

  // An input method composing at the caret, each step over the one before. hetu's rules move nothing until it ends
  async compose(steps: readonly string[]): Promise<void> {
    const from = typedAt(this.state, sets(this.state), this.head, this.head) ?? this.head
    let to = from
    this.composing = true
    for (const step of steps) {
      this.apply(this.state.update({ changes: { from, to, insert: step }, selection: { anchor: from + step.length }, userEvent: 'input.type.compose' }))
      await this.answered()
      to = from + step.length
    }
    this.composing = false
    const selection = settle(this.state, sets(this.state))
    if (selection !== null) this.state = this.state.update({ selection }).state
    await this.answered()
  }

  async paste(text: string): Promise<void> {
    this.apply(this.state.update({ changes: { from: this.head, insert: text }, selection: { anchor: this.head + text.length }, userEvent: 'input.paste' }))
    await this.answered()
  }

  async undo(command: typeof undo): Promise<void> {
    command({ state: this.state, dispatch: tr => this.apply(tr) })
    await this.answered()
  }

  // Another plugin's edit, which leaves the human's caret where it is in the text
  async plugin(changes: { from: number, to?: number, insert?: string }): Promise<void> {
    this.instance.apply(ChangeSet.of(changes, this.state.doc.length), 'other')
    await this.answered()
  }

  async viewport(from: number, to: number): Promise<void> {
    this.drawer.viewport(this.instance, from, to)
    await this.answered()
  }

  // The text as the human sees it: hidden ranges left out and a widget as its text
  get visible(): string {
    let out = ''
    let at = 0
    this.state.field(pluginMarks).drawn.hidden.between(0, this.state.doc.length, (from, to, value) => {
      if (from < at) return
      out += this.state.sliceDoc(at, from) + ((value.spec.widget as { text?: string } | undefined)?.text ?? '')
      at = to
    })
    return out + this.state.sliceDoc(at)
  }

  styled(style: string): string[] {
    return this.marks.flatMap(mark => (mark.kind === 'mark' && mark.style === style ? [this.state.sliceDoc(mark.from, mark.to)] : []))
  }
}

async function opened(text: string, linked = false): Promise<Note> {
  const note = new Note(text, linked)
  const core = fakeCore({ manifest, drawer: note.port })
  cores.push(core)
  expect(await core.start(hiddenMarks)).toEqual({ state: 'ready' })
  note.drawer.viewport(note.instance, 0, text.length)
  await until(() => note.port.posted.includes('editor.decorate'))
  await note.answered()
  return note
}

const left = (state: EditorState, given: DecorationSet[]) => move(state, given, false, false)
const backspace = (state: EditorState, given: DecorationSet[]) => remove(state, given, false)

// Answer 4 for links, D-859: a link typed by hand ends as it was typed and the text after it lands past it
describe('a link typed by hand', () => {
  const REFERENCE = '\n\n[two]: u'
  const LINKS = ['[one](to.md)', '[one](to.md "t")', '[one]( <a b> )', '[one]()', '[two]', '[one][two]', '[two](to.md)']
  const PLACES: [string, string, string][] = [
    ['in the middle of a line', 'x ', ' y'],
    ['inside a word', 'x', 'y'],
    ["at a line's start", '', ' y'],
    ["at a line's end", 'x ', ''],
    ['alone on a line', '', ''],
    ['in a list', '- ', ''],
    ['in a numbered list', '1. ', ''],
    ['in a task', '- [ ] ', ''],
    ['in a quote', '> x ', ''],
    ['in a quoted list', '> - ', ' y'],
    ['in a heading', '## ', ''],
    ['in a heading after text', '# x ', ' y'],
    ['in a table', '| a |\n|---|\n| ', ' |'],
    ['in bold', '**x ', ' y**'],
  ]

  async function typedIn(before: string, after: string, links: string[], linked: boolean): Promise<void> {
    for (const link of links) {
      const note = await opened(before + after + REFERENCE, linked)
      await note.click(before.length)
      for (const [at, char] of [...link + ' z'].entries()) {
        await note.keys(char)
        expect([note.text, note.head]).toEqual([before + (link + ' z').slice(0, at + 1) + after + REFERENCE, before.length + at + 1])
      }
      expect(note.port.posted).not.toContain('editor.edit')
    }
  }

  it.each(PLACES)('is exactly what was typed at every key, the caret after it and so is the text after: %s', async (_place, before, after) => {
    await typedIn(before, after, ['[one](to.md)', '[two]'], true)
  }, 20_000)

  // A saved line of only `> ` is hidden whole, so hetu rests no caret on it. One just typed stays shown until the caret leaves
  it('is so behind a quote marker typed just before it', async () => {
    for (const link of ['[one](to.md)', '[two]']) {
      const note = await opened(REFERENCE, true)
      await note.click(0)
      const typed = `> ${link} z`
      for (const [at, char] of [...typed].entries()) {
        await note.keys(char)
        expect([note.text, note.head]).toEqual([typed.slice(0, at + 1) + REFERENCE, at + 1])
      }
    }
  }, 20_000)

  it.each(LINKS)('is so however it is written and without its link mark: %s', async link => {
    await typedIn('x ', ' y', [link], false)
    await typedIn('x ', ' y', [link], true)
  }, 20_000)

  it.each([null, 1, 2, 3])('is the same typed fast, the marks %s keys late', async late => {
    for (const link of LINKS) {
      const note = await opened(`x  y${REFERENCE}`, true)
      await note.click(2)
      await note.typeFast(`${link} z`, late)
      expect([note.text, note.head]).toEqual([`x ${link} z y${REFERENCE}`, link.length + 4])
    }
  }, 20_000)

  it('shows its markdown until the next key, which hides it', async () => {
    const note = await opened('x ')
    await note.click(2)
    await note.keys('[one](to.md)')
    expect(note.visible).toBe('x [one](to.md)')
    expect(note.styled('link')).toEqual(['[one](to.md)'])
    await note.keys('.')
    expect(note.visible).toBe('x one.')
    expect(note.head).toBe(15)
  })

  it('shows no bracket hidden and no link before its target is whole', async () => {
    const note = await opened('x ')
    await note.click(2)
    for (const char of '[one](to.md') {
      await note.keys(char)
      expect(note.visible).toBe(note.text)
      expect(note.styled('link')).toEqual([])
    }
  })

  it('keeps the caret after it and after the bold around it once that is closed', async () => {
    for (const marker of ['**', '*', '~~', '==']) {
      const note = await opened('x ')
      await note.click(2)
      await note.keys(`${marker}[one](to.md)${marker}`)
      expect(note.text).toBe(`x ${marker}[one](to.md)${marker}`)
      await note.keys(' z')
      expect(note.text).toBe(`x ${marker}[one](to.md)${marker} z`)
      expect(note.visible).toBe('x one z')
    }
  })

  it('is hidden by an Enter after it and by a change elsewhere', async () => {
    const note = await opened('x \n\nrest')
    await note.click(2)
    await note.keys('[one](to.md)\n')
    expect(note.text).toBe('x [one](to.md)\n\n\nrest')
    expect(note.visible).toBe('x one\n\n\nrest')
    const other = await opened('x \n\nrest')
    await other.click(2)
    await other.keys('[one](to.md)')
    await other.click(other.text.length)
    await other.keys('!')
    expect(other.visible).toBe('x one\n\nrest!')
  })

  it('keeps showing while its target is changed at once, until a key past it', async () => {
    const note = await opened('x ')
    await note.click(2)
    await note.keys('[one](to.md)')
    for (let n = 0; n < 4; n++) await note.press(left)
    await note.keys('2')
    await note.keys('3')
    expect([note.text, note.visible, note.head]).toEqual(['x [one](to23.md)', 'x [one](to23.md)', 12])
    await note.press(backspace)
    await note.press(backspace)
    expect([note.text, note.visible, note.head]).toEqual(['x [one](to.md)', 'x [one](to.md)', 10])
    await note.click(14)
    await note.keys('.')
    expect([note.text, note.visible]).toEqual(['x [one](to.md).', 'x one.'])
  })

  it('stays hidden while its text is changed later', async () => {
    const note = await opened('x [one](to.md) y')
    await note.click(5)
    await note.keys('2')
    expect([note.text, note.visible, note.head]).toEqual(['x [on2e](to.md) y', 'x on2e y', 6])
    await note.press(backspace)
    expect([note.text, note.visible, note.head]).toEqual(['x [one](to.md) y', 'x one y', 5])
  })

  it('is still hidden once scrolled out of the range marked and back after a change in its text', async () => {
    const text = `x [one](to.md) y\n\n${'word '.repeat(2000)}`
    const note = await opened(text)
    await note.viewport(0, 10)
    await note.click(5)
    await note.keys('2')
    const hidden = () => note.marks.some(mark => mark.kind === 'hide' && mark.from === 2)
    expect(hidden()).toBe(true)
    await note.viewport(text.length - 10, text.length)
    await until(() => !hidden())
    await note.viewport(0, 10)
    await until(() => note.marks.length > 0)
    expect(hidden()).toBe(true)
  })

  it('goes one key at a time under Backspace as it was typed', async () => {
    const note = await opened('x ', true)
    await note.click(2)
    const link = '[one](to.md)'
    await note.keys(link)
    for (let length = link.length - 1; length >= 0; length--) {
      await note.press(backspace)
      expect([note.text, note.visible, note.head]).toEqual([`x ${link.slice(0, length)}`, `x ${link.slice(0, length)}`, 2 + length])
    }
  })

  // The drawer rests the caret before hidden text, as in answer 4
  it('loses only what is seen under Backspace once it is hidden', async () => {
    const note = await opened('x ')
    await note.click(2)
    await note.keys('[one](to.md) z')
    const texts: string[] = []
    for (let n = 0; n < 4; n++) {
      await note.press(backspace)
      texts.push(note.text)
    }
    expect(texts).toEqual(['x [one](to.md) ', 'x [one](to.md)', 'x [on](to.md)', 'x [o](to.md)'])
  })

  it('is undone and done again a key at a time, the text after it past it', async () => {
    const note = await opened('x ', true)
    await note.click(2)
    const typed = '[one](to.md)'
    await note.keys(typed)
    for (let length = typed.length - 1; length >= 0; length--) {
      await note.undo(undo)
      expect([note.text, note.head]).toEqual([`x ${typed.slice(0, length)}`, 2 + length])
    }
    for (let length = 1; length <= typed.length; length++) {
      await note.undo(redo)
      expect([note.text, note.head]).toEqual([`x ${typed.slice(0, length)}`, 2 + length])
    }
    await note.keys(' z')
    expect(note.text).toBe('x [one](to.md) z')
    for (let n = 0; n < 2 + typed.length; n++) await note.undo(undo)
    expect(note.text).toBe('x ')
  })

  it('shows whole on an Alt+click and takes text typed at its end past it', async () => {
    const note = await opened('x ', true)
    await note.click(2)
    await note.keys('[one](to.md) z')
    note.altClick(4)
    expect([note.visible, note.head]).toEqual(['x [one](to.md) z', 4])
    await note.click(14)
    await note.keys('!')
    expect(note.text).toBe('x [one](to.md)! z')
  })

  it('has nothing to show on an Alt+click on brackets alone', async () => {
    const note = await opened('x [one] y')
    note.altClick(4)
    expect([note.visible, note.head]).toEqual(['x [one] y', 4])
    await note.keys('!')
    expect(note.text).toBe('x [o!ne] y')
  })

  it('is hidden in a note opened with one and pasted text waits as typed text does', async () => {
    const note = await opened('x [one](to.md)')
    expect(note.visible).toBe('x one')
    const other = await opened('x ')
    await other.click(2)
    await other.paste('[one](to.md)')
    expect(other.head).toBe(14)
    await other.keys(' z')
    expect(other.text).toBe('x [one](to.md) z')
  })

  // A missed change moves the run, so after the read again it is known by how it reads and not by where it was
  it('stays hidden with the caret in it through a read again after a change above it was lost', async () => {
    const note = await opened('x\n\n**bold** y')
    await note.click(7)
    expect(note.visible).toBe('x\n\nbold y')
    const reads = note.port.posted.filter(verb => verb === 'editor.read').length
    note.port.lose = true
    await note.plugin({ from: 0, insert: 'up\n' })
    await note.plugin({ from: note.state.doc.length, insert: '!' })
    expect(note.port.posted.filter(verb => verb === 'editor.read').length).toBeGreaterThan(reads)
    expect([note.text, note.visible]).toEqual(['up\nx\n\n**bold** y!', 'up\nx\n\nbold y!'])
  })

  it('waits on through a read again after its marks were refused stale', async () => {
    const note = await opened('x \n\nrest')
    await note.click(2)
    await note.keys('[one](to.md')
    note.port.kept = []
    note.key(')')
    await note.answered()
    // More changes than the drawer keeps, so the marks held back are for a version it no longer knows
    for (let n = 0; n <= MAX_KEPT_VERSIONS; n++) note.instance.apply(ChangeSet.of({ from: note.state.doc.length, insert: '!' }, note.state.doc.length), 'other')
    const reads = note.port.posted.filter(verb => verb === 'editor.read').length
    note.port.release()
    note.port.kept = null
    await note.answered()
    expect(note.port.posted.filter(verb => verb === 'editor.read').length).toBeGreaterThan(reads)
    expect([note.head, note.visible.slice(0, 14)]).toEqual([14, 'x [one](to.md)'])
    await note.keys(' z')
    expect(note.text.slice(0, 16)).toBe('x [one](to.md) z')
    expect(note.visible.slice(0, 7)).toBe('x one z')
  })

  it.each([
    ['its last key', 0],
    ['a change elsewhere while it waits', 1],
  ])('waits on through a read again after a missed version: %s', async (_case, after) => {
    const note = await opened('x \n\nrest')
    await note.click(2)
    await note.keys('[one](to.md')
    if (after === 0) note.port.lose = true
    await note.keys(')')
    note.port.lose = after === 1
    await note.plugin({ from: 16 + after * 2, insert: 'a' })
    await note.plugin({ from: 16, insert: 'b' })
    expect([note.head, note.visible.slice(0, 14)]).toEqual([14, 'x [one](to.md)'])
    await note.keys(' z')
    expect(note.text.slice(0, 16)).toBe('x [one](to.md) z')
    expect(note.visible.slice(0, 7)).toBe('x one z')
  })

  it.each([
    ['below it', (text: string) => ({ from: text.length, insert: '!' })],
    ['above it', () => ({ from: 0, insert: 'y ' })],
    ['in its target', (text: string) => ({ from: text.indexOf('.md'), insert: '2' })],
    ['of another link after it', (text: string) => ({ from: text.length, insert: '[b](c)' })],
  ])("waits on through another plugin's edit %s, before and after its marks pass", async (_where, edit) => {
    for (const held of [false, true]) {
      const note = await opened('x \n\nrest')
      await note.click(2)
      await note.keys('[one](to.m')
      // The pass for this key under way when the link's last one and the edit come
      if (held) note.port.kept = []
      await note.keys('d')
      note.key(')')
      if (!held) await note.answered()
      await note.plugin(edit(note.text))
      note.port.release()
      note.port.kept = null
      await note.answered()
      const before = note.text.slice(0, note.head)
      expect(note.visible.startsWith(before)).toBe(true)
      expect(before.endsWith('.md)')).toBe(true)
      await note.keys(' z')
      expect(note.text.startsWith(`${before} z`)).toBe(true)
      expect(note.visible).toContain('x one z')
    }
  })

  it('is hidden by a key typed while its caret is being asked for, however soon', async () => {
    for (let turns = 0; turns < 24; turns++) {
      const note = await opened('x ')
      await note.click(2)
      await note.keys('[one](to.md')
      note.key(')')
      for (let n = 0; n < turns; n++) await Promise.resolve()
      note.key('z')
      await note.answered()
      expect([note.text, note.visible]).toEqual(['x [one](to.md)z', 'x onez'])
    }
  })

  it("waits on through another plugin's edit above it while its caret is being asked for, however soon", async () => {
    for (let turns = 0; turns < 24; turns++) {
      const note = await opened('x ')
      await note.click(2)
      await note.keys('[one](to.md')
      note.key(')')
      for (let n = 0; n < turns; n++) await Promise.resolve()
      await note.plugin({ from: 0, insert: 'above ' })
      await note.keys('z')
      expect(note.text).toBe('above x [one](to.md)z')
    }
  })

  it('waits with an undo or a redo that leaves the caret after it and is hidden at once by one that does not', async () => {
    const note = await opened('x \n\nrest')
    await note.click(2)
    await note.keys('[one](to.md)')
    await note.undo(undo)
    await note.undo(redo)
    expect([note.visible.slice(0, 14), note.head]).toEqual(['x [one](to.md)', 14])
    await note.click(note.text.length)
    await note.keys('!')
    expect(note.visible).toBe('x one\n\nrest!')
    await note.undo(undo)
    expect(note.visible).toBe('x one\n\nrest')
    await note.click(0)
    await note.undo(redo)
    expect(note.visible).toBe('x one\n\nrest!')
  })

  it("is hidden at once when another plugin puts it in, with the caret elsewhere or before it", async () => {
    const note = await opened('x \n\nrest')
    await note.click(0)
    await note.plugin({ from: 2, insert: '[one](to.md)' })
    expect(note.visible).toBe('x one\n\nrest')
    const other = await opened('x \n\nrest')
    await other.click(2)
    await other.plugin({ from: 2, insert: '[one](to.md)' })
    expect(other.visible).toBe('x one\n\nrest')
    await other.keys('z')
    expect(other.text).toBe('x z[one](to.md)\n\nrest')
  })

  it('waits through a scroll away and back with the caret after it', async () => {
    const text = `x \n\n${'word '.repeat(2000)}`
    const note = await opened(text)
    await note.click(2)
    await note.keys('[one](to.md)')
    await note.viewport(text.length - 10, text.length)
    await note.viewport(0, 20)
    expect([note.visible.slice(0, 14), note.head]).toEqual(['x [one](to.md)', 14])
    await note.keys(' z')
    expect(note.text.slice(0, 16)).toBe('x [one](to.md) z')
  })

  it('is hidden after a click elsewhere by the next scroll or format key, shown until then', async () => {
    for (const then of ['scroll', 'key']) {
      const note = await opened('x \n\nrest')
      await note.click(2)
      await note.keys('[one](to.md)')
      await note.click(note.text.length)
      expect(note.visible).toBe('x [one](to.md)\n\nrest')
      if (then === 'scroll') await note.viewport(1, note.text.length)
      // At a word's end the key changes nothing
      else {
        note.drawer.key('n1', 'Mod-b')
        await note.answered()
      }
      expect([note.text, note.visible]).toEqual(['x [one](to.md)\n\nrest', 'x one\n\nrest'])
    }
  })

  it('waits through any number of passes over its marks', async () => {
    const note = await opened('x ')
    await note.click(2)
    await note.keys('[one](to.md)')
    for (let n = 1; n < 5; n++) await note.viewport(0, n)
    expect([note.visible, note.head]).toEqual(['x [one](to.md)', 14])
  })

  it('asks for the caret only while one waits', async () => {
    const note = await opened('x [a](b) ')
    const reads = () => note.port.posted.filter(verb => verb === 'editor.read').length
    const before = reads()
    await note.click(9)
    await note.keys('some text here')
    await note.viewport(0, 5)
    expect(reads()).toBe(before)
    await note.keys('[one](to.md) and more')
    expect(reads() - before).toBeLessThan(4)
    const linked = reads()
    await note.keys(' **bold** and more')
    // The italic on the way to the closing ** waits too
    expect(reads() - linked).toBeLessThan(6)
  })
})

// A closing marker typed by hand ends its run, so the text after it lands past it as after a link
describe('the other marks typed by hand', () => {
  const RUNS: [string, string, string][] = [
    ['bold', '**b**', 'b'],
    ['bold in underscores', '__b__', 'b'],
    ['italic', '*i*', 'i'],
    ['bold and italic in one', '***b***', 'b'],
    ['strikethrough', '~~s~~', 's'],
    ['inline code', '`c`', 'c'],
    ['highlight', '==h==', 'h'],
    ['a wikilink', '[[to]]', 'to'],
    ['an aliased wikilink', '[[to|a]]', 'a'],
    ['italic in bold', '**b *i***', 'b i'],
    ['a wikilink in bold', '**[[to]]**', 'to'],
  ]

  it.each(RUNS)('is what was typed at every key and hidden by the next one: %s', async (_kind, run, seen) => {
    const note = await opened('x  y')
    await note.click(2)
    for (const [at, char] of [...run].entries()) {
      await note.keys(char)
      expect([note.text, note.head]).toEqual([`x ${run.slice(0, at + 1)} y`, at + 3])
    }
    expect(note.visible).toBe(`x ${run} y`)
    await note.keys(' z')
    expect([note.text, note.visible, note.head]).toEqual([`x ${run} z y`, `x ${seen} z y`, run.length + 4])
    expect(note.port.posted).not.toContain('editor.edit')
  })

  it.each([null, 1, 2, 3])('is the same typed fast, the marks %s keys late', async late => {
    for (const [, run] of RUNS) {
      const note = await opened('x  y')
      await note.click(2)
      await note.typeFast(`${run} z`, late)
      expect([note.text, note.head]).toEqual([`x ${run} z y`, run.length + 4])
    }
  }, 20_000)

  it('keeps two runs in one sentence apart', async () => {
    const note = await opened('')
    await note.keys('**ab** *c* `d`, e')
    expect([note.text, note.visible]).toEqual(['**ab** *c* `d`, e', 'ab c d, e'])
  })

  it('goes on in a run already hidden, by a click at its end or in it', async () => {
    const note = await opened('x **b** y')
    await note.click(5)
    await note.keys('c')
    expect([note.text, note.visible]).toEqual(['x **bc** y', 'x bc y'])
  })

  it('goes one key at a time under Backspace as it was typed', async () => {
    const note = await opened('x ')
    await note.click(2)
    await note.keys('**b**')
    for (const text of ['x **b*', 'x **b', 'x **', 'x *', 'x ']) {
      await note.press(backspace)
      expect(note.text).toBe(text)
    }
  })

  it("hides a run a format key makes at once and steps back into one just typed", async () => {
    const note = await opened('x foo y')
    await note.click(4)
    note.drawer.key('n1', 'Mod-b')
    await note.answered()
    expect([note.text, note.visible]).toEqual(['x **foo** y', 'x foo y'])
    const typed = await opened('x ')
    await typed.click(2)
    await typed.keys('**b**')
    typed.drawer.key('n1', 'Mod-b')
    await typed.answered()
    await typed.keys('c')
    expect(typed.text).toBe('x **bc**')
  })

  // Not runs whose closing marker waits: each lands where it did
  it.each([
    ['a footnote', 'x[^1] z', 'x[^1] z'],
    ['a reference with no definition', '[a][b] z', '[a][b] z'],
  ])('leaves %s as it was', async (_kind, typed, text) => {
    const note = await opened('x ')
    await note.click(2)
    await note.keys(typed)
    expect(note.text).toBe(`x ${text}`)
  })

  it('a task, its box and an x box in a list', async () => {
    for (const typed of ['- [ ] z', '- [x] z']) {
      const note = await opened('')
      await note.keys(typed)
      expect(note.text).toBe(typed)
    }
  })
})

// An image's Markdown, an embed's included, waits as a run does, so no later key lands in its brackets
describe('an image typed by hand', () => {
  // Every key lands where it was typed
  async function typed(note: Note, before: string, text: string, after: string): Promise<void> {
    for (const [at, char] of [...text].entries()) {
      await note.keys(char)
      expect([note.text, note.head]).toEqual([before + text.slice(0, at + 1) + after, before.length + at + 1])
    }
    expect(note.port.posted).not.toContain('editor.edit')
  }

  const IMAGES = ['![a](u)', '![a](u "t")', '![](u)', '![[to]]', '![[x.png|200]]', '![a|200](x.png)', '[![a](u)](v)', '![**b** [[c]] d](u)']
  const PLACES: [string, string, string][] = [
    ['alone on a line', '', ''],
    ["at a line's end", 'x ', ''],
    ['in the middle of a line', 'x ', ' y'],
    ['in a list', '- ', ''],
    ['in a quote', '> ', ''],
    ['in a heading', '## ', ''],
  ]

  it.each(PLACES)('is what was typed at every key and so is the text after: %s', async (_place, before, after) => {
    for (const image of IMAGES) {
      const note = await opened(before + after)
      await note.click(before.length)
      await typed(note, before, `${image} z`, after)
    }
  }, 30_000)

  it.each([null, 1, 2, 3])('is the same typed fast, the marks %s keys late', async late => {
    for (const image of IMAGES) {
      const note = await opened('x  y')
      await note.click(2)
      await note.typeFast(`${image} z`, late)
      expect([note.text, note.head]).toEqual([`x ${image} z y`, image.length + 4])
    }
  }, 30_000)

  it.each([
    ['![a](u)', 'a'],
    ['![[to]]', 'to'],
    ['![**b** [[c]] d](u)', 'b c d'],
  ])('shows all of %s until the next key, which hides it', async (image, seen) => {
    const note = await opened('x ')
    await note.click(2)
    await note.keys(image)
    expect(note.visible).toBe(`x ${image}`)
    await note.keys(' z')
    expect([note.text, note.visible]).toEqual([`x ${image} z`, `x ${seen} z`])
  })

  it('is hidden in a note opened with one', async () => {
    const note = await opened('x ![a](u) ![[to]] y')
    expect(note.visible).toBe('x a to y')
  })

  it('is what was typed over a selection', async () => {
    for (const [image, last] of [['![a](u', ')'], ['![[to]', ']']] as const) {
      const note = await opened('x old y')
      await note.click(2)
      await note.over(2, 5, image[0]!)
      await note.keys(image.slice(1) + last)
      await typed(note, `x ${image}${last}`, ' z', ' y')
    }
    // The closing marker itself over a selection
    const note = await opened('x ![a](uold y')
    await note.over(8, 11, ')')
    await typed(note, 'x ![a](u)', ' z', ' y')
  })

  it('goes one key at a time under Backspace right after it, and waits again once closed again', async () => {
    for (const image of ['![a](u)', '![[to]]']) {
      const note = await opened('x ')
      await note.click(2)
      await note.keys(image)
      await note.press(backspace)
      expect([note.text, note.head]).toEqual([`x ${image.slice(0, -1)}`, image.length + 1])
      await typed(note, `x ${image.slice(0, -1)}`, `${image.at(-1)} z`, '')
    }
  })

  it('takes what an input method composes right after it', async () => {
    for (const image of ['![a](u)', '![[to]]']) {
      const note = await opened('x ')
      await note.click(2)
      await note.keys(image)
      await note.compose(['n', 'に', 'にほ', '日本'])
      expect([note.text, note.head]).toEqual([`x ${image}日本`, image.length + 4])
    }
  })

  it('pasted stays as pasted and the text typed after it lands after it', async () => {
    for (const image of IMAGES) {
      const note = await opened('x ')
      await note.click(2)
      await note.paste(image)
      expect([note.text, note.head]).toEqual([`x ${image}`, image.length + 2])
      await typed(note, `x ${image}`, ' z', '')
    }
  }, 30_000)

  // Keys drawn at random, images' own letters among them, from a seed so a failure runs again
  it('keeps every key of random typing where it was typed', async () => {
    const PIECES = ['a', 'b', ' ', ' ', 'z', '!', '[', ']', '(', ')', '![a](u)', '![[to]]', '**b**', '[[c]]', '\n']
    let seed = 1
    const pick = () => PIECES[(seed = seed * 48271 % 2147483647) % PIECES.length]!
    const wrong: string[] = []
    for (let run = 0; run < 40; run++) {
      let text = ''
      while (text.length < 30) text += pick()
      const note = await opened('')
      for (const [at, char] of [...text].entries()) {
        await note.keys(char)
        if (note.text === text.slice(0, at + 1) && note.head === at + 1) continue
        // What was typed, what the note holds and where the caret is, which belongs at the end of what was typed
        wrong.push(JSON.stringify({ typed: text.slice(0, at + 1), text: note.text, caret: note.head, at: at + 1 }))
        break
      }
    }
    expect(wrong).toEqual([])
  }, 30_000)
})

// D-301 leaves which line shows while typing open. A line hidden whole takes the next key onto the line above, so a line
// being typed is never hidden whole: a setext underline and a rule wait as a link's target does (D-859) and a lone
// opening marker shows while its line waits, until text follows it. D-301's answer 3 hides each again once the caret
// leaves, which the plugin learns only at its next pass, a change, a viewport moved or a format key, as it hears no
// caret move. The harness puts a key at the caret, so where the key lands passes either way: what proves the cause gone
// is the caret's line never hidden whole and what is visible
describe('a line typed under text or alone', () => {
  // Whether the caret's line is hidden whole, nothing on it shown
  const hiddenWhole = (note: Note) => {
    const line = note.state.doc.lineAt(note.head)
    let at = line.from
    note.state.field(pluginMarks).drawn.hidden.between(line.from, line.to, (from, to, value) => {
      if (value.spec.widget === undefined && from <= at) at = Math.max(at, to)
    })
    return line.to > line.from && at >= line.to
  }
  const lineStyles = (note: Note) => note.marks.flatMap(mark => (mark.kind === 'line' ? [`${mark.style}@${mark.from}`] : []))

  it.each([
    ['==', 'h1'],
    ['--', 'h2'],
  ])('%s under text: the caret\'s line never hidden whole and the line above text while typed, a heading once a key moves the caret off', async (underline, style) => {
    const note = await opened('abc\n')
    await note.click(4)
    for (const [at, char] of [...underline].entries()) {
      await note.keys(char)
      expect(hiddenWhole(note)).toBe(false)
      expect(lineStyles(note)).toEqual([])
      expect([note.text, note.head, note.visible]).toEqual([`abc\n${underline.slice(0, at + 1)}`, 5 + at, note.text])
    }
    await note.keys('\n')
    expect([note.text, note.visible, lineStyles(note)]).toEqual([`abc\n${underline}\n`, 'abc\n\n', [`${style}@0`]])
    await note.keys('z')
    expect(note.text).toBe(`abc\n${underline}\nz`)
  })

  it.each([
    ['==x', 'abc\n==x'],
    ['-- x', 'abc\n-- x'],
    ['- x', 'abc\n- x'],
  ])('%s under text: the caret\'s line never hidden whole nor the line above a heading at any key', async (typed, text) => {
    const note = await opened('abc\n')
    await note.click(4)
    for (const [at, char] of [...typed].entries()) {
      await note.keys(char)
      expect(hiddenWhole(note)).toBe(false)
      expect(lineStyles(note).filter(one => one.startsWith('h'))).toEqual([])
      expect([note.text, note.head]).toEqual([`abc\n${typed.slice(0, at + 1)}`, 5 + at])
    }
    expect(note.text).toBe(text)
  })

  it.each([
    ['***'],
    ['___'],
    ['---'],
  ])('a rule %s typed after a blank line: the caret\'s line never hidden whole while typed, the rule hidden once a key moves the caret off', async rule => {
    const note = await opened('abc\n\n')
    await note.click(5)
    for (const [at, char] of [...rule].entries()) {
      await note.keys(char)
      expect(hiddenWhole(note)).toBe(false)
      expect(lineStyles(note)).toEqual([])
      expect([note.text, note.head]).toEqual([`abc\n\n${rule.slice(0, at + 1)}`, 6 + at])
    }
    expect(note.visible).toBe(note.text)
    await note.keys('\n')
    expect([note.text, note.visible, lineStyles(note)]).toEqual([`abc\n\n${rule}\n`, 'abc\n\n\n', ['rule@5']])
    await note.keys('z')
    expect(note.text).toBe(`abc\n\n${rule}\nz`)
  })

  it.each([
    ['an empty quote', '> ', 'quote'],
    ['an empty heading', '## ', 'h2'],
  ])('%s line: the caret\'s line never hidden whole while its marker is typed, the marker hidden once text follows it', async (_case, marker, style) => {
    for (const before of ['', 'abc\n\n']) {
      const note = await opened(before)
      await note.click(before.length)
      for (const [at, char] of [...marker].entries()) {
        await note.keys(char)
        expect(hiddenWhole(note)).toBe(false)
        expect([note.text, note.head, note.visible]).toEqual([before + marker.slice(0, at + 1), before.length + at + 1, note.text])
      }
      await note.keys('xy')
      expect([note.text, note.head, note.visible]).toEqual([`${before}${marker}xy`, before.length + marker.length + 2, `${before}xy`])
      expect(lineStyles(note)).toContain(`${style}@${before.length}`)
    }
  })

  it.each([
    ['an empty quote', '> '],
    ['an empty heading', '## '],
  ])('%s line emptied by Backspace: the caret\'s line not hidden whole, its marker shown', async (_case, marker) => {
    const note = await opened(`abc\n\n${marker}x`)
    expect(note.visible).toBe('abc\n\nx')
    await note.click(note.text.length)
    await note.press(backspace)
    expect(hiddenWhole(note)).toBe(false)
    expect([note.text, note.visible]).toEqual([`abc\n\n${marker}`, `abc\n\n${marker}`])
    await note.keys('y')
    expect([note.text, note.visible]).toEqual([`abc\n\n${marker}y`, 'abc\n\ny'])
  })

  // D-301, answer 3: the separator of a quote's paragraphs shows only while typed on
  it('a lone > between paragraphs of a quote: shown while typed on, hidden once a key moves the caret off, the other > hidden throughout', async () => {
    const note = await opened('> a')
    await note.click(3)
    await note.keys('\n>')
    expect(hiddenWhole(note)).toBe(false)
    expect([note.text, note.visible]).toEqual(['> a\n>', 'a\n>'])
    await note.keys('\n')
    expect([note.text, note.visible]).toEqual(['> a\n>\n', 'a\n\n'])
    await note.keys('> b')
    expect([note.text, note.visible]).toEqual(['> a\n>\n> b', 'a\n\nb'])
    expect(lineStyles(note)).toEqual(['quote@0', 'quote@4', 'quote@6'])
  })

  // EP-19.39
  it("a saved line of only a heading's opener is shown when the note opens and takes what is typed on it", async () => {
    const note = await opened('abc\n\n## \n\ndef')
    expect(note.visible).toBe('abc\n\n## \n\ndef')
    await note.click(8)
    await note.keys('x')
    expect([note.text, note.head, note.visible]).toEqual(['abc\n\n## x\n\ndef', 9, 'abc\n\nx\n\ndef'])
  })

  it("a line of only a heading's opener stays shown once the caret leaves it", async () => {
    const note = await opened('abc\n\n')
    await note.click(5)
    await note.keys('## ')
    await note.click(0)
    await note.keys('z')
    expect([note.text, note.visible]).toEqual(['zabc\n\n## ', 'zabc\n\n## '])
  })

  it('a lone > not typed on stays hidden while another line is typed', async () => {
    const note = await opened('> a\n>\n> b')
    expect(note.visible).toBe('a\n\nb')
    await note.click(note.text.length)
    await note.keys('c')
    expect([note.text, note.visible]).toEqual(['> a\n>\n> bc', 'a\n\nbc'])
  })
})
