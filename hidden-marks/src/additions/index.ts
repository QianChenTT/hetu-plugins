import type { Syntax } from '../syntax.ts'
import { anchors } from './anchors.ts'
import { callouts } from './callouts.ts'
import { footnotes } from './footnotes.ts'
import { highlight } from './highlight.ts'
import { scripts } from './scripts.ts'
import { wikilinks } from './wikilinks.ts'

// The markdown past the written standard, as Obsidian and others write it

export const additions: readonly Syntax[] = Object.freeze([scripts, highlight, wikilinks, footnotes, callouts, anchors])

// The runs here whose markdown the human may choose to show in the plugin's settings, each with its label
export const runKinds = Object.freeze({ highlight: 'Highlight' })
