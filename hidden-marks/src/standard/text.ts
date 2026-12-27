import type { SyntaxNode } from '@lezer/common'
import { GFM } from '@lezer/markdown'
import type { Syntax } from '../syntax.ts'
import { defines } from './definitions.ts'

// CommonMark's and GFM's marked text: emphasis, strong, strikethrough, code, links, images and escapes

// Brackets in an image's text are left to the image, as in ![[embed]]
const link = (node: SyntaxNode) => node.name === 'Link' && node.parent?.name !== 'Image'
// Text in brackets with no target or label after it, which is a link only by a definition
const bareReference = (node: SyntaxNode) => link(node) && node.getChild('LinkLabel') === null && node.getChildren('LinkMark').length === 2

// The runs a marker closes
const RUNS: ReadonlySet<string> = new Set(['Emphasis', 'StrongEmphasis', 'Strikethrough', 'InlineCode'])

export const text: Syntax = {
  // All of GFM, its blocks included
  parse: GFM,
  styles: { Emphasis: 'em', StrongEmphasis: 'strong', Strikethrough: 'strike', InlineCode: 'code', Link: 'link' },
  markers: ['EmphasisMark', 'StrikethroughMark', 'LinkMark', 'LinkTitle', 'CodeMark'],
  kinds: { StrongEmphasis: 'bold', Emphasis: 'italic', Strikethrough: 'strike', InlineCode: 'code', Link: 'link', Image: 'link' },
  plain: (node, page) => bareReference(node) && !defines(page, page.text(node.from + 1, node.to - 1)),
  // hetu rests the caret before hidden text, so text typed after a closing marker would land before it
  waits: node => RUNS.has(node.name) || node.name === 'Image' || (link(node) && node.lastChild?.name === 'LinkMark'),
  holds: node => node.name === 'Image',
  draws(node, page) {
    const parent = node.parent ?? node
    if (node.name === 'URL' && (parent.name === 'Link' || parent.name === 'Image')) page.hide(parent, node.from, node.to, 'close')
    else if (node.name === 'Escape') page.hide(node, node.from, node.from + 1, 'open')
  },
}
