import type { Syntax } from '../syntax.ts'

// GFM's tasks. hetu draws the box of each and turns it on the human's click, so only its place is marked: the list
// marker through the space after the box. hetu draws it only where its own parse finds the task at exactly that range
export const tasks: Syntax = {
  takes(node, page) {
    const task = node.nextSibling
    const item = node.parent
    if (node.name !== 'ListMark' || task?.name !== 'Task' || item === null || page.showing(item)) return false
    // The parser also calls one a task whose box starts the item's next line or a later paragraph. hetu doesn't
    if (!/^[ \t]+$/.test(page.text(node.to, task.from))) return false
    page.add(node, { kind: 'task', from: node.from, to: task.from + 4 })
    return true
  },
}
