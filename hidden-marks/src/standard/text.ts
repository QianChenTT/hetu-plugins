import { GFM } from '@lezer/markdown'
import type { Syntax } from '../syntax.ts'

// CommonMark's and GFM's marked text: emphasis, strong, strikethrough, code, links, images and escapes

export const text: Syntax = {
  // All of GFM, its blocks included
  parse: GFM,
  styles: { Emphasis: 'em', StrongEmphasis: 'strong', Strikethrough: 'strike', InlineCode: 'code', Link: 'link' },
  markers: ['EmphasisMark', 'StrikethroughMark', 'LinkMark', 'LinkTitle', 'CodeMark'],
  kinds: { StrongEmphasis: 'bold', Emphasis: 'italic', Strikethrough: 'strike', InlineCode: 'code', Link: 'link', Image: 'link' },
  draws(node, page) {
    const parent = node.parent ?? node
    if (node.name === 'URL' && (parent.name === 'Link' || parent.name === 'Image')) page.hide(parent, node.from, node.to, 'close')
    else if (node.name === 'Escape') page.hide(node, node.from, node.from + 1, 'open')
  },
}
