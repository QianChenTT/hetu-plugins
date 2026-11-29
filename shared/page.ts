import type { FrameView, Theme } from '@hetu/sdk/frame'
import { fits } from './size.ts'

// What a frame's page does with its port and its DOM

// Posts to the worker, answering whether it was sent. hetu drops a message past its cap with no word, so it is measured
// here and one past it isn't sent
export function poster(view: Pick<FrameView, 'post'>): (data: unknown) => boolean {
  return data => {
    if (!fits(data)) return false
    view.post(data)
    return true
  }
}

// hetu's theme as the port has it, which can be newer than hetu-theme.css read at load, then each change. A variable a
// new theme leaves out goes back to the stylesheet's
export function followTheme(view: FrameView): void {
  let themed = new Set<string>()
  const theme = (variables: Theme) => {
    const root = document.documentElement.style
    for (const variable of themed) if (!Object.hasOwn(variables, variable)) root.removeProperty(variable)
    for (const [variable, value] of Object.entries(variables)) root.setProperty(variable, value)
    themed = new Set(Object.keys(variables))
  }
  theme(view.theme())
  view.onTheme(theme)
}

// Where the keyboard stands after a draw, by the rows' keys in order before and after it: on its row, else on the one
// now in its place, else on the last, null with none
export function neighbour(key: string, before: readonly string[], after: readonly string[]): string | null {
  return after.includes(key) ? key : after[Math.min(before.indexOf(key), after.length - 1)] ?? null
}

// Draws rows, the focus one of those before held put where place says when it lost it. draw answers the rows after it.
// Focus moves only while the frame holds it, so rows coming while the human types in a note never take it from the note
export function keepFocus(before: ReadonlyMap<string, HTMLElement>, draw: () => ReadonlyMap<string, HTMLElement>, place = neighbour): void {
  // Asked before the rows change, since a row gone takes the focus with it
  const focused = [...before].find(([, row]) => row === document.activeElement)?.[0]
  const after = draw()
  if (focused === undefined || !document.hasFocus()) return
  const to = place(focused, [...before.keys()], [...after.keys()])
  const row = to === null ? undefined : after.get(to)
  if (row !== document.activeElement) row?.focus()
}

// The parent's children made exactly these, in order. Those gone are taken out first, then each is put in place, moved
// only when out of place, so the one holding focus stays where it is while others come and go around it
export function syncChildren(parent: Element, children: readonly Element[]): void {
  const keep = new Set(children)
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove()
  let cursor = parent.firstElementChild
  for (const child of children) {
    if (child === cursor) cursor = cursor.nextElementSibling
    else parent.insertBefore(child, cursor)
  }
}
