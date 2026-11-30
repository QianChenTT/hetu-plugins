import { Emoji, Subscript, Superscript } from '@lezer/markdown'
import type { Syntax } from '../syntax.ts'

// Subscript, superscript and emoji names, parsed as the editor's page parses them and drawn as they are written
export const scripts: Syntax = { parse: [Subscript, Superscript, Emoji] }
