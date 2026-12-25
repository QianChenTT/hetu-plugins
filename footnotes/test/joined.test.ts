import path from 'node:path'
import { EditorState } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import type { Mark } from '../../hetu/core/api/editor.ts'
import { pluginMarks, setMarks } from '../../hetu/core/frontend/editor/editor.ts'
import { hiddenRules, move, settle, typedAt } from '../../hetu/core/frontend/editor/hidden-rules.ts'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import footnotesPlugin from '../src/worker.ts'

// The definitions footnotes hides, put into the drawer's editor state as the bridge puts them there, with the drawer's
// own rules for hidden text acting on them

const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')
const cores: FakeCore[] = []

afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

const sets = (state: EditorState): DecorationSet[] => [state.field(pluginMarks).drawn.hidden]

// The marks footnotes sent for text, in an editor state with the drawer's rules
async function hiddenIn(text: string): Promise<{ state: EditorState, marks: Mark[], drawer: FakeDrawer, instance: string }> {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer })
  cores.push(fake)
  await fake.start(footnotesPlugin)
  const instance = drawer.openNote('a.md', text)
  await until(() => drawer.marks.has(`${instance} definitions`))
  const marks = drawer.marks.get(`${instance} definitions`)!
  const state = EditorState.create({ doc: text, extensions: [pluginMarks, hiddenRules] })
    .update({ effects: setMarks.of({ owner: 'footnotes', set: 'definitions', marks }) }).state
  return { state, marks, drawer, instance }
}

// The text as the human sees it, hidden ranges left out
function visible(state: EditorState): string {
  let out = ''
  let at = 0
  state.field(pluginMarks).drawn.hidden.between(0, state.doc.length, (from, to) => {
    if (from < at) return
    out += state.sliceDoc(at, from)
    at = to
  })
  return out + state.sliceDoc(at)
}

const NOTE = 'Body[^1] here\nmore\n\n[^1]: one\n[^2]: two'

describe('the definitions hidden in the editor', () => {
  it('hides the block ending the note, the text in the file kept', async () => {
    const { state, drawer, instance } = await hiddenIn(NOTE)
    expect(visible(state)).toBe('Body[^1] here\nmore')
    expect(drawer.text(instance)).toBe(NOTE)
  })

  it('rests a caret put inside the block after the last line the human sees', async () => {
    const { state } = await hiddenIn(NOTE)
    for (const pos of [20, 25, NOTE.length]) {
      const moved = settle(state.update({ selection: { anchor: pos } }).state, sets(state))
      expect(moved?.main.head).toBe(18)
    }
  })

  it('puts text typed with the caret at the end of the note before the block, where the caret rests', async () => {
    const { state } = await hiddenIn(NOTE)
    const atEnd = state.update({ selection: { anchor: NOTE.length } }).state
    const rest = settle(atEnd, sets(atEnd))!.main.head
    const typed = atEnd.update({ selection: { anchor: rest } }).state
    const pos = typedAt(typed, sets(typed), rest, rest) ?? rest
    const after = typed.update({ changes: { from: pos, insert: 'x' }, selection: { anchor: pos + 1 } }).state
    expect(visible(after)).toBe('Body[^1] here\nmorex')
    expect(after.doc.toString()).toBe('Body[^1] here\nmorex\n\n[^1]: one\n[^2]: two')
  })

  // EP-19.29
  it('shows a last line emptied above the definitions, the file kept', async () => {
    const text = 'Body[^1]\n\n\n\n[^1]: one'
    const { state } = await hiddenIn(text)
    expect(visible(state)).toBe('Body[^1]\n\n')
    expect(state.doc.toString()).toBe(text)
  })

  it('leaves the caret after the last character the human sees on a right arrow there', async () => {
    const { state } = await hiddenIn(NOTE)
    const at = state.update({ selection: { anchor: 18 } }).state
    const moved = at.update(move(at, sets(at), true, false)).state
    expect(settle(moved, sets(moved))?.main.head ?? moved.selection.main.head).toBe(18)
  })

  it('hides again for the version a change made, the block grown by a definition typed in the view', async () => {
    const { drawer, instance } = await hiddenIn(NOTE)
    drawer.type(instance, { from: NOTE.length, insert: '\n[^3]: three' })
    await until(() => ((drawer.marks.get(`${instance} definitions`)?.[0] as { to?: number } | undefined)?.to ?? 0) === NOTE.length + 12)
    expect(drawer.marks.get(`${instance} definitions`)).toEqual([{ kind: 'hide', from: 18, to: NOTE.length + 12, group: 'definitions', edge: 'close' }])
  })

  it('hides nothing once the note ends in text again', async () => {
    const { drawer, instance } = await hiddenIn(NOTE)
    drawer.type(instance, { from: NOTE.length, insert: '\nafter' })
    await until(() => drawer.marks.get(`${instance} definitions`)?.length === 0)
  })
})
