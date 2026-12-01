import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { hiddenMarks, markdownSupport, type Mark } from '../src/marks.ts'

// One note with every kind of syntax and the marks it had before the source was split by folder, in their order
const NOTE = String.raw`---
title: Plan
---
# One #

## Two {#two}

Three
---

**bold** *italic* ~~strike~~ ${'`'}code${'`'} ==high== \* H~2~O x^2^ :smile:

[text](https://a.example "t") ![alt](b.png) <https://c.example> https://d.example [ref]

[ref]: https://e.example

[[note]] [[note|alias **b**]] ![[embed.png]] word[^1] [see [[x]]]

[^1]: A footnote
[^2]: word

> quote
> > inner

> [!NOTE]
> body

> [!tip]- Titled
> body

- bullet
  - [ ] nested open
- [x] done **b**
1. number
2. [X] numbered

> * [ ] quoted

- a
-
  [ ] next line

***

${'```'}js
let a
${'```'}

    indented

| a | b |
| - | - |
| [[c\|d]] | e |

<b>html</b> &amp;
`

const BEFORE = `
line 0 codeblock
mark 0-3 muted
line 4 codeblock
line 16 codeblock
mark 16-19 muted
line 20 h1 ATXHeading1@20
hide 20-22 open ATXHeading1@20
hide 25-27 close ATXHeading1@20
line 29 h2 ATXHeading2@29
hide 35-42 close ATXHeading2@29
hide 29-32 open ATXHeading2@29
line 44 h2 SetextHeading2@44
hide 50-53 close SetextHeading2@44
mark 55-63 strong
hide 55-57 open StrongEmphasis@55
hide 61-63 close StrongEmphasis@55
mark 64-72 em
hide 64-65 open Emphasis@64
hide 71-72 close Emphasis@64
mark 73-83 strike
hide 73-75 open Strikethrough@73
hide 81-83 close Strikethrough@73
mark 84-90 code
hide 84-85 open InlineCode@84
hide 89-90 close InlineCode@84
mark 91-99 highlight
hide 91-93 open Highlight@91
hide 97-99 close Highlight@91
hide 100-101 open Escape@100
mark 123-152 link
hide 123-124 open Link@123
hide 128-129 close Link@123
hide 129-130 close Link@123
hide 130-147 close Link@123
hide 148-151 close Link@123
hide 151-152 close Link@123
hide 153-155 open Image@153
hide 158-159 close Image@153
hide 159-160 close Image@153
hide 160-165 close Image@153
hide 165-166 close Image@153
hide 167-168 open Autolink@167
hide 185-186 close Autolink@167
mark 205-210 link
hide 205-206 open Link@205
hide 209-210 close Link@205
hide 217-218 close LinkReference@212
mark 238-246 link
hide 238-240 open WikiLink@238
hide 244-246 close WikiLink@238
mark 247-267 link
hide 247-254 open WikiLink@247
hide 265-267 close WikiLink@247
mark 260-265 strong
hide 260-262 open StrongEmphasis@260
hide 263-265 close StrongEmphasis@260
hide 268-270 open Image@268
hide 281-282 close Image@268
mark 270-281 link
hide 270-271 open Link@270
hide 280-281 close Link@270
mark 297-302 link
hide 297-299 open WikiLink@297
hide 300-302 close WikiLink@297
hide 334-336 open Blockquote@334
line 334 quote Blockquote@334
hide 342-344 open Blockquote@334
line 342 quote Blockquote@334
hide 344-346 open Blockquote@344
line 342 quote Blockquote@344
hide 353-355 open Blockquote@353
widget 355-362 NOTE Blockquote@353
line 353 quote Blockquote@353
hide 363-365 open Blockquote@353
line 363 quote Blockquote@353
hide 371-381 open Blockquote@371
line 371 quote Blockquote@371
hide 388-390 open Blockquote@371
line 388 quote Blockquote@371
widget 396-397 • ListItem@396
widget 407-408 • ListItem@407
widget 425-426 • ListItem@425
mark 436-441 strong
hide 436-438 open StrongEmphasis@436
hide 439-441 close StrongEmphasis@436
hide 469-471 open Blockquote@469
line 469 quote Blockquote@469
widget 471-472 • ListItem@471
widget 485-486 • ListItem@485
widget 489-490 • ListItem@489
hide 508-511 HorizontalRule@508
line 508 rule HorizontalRule@508
line 513 codeblock FencedCode@513
line 519 codeblock FencedCode@513
line 525 codeblock FencedCode@513
hide 513-516 open FencedCode@513
hide 516-518 open FencedCode@513
hide 525-528 close FencedCode@513
mark 566-574 link
hide 566-571 open WikiLink@566
hide 572-574 close WikiLink@566
`.trim().split('\n')

// A mark as a line: its kind, its text, how it is drawn and its element
function lineOf(mark: Mark): string {
  const span = 'to' in mark ? `${mark.from}-${mark.to}` : `${mark.from}`
  const drawn = mark.kind === 'hide' ? mark.edge : mark.kind === 'widget' ? mark.text : 'style' in mark ? mark.style : undefined
  return [mark.kind, span, drawn, 'group' in mark ? mark.group : undefined].filter(part => part !== undefined).join(' ')
}

function marksOf(text: string): string[] {
  const state = EditorState.create({ doc: text, extensions: [markdownSupport()] })
  return hiddenMarks(state, [{ from: 0, to: text.length }], ({ name, from }) => `${name}@${from}`).flatMap(element => element.marks).map(lineOf)
}

describe('the marks of a note with every kind of syntax', () => {
  it("are those drawn before the source was split, tasks had boxes and tables were drawn, in the same order but for theirs", () => {
    const box = (marker: string) => `task ${NOTE.indexOf(marker)}-${NOTE.indexOf(marker) + marker.length}`
    const bulletAt = (from: number) => `widget ${from}-${from + 1} • ListItem@${from}`
    const boxes = new Map(['- [ ] ', '- [x] ', '* [ ] '].map(marker => [bulletAt(NOTE.indexOf(marker)), box(marker)]))
    const wanted = BEFORE.map(line => boxes.get(line) ?? line)
    expect(wanted.filter(line => line.startsWith('task'))).toHaveLength(3)
    // A number has no bullet to lose, so its box comes before the quote after it
    wanted.splice(wanted.findIndex(line => line.startsWith(`hide ${NOTE.indexOf('> * [ ]')}-`)), 0, box('2. [X] '))
    // A table takes the place of every mark in it
    wanted.splice(wanted.indexOf('mark 566-574 link'), 3, `table ${NOTE.indexOf('| a | b |')}-${NOTE.indexOf('\n\n<b>')}`)
    expect(marksOf(NOTE)).toEqual(wanted)
  })
})

describe('the source', () => {
  const src = path.join(import.meta.dirname, '..', 'src')
  const read = async (folder: string) => {
    const files = (await readdir(path.join(src, folder))).filter(file => file.endsWith('.ts'))
    return Promise.all(files.map(async file => ({ file, code: await readFile(path.join(src, folder, file), 'utf8') })))
  }
  // The additions' own words, in a name, a comment or a pattern
  const ADDITIONS = /highlight|wiki|obsidian|footnote|callout|subscript|superscript|emoji/i

  it("holds no addition's syntax in the standard's folder and none of its imports", async () => {
    for (const { file, code } of await read('standard')) {
      expect(code, file).not.toContain('additions/')
      expect(code, file).not.toMatch(ADDITIONS)
    }
  })

  it('names neither folder\'s syntax where the two are joined', async () => {
    for (const { file, code } of await read('.')) {
      const own = code.replaceAll(/^import .*$/gm, '')
      expect(own, file).not.toMatch(ADDITIONS)
      expect(own, file).not.toMatch(/'(?:ATXHeading|Link|Blockquote|ListMark|QuoteMark|FencedCode|InlineCode|StrongEmphasis|Emphasis|Escape)/)
    }
  })
})
