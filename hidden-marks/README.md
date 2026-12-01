# hidden-marks

Hidden marks: markdown's markers hidden and its text styled while you type, `**bold**` drawn bold with the asterisks hidden. The text itself never changes and Ctrl+/ always shows the real text

A plugin built on `@hetu/sdk` that runs in a worker behind the editor bridge, holding `ui.read` and `ui.edit` on every note, `ui.decoration`, `ui.command`, `ui.view` and `storage`. It keeps a copy of each note the human opened, read with `editor.read` and kept in step with each change list `editor.changed` brings, read again when a version is missed. It parses the copy with Lezer's markdown parser and sends the marks for the range the editor draws and a margin around it, at most the bridge's 5000 a note, dropping the elements farthest from that range whole. Each element's hidden markers, line styles and bullet share one group, whose name holds while the human types inside the element or above it and after a read again goes to the element that reads the same and each marker says whether it opens or closes the element. YAML frontmatter, from a first line of `---` to the next such line, is drawn as code lines with each `---` muted and nothing in it is hidden or read as markdown. A note closed before its marks land is forgotten. A failed read keeps the range the editor draws and the next event reads again. The drawer decides how hidden text behaves

The format keys are its own bindings until a shortcuts plugin holds the table: Mod-b bold, Mod-i italic, Mod-Shift-s strikethrough, Mod-e inline code and Mod-Shift-h highlight. A key on a selection within one line wraps it in the format's markers, joining the runs it crosses into one, or takes off the run or the part of a run it holds. A key at the cursor inside a run takes the run off. At the run's end it steps out: the closing marker is put back with the cursor after it, so `**important**`, the key and ` next` typed give `**important** next`. The same key there steps back in. A key at the cursor in a plain word wraps the word. A key never wraps a line's quote, bullet, number or #'s and does nothing inside code or frontmatter. A run of another format the selection partly holds is taken whole, so the runs nest. A change that leaves a run with nothing between its markers takes the markers away, frontmatter left as it is. Each goes as an edit made for the version the key or the change came at, which the drawer refuses as stale once the human typed there

Its settings are an item in the status row, not a view taking a place in the layout, whose button opens a popover with a box for each element that hides: bold, italic, strikethrough, inline code, highlight, headings, bullets, quotes, horizontal rules, links' targets and code fences, each ticked at first. An unticked element keeps its style and shows its markdown. The choice is kept in the plugin's storage and every open note is marked again

A task, `- [ ] ` or `1. [x] `, has its place marked, from the list marker through the space after its box, and hetu draws the box and turns it on a click. The plugin reads no click and asks no edit for it. Its bullet is not drawn and nothing is hidden over its marker. A task is a bullet in the settings: unticking bullets shows its markdown. It needs a hetu that knows the task mark, as an older one refuses the marks of any note holding one

A callout, a quote whose first line starts `> [!type]` as Obsidian writes it, has its `[!type]`, its fold sign `-` or `+` and the spaces after them hidden in the same range as the quote marker, so the caret meets one marker. Its title stays visible and its lines are drawn as a quote. A callout with no title shows its type as the title, `[!warning]` as Warning, in a widget over its `[!type]`, the quote marker hidden apart, as Obsidian does. A callout is a quote in the settings: unticking quotes shows its markdown too

Text in brackets alone, `[text]`, is drawn as text unless the note defines it somewhere, `[text]: target`. The places that may be a definition's are found in the note's text, kept for each piece of it a change leaves, and one counts where the parse reads a definition. The parse goes past the range drawn only to such a place, over some passes in a long note. At most 200 places are read in one pass. A link keeps its markdown shown while the caret is in it as it is typed or right after it, so the text typed next lands after it: hetu rests the caret before hidden text. One already hidden stays hidden while its text is changed. hetu tells of no caret that moves, so after each change, scroll or format key while one waits its caret is read with the note and one the caret left is hidden. A click elsewhere alone leaves it shown until then. No other element waits

A wikilink, `[[target]]` or `[[target|alias]]` on one line, shows its alias, or its target with none written, as a link. Its brackets are hidden, with an alias the target and the `|` too. A footnote's `[^id]`, its definition's included, is drawn as it is written and as no link

The editor page keeps only the markdown language. A switches file from when hidden marks ran in the page and naming it in `off` is read with the id dropped

- `hetu-plugin.json`: the manifest the plugins manager checks and the fake core grants
- `src/standard/`: the markdown GitHub's written standard has, CommonMark, GFM and frontmatter
- `src/standard/definitions.ts`: the definitions a link by its text alone needs
- `src/additions/`: the rest, highlight, wikilinks, footnotes, callouts, heading anchors and the names of scripts and emoji
- `src/syntax.ts`: what one piece of syntax brings, in either folder. No file holds both
- `src/marks.ts`: both folders' marks, grouped by element, the elements the human chose to show and the cap
- `src/format.ts`: the format keys and an emptied run's markers as changes to the markdown
- `src/worker.ts`: the plugin
- `test/every.test.ts`: the marks of one note with every kind of syntax and the folders kept apart
- `test/marks.test.ts`: the marks for each element
- `test/format.test.ts`: each format key on a selection and at the cursor
- `test/worker.test.ts`: the plugin on `@hetu/sdk/testing` and its fake drawer

`npm test -- hidden-marks/` runs the tests
