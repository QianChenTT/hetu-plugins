# footnotes

Footnotes, a sandboxed plugin built on `@hetu/sdk`. Its view, drawn in a frame of its own page, lists the footnotes `[^id]` of the note open in the editor, each with its definition `[^id]: text` in an input the human changes in place. The definitions stay at the end of the note file, where git, agents and Obsidian read them, and are hidden in the editor: the block of definitions that ends the note, with the one blank line before it, is one hidden range from the end of the line above, so the caret rests after that line and the drawer's rules for hidden text hold. Blank lines further up are shown, a last line just emptied among them. With no blank line before the definitions, a last line emptied becomes that blank line and is hidden. A note holding nothing but blank lines and definitions shows them. Ctrl+/ shows the real text

It holds `ui.read` and `ui.edit` on every note, `ui.decoration` to hide the definitions and mark the references as links, `ui.command` for its key and `ui.view`. Nothing of the luoshu: it reads only a note the human opened, through `editor.read`, and changes it only through `editor.edit`, which the human then saves

A footnote is listed in the order first referenced, then one defined and never referenced in the order defined, with `not in the text` after its id. A reference or definition in inline code or a fenced block is none. The first definition of an id wins, as in Obsidian. A definition is one line: a line break typed in the view becomes a space. A definition past 4000 characters is drawn cut with its input off and at most 16000 are typed in one, so an edit never cuts it. Up to 500 footnotes are listed

The plugin keeps a copy of the open note's text, read with `editor.read` and kept in step with each change list `editor.changed` brings, read again when a version is missed. A change in a row's input goes when the input is left or Enter is pressed, as an edit made for the version the copy holds, which the drawer refuses as stale once the human typed there. A refusal shows in the view and the note is read again. A change made in a row of another note than the open one changes nothing. Text whose message is past hetu's cap as JSON isn't sent, stays in its row and the view says so. A footnote with no definition gets one at the end of the note

Mod-Shift-f is its own binding until a shortcuts plugin holds the table. It puts the next number past every numbered footnote as `[^n]` at the cursor and `[^n]: ` on a line of its own at the end of the note, after a blank line for a note's first definition, with the cursor after the reference and the new footnote's row marked in the view, where its definition is written, as the definitions are hidden in the editor. A key the human typed past is refused as stale and puts nothing in

The view follows the note last opened, typed in or scrolled among those still open, as hetu tells no plugin which note is current. hetu's layout places the view in its bottom panel under the note at first

Each reference `[^id]` outside the hidden definitions is a link mark, a set of its own beside the hidden block. Its id is `fn` and the footnote's id when that is letters and digits, such as `fn1`, else `fx` and the id's UTF-8 in hex, as a mark's id has to start with a lowercase letter and hold only letters and digits. An id that would pass 64 characters gets no link. A Ctrl+click on one, Cmd+click on macOS, comes back as `editor.link`: the clicked note becomes the current one and the footnote's row is marked until another note is open, through `Footnotes.highlight(id)`. A plain click still places the caret

- `hetu-plugin.json`: the manifest the plugins manager checks and the fake core grants
- `src/footnotes.ts`: a note's footnotes, the change lists for a footnote put in and a definition changed, and a change list applied to the copy
- `src/current.ts`: the note open in the editor as far as the plugin can tell
- `src/view.ts`: the view's lines and its row keys
- `src/protocol.ts`: what the worker and the frame send each other
- `src/frame/`: the frame's page, its state apart from the page in `pane.ts`
- `../shared/`: what plugins with a frame share, the lines sent in pieces, the theme and the build
- `src/worker.ts`: the plugin, with `startFootnotes` handing back the view so a test reaches the seam
- `test/`: the footnotes and change lists on their own and checked against CodeMirror, the plugin on `@hetu/sdk/testing` and its fake drawer

`npm test -- footnotes/` runs the tests
