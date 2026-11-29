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
