import type { Line, Text } from '@codemirror/state'
import type { SyntaxNode, SyntaxNodeRef, Tree } from '@lezer/common'
import type { MarkdownExtension } from '@lezer/markdown'
import type { EditorClient } from '@hetu/sdk'

// What one piece of markdown's syntax brings: how it is parsed and what is drawn for its nodes. The written standard's
// are in standard/ and everything past it in additions/. No file holds both

export type Mark = Parameters<EditorClient['decorate']>[3][number]
export type LineStyle = Extract<Mark, { kind: 'line' }>['style']
export type MarkStyle = Extract<Mark, { kind: 'mark' }>['style']
export type Range = { from: number, to: number }

// An element's span and the marks drawn for it, which are kept or dropped together
export type Element = { from: number, to: number, marks: Mark[] }

// One note's marks as they are made
export type Page = {
  readonly doc: Text
  text(from: number, to: number): string
  // The parse up to a place past the range drawn, null while it has not reached it
  parsed(to: number): Tree | null
  // Whether the human chose to show the markdown of elements of owner's kind
  showing(owner: SyntaxNode): boolean
  // The group of owner's hidden markers, line styles and bullet
  group(owner: SyntaxNode): string
  // A mark kept with node's element
  add(node: SyntaxNode, mark: Mark): void
  hide(owner: SyntaxNode, from: number, to: number, edge?: 'open' | 'close'): void
  // A line style shares its element's group, so the element's text is the element on an Alt+click too
  line(owner: SyntaxNode, at: number, style: LineStyle): void
}

export type Syntax = {
  readonly parse?: MarkdownExtension
  // The style drawn over each node of a name
  readonly styles?: Readonly<Record<string, MarkStyle>>
  // The nodes hidden whole, each one of the element its parent is
  readonly markers?: readonly string[]
  // The kind each node is in the settings, by its name
  readonly kinds?: Readonly<Record<string, string>>
  // Whether the node is text though the parser reads an element in it
  plain?(node: SyntaxNode, page: Page): boolean
  // The first and last place of each part of a node that holds a name where no format's marker goes, for a node starting
  // on the line. Asked of every node on it, so what it reads is bounded by the name
  names?(node: SyntaxNodeRef, line: Line): readonly Range[]
  // Whether the node's markers stay shown and its line styles wait while the human types it
  waits?(node: SyntaxNode): boolean
  // Whether what is in the node waits with it, as the brackets in an embed do
  holds?(node: SyntaxNode): boolean
  // The elements whose opening markers start a line of their text. A line those markers alone would hide whole keeps
  // them shown until text follows them, a heading's always and a quote's while it waits
  readonly lineOpeners?: readonly string[]
  // Draws a node in another syntax's place, true when it did. Nothing else is drawn for the node or in it
  takes?(node: SyntaxNode, page: Page): boolean
  // Draws what a node needs past its style and markers, a block's lines only inside the range within
  draws?(node: SyntaxNode, page: Page, within: Range): void
}
