import { syntaxTreeAvailable } from '@codemirror/language'
import { ChangeSet, EditorState } from '@codemirror/state'
import { definePlugin, type PluginContext, type UiNode } from '@hetu/sdk'
import { emptied, type Format, formatKeys, mapper, toggle } from './format.ts'
import { elementKinds, hiddenMarks, keepNearest, kindLabels, markdownSupport, type Named } from './marks.ts'

// Hidden marks as a worker behind the editor bridge. It keeps a copy of each open note's text from editor.read, in
// step with each change list editor.changed brings and read again when a version is missed. It marks the range the
// editor draws and a margin around it, so the bridge's cap on marks holds for a note of any length

// The bridge's cap on one plugin's marks on one note
export const MAX_MARKS = 5000
// Characters marked past each end of the range the editor draws, so a short scroll shows marked text at once
export const MARGIN = 2000
const SET = 'marks'
// Changes held while a read is out. Past it they are dropped and the note is read again
export const MAX_HEARD = 1000
// The characters of an element's start that tell it from others with its node and length, after a read again
const SIGNED = 32
// Where its storage keeps the elements the human chose to show
const SHOWN = 'shown'

// The notes the latest run holds, which its tests count
let held: ReadonlyMap<string, unknown> = new Map()
export const heldNotes = (): number => held.size

type Range = { from: number, to: number }
// An element's group, kept by the node and where it starts and mapped through each change, so the name holds while
// the human types inside the element or above it. After a read again the starts may be off, so the name goes to the
// element that reads the same: its node, its length and its start's characters
type Kept = { name: string, from: number, to: number, sign: string, group: string }
// An element that waits: its span and where the markers right after it end
type Waiting = { name: string, from: number, to: number, end: number }
type Note = {
  // Null until a read lands. A read out holds the changes heard meanwhile up to MAX_HEARD and lost says some were
  // dropped
  state: EditorState | null
  version: number
  reading: boolean
  heard: { version: number, changes: unknown }[]
  lost: boolean
  viewport: Range
  groups: Kept[]
  // Where each change since the last pass ends, as the caret does after a key, and whether it only put text in. None for
  // one in several places
  changed: { at: number, put: boolean }[]
  // The elements whose markers stay shown while the caret is in them or right after, where hiding them would move it.
  // Whether the caret is still there is asked after each pass, since no event says it moved
  waiting: Waiting[]
  asking: boolean
  reread: boolean
  named: number
  drawing: boolean
  again: boolean
}

export default definePlugin({
  async start(ctx: PluginContext) {
    const notes = new Map<string, Note>()
    held = notes
    // The elements the human chose to show, taken from storage only as this plugin writes them
    const saved = await ctx.try(ctx.storage.get({ key: SHOWN }))
    const stored: unknown[] = saved.ok && Array.isArray(saved.value) ? saved.value : []
    const shown = new Set(elementKinds.filter(kind => stored.includes(kind)))

    const fresh = (instance: string, viewport: Range = { from: 0, to: 0 }): Note => {
      const note: Note = {
        state: null, version: 0, reading: false, heard: [], lost: false, viewport, groups: [], changed: [], waiting: [], asking: false, reread: false, named: 0, drawing: false, again: false,
      }
      notes.set(instance, note)
      void read(instance, note)
      return note
    }

    // A change list onto the copy, null when it doesn't fit the text
    const apply = (note: Note, changes: unknown): ChangeSet | null => {
      if (note.state === null) return null
      let set: ChangeSet
      try {
        set = ChangeSet.fromJSON(changes)
        note.state = note.state.update({ changes: set }).state
      } catch {
        return null
      }
      const mapPos = mapper(set)
      const moved = <T extends Range>(one: T): T => ({ ...one, from: mapPos(one.from, 1), to: mapPos(one.to, -1) })
      note.groups = note.groups.map(moved)
      note.waiting = note.waiting.map(one => ({ ...moved(one), end: mapPos(one.end, -1) }))
      note.changed = note.changed.map(one => ({ ...one, at: mapPos(one.at, -1) }))
      const ends: { at: number, put: boolean }[] = []
      set.iterChangedRanges((fromA, toA, _fromB, toB) => void ends.push({ at: toB, put: fromA === toA }))
      if (ends.length === 1) note.changed.push(ends[0]!)
      return set
    }

    // A note closed meanwhile is forgotten. After any other refusal the range and the names stay and the next event
    // reads again
    const read = async (instance: string, note: Note) => {
      note.reread ||= note.state !== null
      Object.assign(note, { state: null, reading: true, heard: [], lost: false, changed: [], waiting: [] })
      const got = await ctx.try(ctx.editor.read(instance))
      if (notes.get(instance) !== note) return
      note.reading = false
      if (!got.ok) return void (got.refused.code === 'not-found' && notes.delete(instance))
      if (note.lost) return void read(instance, note)
      note.state = EditorState.create({ doc: got.value.text, extensions: [markdownSupport()] })
      note.version = got.value.version
      // What changed unheard is not known, so the caret stands for where
      if (note.reread) note.changed = got.value.selection.map(({ head }) => ({ at: head, put: true }))
      const heard = note.heard
      note.heard = []
      for (const { version, changes } of heard) if (!step(instance, note, version, changes)) return
      draw(instance, note)
    }

    // A change at version onto the copy. A version missed reads the text again. False when it did. A run the change
    // emptied loses its markers by an edit made for that version, which the drawer refuses once the human typed there
    const step = (instance: string, note: Note, version: number, changes: unknown): boolean => {
      if (version <= note.version) return true
      const before = note.state
      const set = version === note.version + 1 ? apply(note, changes) : null
      if (before === null || set === null) {
        void read(instance, note)
        return false
      }
      note.version = version
      const gone = emptied(before, set)
      if (gone !== null) void ctx.try(ctx.editor.edit(instance, version, gone.toJSON()))
      return true
    }

    const draw = (instance: string, note: Note) => {
      if (note.drawing) return void (note.again = true)
      if (note.state === null) return
      note.drawing = true
      const state = note.state
      const length = state.doc.length
      const viewport = { from: Math.min(note.viewport.from, length), to: Math.min(note.viewport.to, length) }
      const range = { from: Math.max(0, viewport.from - MARGIN), to: Math.min(length, viewport.to + MARGIN) }
      const signOf = (named: Named) => `${named.to - named.from} ${state.sliceDoc(named.from, Math.min(named.to, named.from + SIGNED))}`
      const reread = note.reread
      const keyOf = (name: string, from: number, sign: string) => (reread ? `${name} ${sign}` : `${name} ${from}`)
      const known = new Map<string, string[]>()
      for (const kept of note.groups) {
        const key = keyOf(kept.name, kept.from, kept.sign)
        known.set(key, [...known.get(key) ?? [], kept.group])
      }
      note.reread = false
      // An element waits from a change that ends in it or right after it. One hidden before a change in it or a deletion
      // right after it stays hidden. A line of its own waits from any change that ends on it, a Backspace included
      // Looked up in sets, as every one of thousands nested around the caret is asked
      const spanOf = (one: Named) => `${one.name} ${one.from} ${one.to}`
      const before = new Set(note.groups.map(kept => (reread ? `${kept.name} ${kept.sign}` : spanOf(kept))))
      const hidden = (named: Named) => before.has(reread ? `${named.name} ${signOf(named)}` : spanOf(named))
      const waited = new Set(note.waiting.map(spanOf))
      const waits = (named: Named, end: number, ownLine: boolean) => waited.has(spanOf(named))
        || note.changed.some(({ at, put }) => at > named.from && at <= end && (ownLine || (put && at >= named.to) || !hidden(named)))
      const waiting = new Map<number, Waiting>()
      const groups: Kept[] = []
      const elements = hiddenMarks(state, [range], named => {
        const sign = signOf(named)
        const group = known.get(keyOf(named.name, named.from, sign))?.shift() ?? `g${++note.named}`
        groups.push({ ...named, sign, group })
        return group
      }, shown, (named, end, ownLine) => {
        const wait = waits(named, end, ownLine)
        if (wait) waiting.set(named.from, { ...named, end })
        return wait
      }, () => {
        note.again = true
      })
      // One past the range marked waits on
      note.waiting = [...waiting.values(), ...note.waiting.filter(one => one.to < range.from || one.from > range.to)]
      note.changed = []
      void ask(instance, note)
      note.groups = groups
      // Text not parsed yet is marked on a later pass
      note.again ||= !syntaxTreeAvailable(state, range.to)
      void ctx.try(ctx.editor.decorate(instance, note.version, SET, keepNearest(elements, viewport, MAX_MARKS))).then(sent => {
        note.drawing = false
        if (notes.get(instance) !== note) return
        if (!sent.ok && sent.refused.code === 'not-found') return void notes.delete(instance)
        if (!sent.ok && sent.refused.code === 'stale') return void read(instance, note)
        if (note.again) {
          note.again = false
          setTimeout(() => draw(instance, note), 0)
        }
      })
    }

    // Whether the caret is still at the elements that wait, those it left marked as any other. A read ahead of the copy is
    // asked again by the pass after its change. It runs only after a pass, which a change, a viewport moved or a format
    // key brings. The plugin hears no caret move, so one left by a click or an arrow key waits shown until one of those
    const ask = async (instance: string, note: Note) => {
      if (note.asking || note.waiting.length === 0) return
      note.asking = true
      const got = await ctx.try(ctx.editor.read(instance))
      note.asking = false
      if (!got.ok || got.value.version !== note.version || notes.get(instance) !== note || note.state === null) return
      const held = note.waiting.filter(one => got.value.selection.some(({ head }) => head > one.from && head <= one.end))
      if (held.length === note.waiting.length) return
      note.waiting = held
      draw(instance, note)
    }

    ctx.editor.on('opened', event => {
      if (event.topic === 'editor.opened') fresh(event.instance, notes.get(event.instance)?.viewport)
    })
    ctx.editor.on('closed', event => {
      if (event.topic === 'editor.closed') notes.delete(event.instance)
    })
    ctx.editor.on('viewport', event => {
      if (event.topic !== 'editor.viewport') return
      const note = notes.get(event.instance)
      if (note === undefined) return void fresh(event.instance, { from: event.from, to: event.to })
      note.viewport = { from: event.from, to: event.to }
      if (note.state === null && !note.reading) void read(event.instance, note)
      else draw(event.instance, note)
    })
    ctx.editor.on('changed', event => {
      if (event.topic !== 'editor.changed') return
      const note = notes.get(event.instance) ?? fresh(event.instance)
      if (note.state !== null) {
        if (step(event.instance, note, event.version, event.changes)) draw(event.instance, note)
      } else if (!note.reading) void read(event.instance, note)
      else if (note.heard.length < MAX_HEARD) note.heard.push({ version: event.version, changes: event.changes })
      else note.lost = true
    })
    // A format key toggles its format at the selection it came with, on the copy at the key's version. A key while the
    // copy is behind or reading goes unanswered
    ctx.editor.on('command', event => {
      if (event.topic !== 'editor.command' || event.instance === null || !Object.hasOwn(formatKeys, event.command)) return
      const note = notes.get(event.instance)
      if (note !== undefined) void ask(event.instance, note)
      const range = event.selection[0]
      if (note === undefined || note.state === null || note.version !== event.version || range === undefined) return
      const made = toggle(note.state, event.command as Format, range)
      if (made !== null) void ctx.try(ctx.editor.edit(event.instance, event.version, made.changes.toJSON(), made.selection))
    })
    // The settings: an item in the status row whose button opens a view with a box for each element, ticked while it
    // hides. A change is stored, then every note marked again. hetu opens a first instance of every declared view when
    // the plugin connects, and again whenever it learns the plugin's views anew, so the plugin closes each instance it
    // didn't open itself and the boxes show only once the button is pressed
    const buttons = new Set<string>()
    const panes = new Set<string>()
    // The view the button opened, shut by the next press
    let opened: string | null = null
    // A press is being answered. Another that comes meanwhile does nothing
    let busy = false
    // The instances of the view heard of while the button's own is opening, which can't be told apart until it answers
    const unknown = new Set<string>()
    const button = (): UiNode => ({ kind: 'box', id: 'root', children: [{ kind: 'button', id: 'marks', text: 'Marks' }] })
    const boxes = (): UiNode => ({
      kind: 'box',
      id: 'root',
      children: elementKinds.map(kind => ({ kind: 'checkbox' as const, id: `hide-${kind}`, checked: !shown.has(kind), label: kindLabels[kind] })),
    })
    const redraw = () => {
      for (const instance of panes) void ctx.try(ctx.ui.views.draw(instance, boxes()))
    }
    let saving: Promise<unknown> = Promise.resolve()
    ctx.onStop(async () => {
      await saving
    })
    ctx.ui.on('view.opened', event => {
      if (event.view === 'settings') {
        buttons.add(event.instance)
        void ctx.try(ctx.ui.views.draw(event.instance, button()))
      } else if (event.view === 'elements') {
        if (busy) unknown.add(event.instance)
        else if (event.instance !== opened) void ctx.try(ctx.ui.views.close(event.instance))
      }
    })
    ctx.ui.on('view.closed', event => {
      buttons.delete(event.instance)
      panes.delete(event.instance)
      unknown.delete(event.instance)
      if (opened === event.instance) opened = null
    })
    const flip = async () => {
      if (busy) return
      busy = true
      try {
        if (opened !== null) {
          const shut = opened
          opened = null
          panes.delete(shut)
          return void await ctx.try(ctx.ui.views.close(shut))
        }
        const got = await ctx.try(ctx.ui.views.open('elements'))
        // What hetu opened by itself meanwhile is shut, the button's own kept
        for (const instance of unknown) if (!got.ok || instance !== got.value) void ctx.try(ctx.ui.views.close(instance))
        unknown.clear()
        if (!got.ok) return
        opened = got.value
        panes.add(got.value)
        void ctx.try(ctx.ui.views.draw(got.value, boxes()))
      } finally {
        busy = false
      }
    }
    ctx.ui.on('view.event', event => {
      if (buttons.has(event.instance) && event.node === 'marks' && event.type === 'click') return void flip()
      const kind = elementKinds.find(one => `hide-${one}` === event.node)
      if (!panes.has(event.instance) || event.type !== 'change' || kind === undefined || typeof event.value !== 'boolean') return
      if (event.value) shown.delete(kind)
      else shown.add(kind)
      saving = ctx.try(ctx.storage.set({ key: SHOWN, value: elementKinds.filter(one => shown.has(one)) }))
      redraw()
      for (const [instance, note] of notes) draw(instance, note)
    })
    await ctx.try(ctx.editor.bind(Object.entries(formatKeys).map(([command, key]) => ({ key, command }))))
    await ctx.try(ctx.editor.viewports(true))
  },
})
