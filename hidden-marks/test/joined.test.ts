import path from 'node:path'
import { ChangeSet, EditorState, type Transaction, type TransactionSpec } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import type { Mark } from '../../hetu/core/api/editor.ts'
import { pluginMarks, revealClick, setMarks } from '../../hetu/core/frontend/editor/editor.ts'
import { markdownSupport } from '../../hetu/core/frontend/editor/markdown.ts'
import { hiddenRules, move, placeCaret, remove, settle, typedAt } from '../../hetu/core/frontend/editor/hidden-rules.ts'
import { history, redo, undo } from '../../hetu/node_modules/@codemirror/commands/dist/index.js'
import { mapThrough } from '../../hetu/core/frontend/editor/versions.ts'
import type { Editor } from '../../hetu/core/sdk/editor.ts'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { inlineLinks, parseNote } from '../../links/src/markdown.ts'
import hiddenMarks from '../src/worker.ts'

// The ten answers of 2026-11-09 against the real hidden-marks plugin: its worker runs on the fake core, its marks go
// into the drawer's editor state as the bridge puts them there and the drawer's own rules act on them. The DOM's part
// (a real Alt+mouse click, where Chromium puts typed text, the clipboard, the popover) is the Electron case in
// hetu's core/test/e2e/drawer.test.ts

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const OWNER = 'hidden-marks'
const cores: FakeCore[] = []

afterEach(async () => {
  for (const core of cores.splice(0)) await core.close()
})

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, ms = 2000): Promise<void> {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('nothing arrived in time')
    await tick(5)
  }
}

type Told = { version: number, changes: unknown }
type Asked = { version: number, changes: unknown, selection?: { anchor: number, head: number } }

// The fake drawer, also keeping each change it told the plugin and each edit the plugin asked for, so the test's editor
// state takes the plugin's edits as hetu's drawer applies them
class Watched extends FakeDrawer {
  readonly told: Told[] = []
  readonly requested: Asked[] = []

  override fresh(): Editor {
    const editor = super.fresh()
    const connect = editor.connect.bind(editor)
    editor.connect = transport => connect({
      post: message => {
        const call = message as { verb?: string, args?: Asked }
        if (call.verb === 'editor.edit' && call.args !== undefined) this.requested.push(call.args)
        transport.post(message)
      },
      listen: next => transport.listen(message => {
        const event = message as { topic?: string } & Told
        if (event.topic === 'editor.changed') this.told.push({ version: event.version, changes: event.changes })
        next(message)
      }),
    })
    return editor
  }
}

const sets = (state: EditorState): DecorationSet[] => [state.field(pluginMarks).drawn.hidden]

// The state once the drawer's settling ran, as it does after every update
function settled(state: EditorState): EditorState {
  const selection = settle(state, sets(state))
  return selection === null ? state : state.update({ selection }).state
}

// One open note: the drawer's editor state for it beside the fake drawer's copy the plugin reads
class Note {
  state: EditorState
  version = 0
  readonly drawer: Watched
  readonly instance: string
  // Whether the links plugin marks the note's links too
  readonly linked: boolean

  constructor(drawer: Watched, instance: string, text: string, linked: boolean) {
    this.drawer = drawer
    this.instance = instance
    this.linked = linked
    // Each key its own step of undo
    this.state = EditorState.create({ doc: text, extensions: [history({ newGroupDelay: 0 }), markdownSupport(), pluginMarks, hiddenRules] })
  }

  get head(): number {
    return this.state.selection.main.head
  }

  get marks(): Mark[] {
    return this.drawer.marks.get(`${this.instance} marks`) ?? []
  }

  // The plugin's edits applied as the drawer applies them, a cursor it placed kept, until the plugin's marks are for the
  // note as it is and nothing more comes
  async answered(): Promise<void> {
    const key = `${this.instance} marks`
    for (let quiet = 0; quiet < 3;) {
      await until(() => {
        this.edits()
        return this.drawer.versions.get(key) === this.version
      })
      await tick(10)
      quiet = this.edits() || this.drawer.versions.get(key) !== this.version ? 0 : quiet + 1
    }
    this.draw(this.marks)
  }

  private draw(marks: Mark[]): void {
    const effects = [setMarks.of({ owner: OWNER, set: 'marks', marks })]
    if (this.linked) {
      const links = inlineLinks(parseNote(this.text), 0, this.text.length).map(({ text: { from, to } }, n): Mark => ({ kind: 'link', from, to, id: `l${n}` }))
      effects.push(setMarks.of({ owner: 'links', set: 'links', marks: links }))
    }
    this.state = settled(this.state.update({ effects }).state)
  }

  // A change the drawer told past this state's version is the plugin's edit
  private edits(): boolean {
    let any = false
    for (const told of this.drawer.told.filter(one => one.version > this.version).sort((a, b) => a.version - b.version)) {
      if (told.version !== this.version + 1) break
      const asked = this.drawer.requested.find(one => one.version === this.version && JSON.stringify(one.changes) === JSON.stringify(told.changes))
      const selection = asked?.selection
      const spec: TransactionSpec = { changes: ChangeSet.fromJSON(told.changes), ...selection === undefined ? {} : { selection, effects: placeCaret.of(selection.head) } }
      this.state = settled(this.state.update(spec).state)
      this.version++
      any = true
    }
    return any
  }

  // A human change: the state updated and settled, the fake drawer told
  private human(spec: TransactionSpec): void {
    this.apply(this.state.update(spec))
  }

  private apply(tr: Transaction): void {
    this.state = settled(tr.state)
    if (!tr.docChanged) return
    this.drawer.type(this.instance, tr.changes)
    this.version++
  }

  async press(rule: (state: EditorState, given: DecorationSet[]) => TransactionSpec | null): Promise<void> {
    const spec = rule(this.state, sets(this.state))
    if (spec !== null) this.human(spec)
    await this.answered()
  }

  // A click at pos, plain
  click(pos: number): void {
    this.human({ selection: { anchor: pos } })
  }

  select(anchor: number, head: number): void {
    this.human({ selection: { anchor, head } })
  }

  // An Alt+click at pos as the drawer's mousedown handler applies it, or a plain click when it reveals nothing
  altClick(pos: number): void {
    const spec = revealClick(this.state, pos)
    this.human(spec ?? { selection: { anchor: pos } })
  }

  // Text typed one key at a time at the caret, the first at chromium when given, where Chromium puts it, each moved
  // where the drawer moves it. The plugin answers each key
  async type(text: string, chromium?: number): Promise<void> {
    let at = chromium
    for (const char of text) {
      const lands = at ?? this.head
      const pos = typedAt(this.state, sets(this.state), lands, lands) ?? lands
      this.human({ changes: { from: pos, insert: char }, selection: { anchor: pos + 1 }, userEvent: 'input.type' })
      at = undefined
      await this.answered()
    }
  }

  // Text typed at the caret a key at a time, the plugin's marks in after each
  async keys(text: string): Promise<void> {
    for (const char of text) {
      const pos = typedAt(this.state, sets(this.state), this.head, this.head) ?? this.head
      this.human({ changes: { from: pos, insert: char }, selection: { anchor: pos + 1 }, userEvent: 'input.type' })
      await until(() => this.drawer.versions.get(`${this.instance} marks`) === this.version)
      this.draw(this.marks)
    }
  }

  // Text typed at the caret with the plugin's marks each late keys behind, or none of them before the last key for null
  async typeFast(text: string, late: number | null): Promise<void> {
    const behind: { marks: Mark[], changes: ChangeSet[] }[] = []
    for (const char of text) {
      const pos = typedAt(this.state, sets(this.state), this.head, this.head) ?? this.head
      const spec = { changes: { from: pos, insert: char }, selection: { anchor: pos + 1 }, userEvent: 'input.type' }
      const { changes } = this.state.update(spec)
      for (const one of behind) one.changes.push(changes)
      this.human(spec)
      if (late === null) continue
      const key = `${this.instance} marks`
      await until(() => this.drawer.versions.get(key) === this.version)
      await tick()
      behind.push({ marks: this.marks, changes: [] })
      const ready = behind.length > late ? behind.shift() : undefined
      if (ready !== undefined) this.draw(ready.changes.reduce((marks, one) => mapThrough(marks, one), ready.marks))
    }
    await this.answered()
  }

  async undo(command: typeof undo): Promise<void> {
    command({ state: this.state, dispatch: tr => this.apply(tr) })
    await this.answered()
  }

  paste(text: string): void {
    this.human({ changes: { from: this.head, insert: text }, selection: { anchor: this.head + text.length }, userEvent: 'input.paste' })
  }

  // A format key: the human's press sent with the selection, then the plugin's edit back
  async format(command: string): Promise<void> {
    const { anchor, head } = this.state.selection.main
    expect(this.drawer.command(command, this.instance, [{ anchor, head }])).toBe(true)
    await tick(20)
    await this.answered()
  }

  get text(): string {
    return this.state.doc.toString()
  }

  // The text as the human sees it: hidden ranges left out, a widget as its text and a task as its box
  get visible(): string {
    let out = ''
    let at = 0
    this.state.field(pluginMarks).drawn.hidden.between(0, this.state.doc.length, (from, to, value) => {
      if (from < at) return
      const widget = value.spec.widget as { text?: string, checked?: boolean } | undefined
      out += this.state.sliceDoc(at, from) + (widget?.checked === undefined ? widget?.text ?? '' : widget.checked ? '☑' : '☐')
      at = to
    })
    return out + this.state.sliceDoc(at)
  }

  // What a copy takes: the selection as the drawer settled it
  get copied(): string {
    const { from, to } = this.state.selection.main
    return this.state.sliceDoc(from, to)
  }

  styled(style: string): string[] {
    return this.marks.flatMap(mark => (mark.kind === 'mark' && mark.style === style ? [this.state.sliceDoc(mark.from, mark.to)] : []))
  }
}

async function opened(text: string, linked = false): Promise<Note> {
  const drawer = new Watched()
  const core = fakeCore({ manifest, drawer })
  cores.push(core)
  expect(await core.start(hiddenMarks)).toEqual({ state: 'ready' })
  const note = new Note(drawer, drawer.openNote('notes/a.md', text), text, linked)
  await until(() => drawer.marks.has(`${note.instance} marks`))
  await note.answered()
  return note
}

const right = (state: EditorState, given: DecorationSet[]) => move(state, given, true, false)
const shiftRight = (state: EditorState, given: DecorationSet[]) => move(state, given, true, true)
const left = (state: EditorState, given: DecorationSet[]) => move(state, given, false, false)
const backspace = (state: EditorState, given: DecorationSet[]) => remove(state, given, false)

// x **bold** y: the markers at 2-4 and 8-10, the word at 4-8
const BOLD = 'x **bold** y'

describe('answer 1: syntax stays hidden with the cursor inside an element', () => {
  it('keeps the markers hidden at every place the cursor can be put in the element and at its edges', async () => {
    const note = await opened(BOLD)
    expect(note.visible).toBe('x bold y')
    for (let pos = 2; pos <= 10; pos++) {
      note.click(pos)
      expect(note.visible).toBe('x bold y')
    }
    note.click(6)
    await note.type('e')
    expect(note.text).toBe('x **boeld** y')
    expect(note.visible).toBe('x boeld y')
  })
})

describe('answer 2: Alt+click shows the element under the pointer', () => {
  it.each([
    ['bold', BOLD, 6, 'x **bold** y'],
    ['italic', 'x *it* y', 4, 'x *it* y'],
    ['strikethrough', 'x ~~st~~ y', 5, 'x ~~st~~ y'],
    ['inline code', 'x `co` y', 4, 'x `co` y'],
    ['highlight', 'x ==hi== y', 5, 'x ==hi== y'],
    ['a heading, from its text', '## Title', 5, '## Title'],
    ['a quote, from its text', '> said', 4, '> said'],
    ['a link, its target too', 'x [text](https://e.com) y', 5, 'x [text](https://e.com) y'],
  ])('shows %s whole and leaves the cursor where it was clicked', async (_kind, text, pos, shown) => {
    const note = await opened(text)
    expect(note.visible).not.toBe(text)
    note.altClick(pos)
    expect(note.visible).toBe(shown)
    expect(note.head).toBe(pos)
  })

  it('shows only the element clicked, never another beside it', async () => {
    const note = await opened('**a** and **b**')
    note.altClick(3)
    expect(note.visible).toBe('**a** and b')
  })

  it('shows the innermost element when one holds another', async () => {
    const note = await opened('**bold *it* end**')
    note.altClick(9)
    expect(note.visible).toBe('bold *it* end')
  })
})

describe('answer 3: hidden again when the cursor leaves the element', () => {
  it('stays shown while the cursor moves and types inside it, hides once it leaves and stays hidden when it comes back', async () => {
    const note = await opened(BOLD)
    note.altClick(6)
    await note.type('X')
    expect(note.text).toBe('x **boXld** y')
    await note.press(right)
    expect(note.visible).toBe('x **boXld** y')
    note.click(12)
    expect(note.visible).toBe('x boXld y')
    note.click(6)
    expect(note.visible).toBe('x boXld y')
  })

  it('hides it again when an arrow takes the cursor out', async () => {
    const note = await opened(BOLD)
    note.altClick(9)
    for (let i = 0; i < 3; i++) await note.press(right)
    expect(note.head).toBe(12)
    expect(note.visible).toBe('x bold y')
  })
})

describe("answer 4: typing at a run's end continues it, the format key gets out, the arrows only move", () => {
  it('keeps text typed at the end of a run in the run', async () => {
    const note = await opened(BOLD)
    note.click(10)
    expect(note.head).toBe(8)
    await note.type('er')
    expect(note.text).toBe('x **bolder** y')
    expect(note.styled('strong')).toEqual(['**bolder**'])
  })

  it("steps out with the run's own key, so text typed next is plain even where Chromium puts it before the closer", async () => {
    const note = await opened(BOLD)
    note.click(10)
    await note.format('bold')
    expect(note.text).toBe(BOLD)
    expect(note.head).toBe(10)
    expect(note.visible).toBe('x bold y')
    // Chromium puts the first key before the hidden closer at 8 and the drawer moves it to the placed caret
    await note.type(' next', 8)
    expect(note.text).toBe('x **bold** next y')
    expect(note.styled('strong')).toEqual(['**bold**'])
  })

  it('steps back in with the same key', async () => {
    const note = await opened(BOLD)
    note.click(10)
    await note.format('bold')
    await note.format('bold')
    expect(note.head).toBe(8)
    await note.type('X')
    expect(note.text).toBe('x **boldX** y')
  })

  it("moves the cursor with the right arrow at a run's end and changes nothing", async () => {
    const note = await opened(BOLD)
    note.click(8)
    await note.press(right)
    expect(note.head).toBe(11)
    expect(note.text).toBe(BOLD)
    expect(note.drawer.requested).toEqual([])
  })
})

describe('answer 5: markers hide once the closing marker is typed', () => {
  it('shows an unclosed **word as typed and hides both markers once ** closes it', async () => {
    const note = await opened('x ')
    note.click(2)
    await note.type('**word')
    expect(note.visible).toBe('x **word')
    expect(note.marks.filter(mark => mark.kind === 'hide')).toEqual([])
    await note.type(' more')
    expect(note.visible).toBe('x **word more')
    note.click(note.text.length)
    await note.type('**')
    expect(note.text).toBe('x **word more**')
    expect(note.visible).toBe('x word more')
    expect(note.styled('strong')).toEqual(['**word more**'])
  })

  // D-648: one key short of the bold closer CommonMark reads *word* as italic, kept as built
  it('shows x *word in italics one key short of the closer and bold with every marker hidden after it', async () => {
    const note = await opened('x ')
    note.click(2)
    await note.type('**word*')
    expect(note.text).toBe('x **word*')
    expect(note.visible).toBe('x *word')
    expect(note.styled('em')).toEqual(['*word*'])
    expect(note.styled('strong')).toEqual([])
    expect(note.marks.flatMap(mark => (mark.kind === 'hide' ? [[mark.from, mark.to]] : []))).toEqual([[3, 4], [8, 9]])
    await note.type('*')
    expect(note.text).toBe('x **word**')
    expect(note.visible).toBe('x word')
    expect(note.styled('strong')).toEqual(['**word**'])
    expect(note.styled('em')).toEqual([])
    expect(note.marks.flatMap(mark => (mark.kind === 'hide' ? [[mark.from, mark.to]] : []))).toEqual([[2, 4], [8, 10]])
  })
})

describe('answer 6: deleting the last visible character of a run removes its markers', () => {
  it("takes a run's empty markers in the plugin's edit after the human's Backspace", async () => {
    const note = await opened('x **a** y')
    note.click(5)
    expect(note.head).toBe(5)
    await note.press(backspace)
    expect(note.text).toBe('x  y')
    expect(note.drawer.text(note.instance)).toBe('x  y')
    expect(note.visible).toBe('x  y')
    expect(note.marks).toEqual([])
  })

  it('leaves a run the human typed empty, which was empty before the change', async () => {
    const note = await opened('x ')
    note.click(2)
    await note.type('****')
    expect(note.text).toBe('x ****')
  })
})

describe('answer 7: which syntax hides', () => {
  it.each([
    ['bold', 'a **b** c', 'a b c', 'strong'],
    ['italic', 'a *b* c', 'a b c', 'em'],
    ['highlight', 'a ==b== c', 'a b c', 'highlight'],
    ['a heading', '# Head', 'Head', null],
    ['a bullet, drawn as a dot', '- item', '• item', null],
    ['a quote', '> said', 'said', null],
    ['a horizontal rule', 'a\n\n---\n\nb', 'a\n\n\n\nb', null],
    ["a link's target, its text kept", 'a [text](https://e.com) b', 'a text b', 'link'],
  ])('hides %s', async (_kind, text, visible, style) => {
    const note = await opened(text)
    expect(note.visible).toBe(visible)
    if (style !== null) expect(note.styled(style)).toHaveLength(1)
  })

  it('hides strikethrough, the text struck', async () => {
    const note = await opened('a ~~gone~~ b')
    expect(note.visible).toBe('a gone b')
    expect(note.styled('strike')).toEqual(['~~gone~~'])
  })

  it('hides inline code, the code styled as code', async () => {
    const note = await opened('a `x = 1` b')
    expect(note.visible).toBe('a x = 1 b')
    expect(note.styled('code')).toEqual(['`x = 1`'])
  })

  it("hides a code fence's markers and language, its code shown", async () => {
    const note = await opened('```js\nlet a\n```')
    expect(note.visible.split('\n').filter(line => line.length > 0)).toEqual(['let a'])
  })

  it("has hetu's box in place of a task's marker and leaves tables as typed, as they come later", async () => {
    const note = await opened('- [ ] task\n- [x] done\n\n| a | b |\n| - | - |\n| 1 | 2 |')
    expect(note.visible).toBe('☐task\n☑done\n\n| a | b |\n| - | - |\n| 1 | 2 |')
  })

  it("asks no edit and no click of hetu's box", async () => {
    const note = await opened('- [ ] task **b**')
    expect(note.drawer.clickBox(note.instance, 0)).toBe(true)
    await until(() => note.drawer.versions.get(`${note.instance} marks`) === 1)
    await tick(20)
    expect(note.drawer.text(note.instance)).toBe('- [x] task **b**')
    expect(note.drawer.requested).toEqual([])
    expect(note.marks.some(mark => mark.kind === 'link')).toBe(false)
  })
})

describe('answer 8: copying gives the markdown', () => {
  it('copies an element held whole with its markers, however its visible text was selected', async () => {
    const note = await opened(BOLD)
    note.select(4, 8)
    expect(note.copied).toBe('**bold**')
    note.select(0, 12)
    expect(note.copied).toBe(BOLD)
    note.click(4)
    for (let i = 0; i < 4; i++) await note.press(shiftRight)
    expect(note.copied).toBe('**bold**')
  })

  // Y16, D-647
  it('copies part of an element as what was selected, the visible text without markers', async () => {
    const note = await opened('x **bold text** y')
    note.select(4, 8)
    expect(note.copied).toBe('bold')
    note.select(9, 13)
    expect(note.copied).toBe('text')
  })
})

describe('answer 9: the settings choose which elements hide', () => {
  it("shows bold's markers while Bold is unticked, every other element still hidden, and hides them once ticked", async () => {
    const note = await opened('x **bold** y\nx [link](https://e.com) y')
    const settings = note.drawer.instances().find(one => one.view === 'settings')!.instance
    // The box's change as the popover sends it, then the plugin's marks drawn again until the note looks as expected
    const choose = async (hides: boolean, looks: string) => {
      note.drawer.emit({ topic: 'view.event', instance: settings, node: 'hide-bold', type: 'change', value: hides })
      await until(() => {
        note.state = settled(note.state.update({ effects: setMarks.of({ owner: OWNER, set: 'marks', marks: note.marks }) }).state)
        return note.visible === looks
      })
    }
    await choose(false, 'x **bold** y\nx link y')
    expect(note.styled('strong')).toEqual(['**bold**'])
    await choose(true, 'x bold y\nx link y')
  })
})

describe('callouts', () => {
  const CALLOUT = '> [!note]- Title\n> body'

  it("hides the [!type] and fold sign, the title and body shown", async () => {
    const note = await opened(CALLOUT)
    expect(note.visible).toBe('Title\nbody')
  })

  it('keeps the marker hidden at every place the cursor can be put on the first line', async () => {
    const note = await opened(CALLOUT)
    for (let pos = 0; pos <= 16; pos++) {
      note.click(pos)
      expect(note.visible).toBe('Title\nbody')
    }
  })

  it('shows the whole callout on an Alt+click in its title and leaves the cursor there', async () => {
    const note = await opened(CALLOUT)
    note.altClick(13)
    expect(note.visible).toBe(CALLOUT)
    expect(note.head).toBe(13)
  })

  it('keeps text typed in the title in the title, the marker still hidden', async () => {
    const note = await opened(CALLOUT)
    note.click(16)
    await note.type('s')
    expect(note.text).toBe('> [!note]- Titles\n> body')
    expect(note.visible).toBe('Titles\nbody')
  })
})

describe('a callout with no title', () => {
  it('shows its type as the title, the marker hidden at every place the cursor can be put', async () => {
    const note = await opened('> [!note]\n> body')
    expect(note.visible).toBe('Note\nbody')
    for (let pos = 0; pos <= 9; pos++) {
      note.click(pos)
      expect(note.visible).toBe('Note\nbody')
    }
  })

  it('shows the whole callout on an Alt+click in its body', async () => {
    const note = await opened('> [!note]\n> body')
    note.altClick(13)
    expect(note.visible).toBe('> [!note]\n> body')
  })

  it('takes a title typed after the marker in place of the type', async () => {
    const note = await opened('> [!note]\n> body')
    note.click(9)
    await note.type(' T')
    expect(note.text).toBe('> [!note] T\n> body')
    expect(note.visible).toBe('T\nbody')
  })
})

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
    ['in a quote', '> ', ''],
    ['in a quoted list', '> - ', ' y'],
    ['in a heading', '## ', ''],
    ['in a heading after text', '# x ', ' y'],
    ['in a table', '| a |\n|---|\n| ', ' |'],
    ['in bold', '**x ', ' y**'],
  ]

  async function typedIn(before: string, after: string, links: string[], linked: boolean): Promise<void> {
    for (const link of links) {
      const note = await opened(before + after + REFERENCE, linked)
      note.click(before.length)
      for (const [at, char] of [...link + ' z'].entries()) {
        await note.keys(char)
        expect([note.text, note.head]).toEqual([before + (link + ' z').slice(0, at + 1) + after + REFERENCE, before.length + at + 1])
      }
      expect(note.drawer.requested).toEqual([])
    }
  }

  it.each(PLACES)('is exactly what was typed at every key, the caret after it and so is the text after: %s', async (_place, before, after) => {
    await typedIn(before, after, ['[one](to.md)', '[two]'], true)
  }, 20_000)

  it.each(LINKS)('is so however it is written and without its link mark: %s', async link => {
    await typedIn('x ', ' y', [link], false)
    await typedIn('x ', ' y', [link], true)
  }, 20_000)

  it.each([null, 1, 2, 3])('is the same typed fast, the marks %s keys late', async late => {
    for (const link of LINKS) {
      const note = await opened(`x  y${REFERENCE}`, true)
      note.click(2)
      await note.typeFast(`${link} z`, late)
      expect([note.text, note.head]).toEqual([`x ${link} z y${REFERENCE}`, link.length + 4])
    }
  }, 20_000)

  it('shows its markdown until the next key, which hides it', async () => {
    const note = await opened('x ')
    note.click(2)
    await note.keys('[one](to.md)')
    expect(note.visible).toBe('x [one](to.md)')
    expect(note.styled('link')).toEqual(['[one](to.md)'])
    await note.keys('.')
    expect(note.visible).toBe('x one.')
    expect(note.head).toBe(15)
  })

  it('shows no bracket hidden and no link before its target is whole', async () => {
    const note = await opened('x ')
    note.click(2)
    for (const char of '[one](to.md') {
      await note.keys(char)
      expect(note.visible).toBe(note.text)
      expect(note.styled('link')).toEqual([])
    }
  })

  it('keeps the caret after it when bold around it is closed, whose run is then continued', async () => {
    for (const marker of ['**', '*', '~~', '==']) {
      const note = await opened('x ')
      note.click(2)
      await note.keys(`${marker}[one](to.md)${marker}`)
      expect(note.text).toBe(`x ${marker}[one](to.md)${marker}`)
      await note.keys('z')
      expect(note.text).toBe(`x ${marker}[one](to.md)z${marker}`)
      expect(note.visible).toBe('x onez')
    }
  })

  it('is hidden by an Enter after it and by a change elsewhere', async () => {
    const note = await opened('x \n\nrest')
    note.click(2)
    await note.keys('[one](to.md)\n')
    expect(note.text).toBe('x [one](to.md)\n\n\nrest')
    expect(note.visible).toBe('x one\n\n\nrest')
    const other = await opened('x \n\nrest')
    other.click(2)
    await other.keys('[one](to.md)')
    other.click(other.text.length)
    await other.keys('!')
    expect(other.visible).toBe('x one\n\nrest!')
  })

  it('keeps showing while its target is changed at once, until a key past it', async () => {
    const note = await opened('x ')
    note.click(2)
    await note.keys('[one](to.md)')
    for (let n = 0; n < 4; n++) await note.press(left)
    await note.keys('2')
    await note.keys('3')
    expect([note.text, note.visible, note.head]).toEqual(['x [one](to23.md)', 'x [one](to23.md)', 12])
    await note.press(backspace)
    await note.press(backspace)
    expect([note.text, note.visible, note.head]).toEqual(['x [one](to.md)', 'x [one](to.md)', 10])
    note.click(14)
    await note.keys('.')
    expect([note.text, note.visible]).toEqual(['x [one](to.md).', 'x one.'])
  })

  it('stays hidden while its text is changed later', async () => {
    const note = await opened('x [one](to.md) y')
    note.click(5)
    await note.keys('2')
    expect([note.text, note.visible, note.head]).toEqual(['x [on2e](to.md) y', 'x on2e y', 6])
    await note.press(backspace)
    expect([note.text, note.visible, note.head]).toEqual(['x [one](to.md) y', 'x one y', 5])
  })

  it('is still hidden once scrolled out of the range marked and back after a change in its text', async () => {
    const text = `x [one](to.md) y\n\n${'word '.repeat(2000)}`
    const note = await opened(text)
    note.drawer.viewport(note.instance, 0, 10)
    note.click(5)
    await note.keys('2')
    const hidden = () => note.marks.some(mark => mark.kind === 'hide' && mark.from === 2)
    expect(hidden()).toBe(true)
    note.drawer.viewport(note.instance, text.length - 10, text.length)
    await until(() => !hidden())
    note.drawer.viewport(note.instance, 0, 10)
    await until(() => note.marks.length > 0)
    expect(hidden()).toBe(true)
  })

  it('goes one key at a time under Backspace as it was typed', async () => {
    const note = await opened('x ', true)
    note.click(2)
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
    note.click(2)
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
    note.click(2)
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
    note.click(2)
    await note.keys('[one](to.md) z')
    note.altClick(4)
    expect([note.visible, note.head]).toEqual(['x [one](to.md) z', 4])
    note.click(14)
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
    other.click(2)
    other.paste('[one](to.md)')
    await other.answered()
    expect(other.head).toBe(14)
    await other.keys(' z')
    expect(other.text).toBe('x [one](to.md) z')
  })
})

// Every mark but a link keeps answer 4 and every other bracket its place
describe('the marks beside links, typed by hand', () => {
  it.each([
    ['bold', '**b** z', '**b z**'],
    ['italic', '*i* z', '*i z*'],
    ['strikethrough', '~~s~~ z', '~~s z~~'],
    ['inline code', '`c` z', '`c z`'],
    ['highlight', '==h== z', '==h z=='],
    ['a wikilink', '[[to]] z', '[[to z]]'],
    ['an aliased wikilink', '[[to|a]] z', '[[to|a z]]'],
    ['an image', '![a](u) z', '![a(u) z]'],
    ['an embed', '![[to]] z', '![[to z]]'],
    ['a footnote', 'x[^1] z', 'x[^1] z'],
    ['a reference with no definition', '[a][b] z', '[a][b] z'],
  ])('%s', async (_kind, typed, text) => {
    const note = await opened('x ')
    note.click(2)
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
