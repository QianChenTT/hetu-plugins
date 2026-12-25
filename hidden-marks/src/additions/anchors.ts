import { HEADING } from '../standard/blocks.ts'
import type { Syntax } from '../syntax.ts'

// An anchor like {#ex} at the end of a heading is a marker too
export const anchors: Syntax = {
  draws(node, page) {
    if (!HEADING.test(node.name)) return
    // From the anchor's end back, since a pattern of the spaces before it reads a long run of them again from each
    const text = page.text(node.from, node.to).trimEnd()
    const anchor = text.endsWith('}') ? /^\{#[\w-]+\}$/.exec(text.slice(text.lastIndexOf('{'))) : null
    if (anchor === null) return
    page.hide(node, node.from + text.slice(0, -anchor[0].length).trimEnd().length, node.to, 'close')
  },
}
