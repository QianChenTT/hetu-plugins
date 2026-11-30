import { HEADING } from '../standard/blocks.ts'
import type { Syntax } from '../syntax.ts'

// An anchor like {#ex} at the end of a heading is a marker too
export const anchors: Syntax = {
  draws(node, page) {
    if (!HEADING.test(node.name)) return
    const anchor = /\s*\{#[\w-]+\}\s*$/.exec(page.text(node.from, node.to))
    if (anchor !== null) page.hide(node, node.to - anchor[0].length, node.to, 'close')
  },
}
