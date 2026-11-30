import type { Text } from '@codemirror/state'
import type { Mark, Range } from '../syntax.ts'

// A note's YAML frontmatter, from a first line of --- to the next such line: where that line ends, -1 for a note with
// none. The parser has no node for it and reads its lines as a rule, text and a heading
const FENCE = /^---[ \t]*$/
export function frontmatterEnd(doc: Text): number {
  if (doc.lines === 1 || !FENCE.test(doc.line(1).text)) return -1
  let end = doc.line(1).to
  for (const line of doc.iterLines(2)) {
    end += 1 + line.length
    if (FENCE.test(line)) return end
  }
  return -1
}

// Frontmatter's lines inside the range drawn as code, each --- muted. It hides nothing, so its marks need no group
export function frontmatterLines(doc: Text, { from, to }: Range, end: number, add: (key: string, line: Range, marks: Mark[]) => void): void {
  for (let at = from; at <= Math.min(end, to);) {
    const each = doc.lineAt(at)
    const marks: Mark[] = [{ kind: 'line', from: each.from, style: 'codeblock' }]
    if (each.from === 0 || each.to === end) marks.push({ kind: 'mark', from: each.from, to: each.to, style: 'muted' })
    add(`Frontmatter ${each.from}`, { from: each.from, to: each.to }, marks)
    at = each.to + 1
  }
}
