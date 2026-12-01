import type { Syntax } from '../syntax.ts'
import { blocks } from './blocks.ts'
import { tables } from './tables.ts'
import { tasks } from './tasks.ts'
import { text } from './text.ts'

// The markdown GitHub's written standard has: CommonMark, GFM and frontmatter

export const standard: readonly Syntax[] = Object.freeze([text, blocks, tasks, tables])

// The elements whose markdown the human may choose to show in the plugin's settings, each with its label: the runs the
// format keys make, then the rest
export const runKinds = Object.freeze({ bold: 'Bold', italic: 'Italic', strike: 'Strikethrough', code: 'Inline code' })
export const otherKinds = Object.freeze({
  heading: 'Headings', bullet: 'Bullets', quote: 'Quotes', rule: 'Horizontal rules', link: "Links' targets", fence: 'Code fences',
})
