# quick-open

Quick open, a sandboxed plugin built on `@hetu/sdk`. It requires the luoshu and holds `luoshu.list` on `**`, `ui.view` and `ui.command`. It never reads a note and never opens one itself

Its view `open` holds an input, a status line and a row for each note matching what was typed, up to 50. A note is a `.md` file, as in Files: no other file gets a row or is counted

Its manifest declares Ctrl+P, Cmd+P on macOS, for the view and its box, so it needs a hetu with view shortcuts. hetu then does the keys itself: Ctrl+P shows the view with the cursor in the box, Enter there opens the marked row's note with the cursor in the note and Esc hides the view and gives the note its cursor back

The row Enter opens has the background of a chosen row, apart from the ring a focused row wears. It is the first one until Arrow down or up moves it, stopping at the ends, and typing puts it back on the first. While the box has focus, hetu scrolls that row into sight when the view names another row for Enter or draws rows for other text. A new listing that moves the marked note does not scroll to it

An Enter pressed before the rows for the text are drawn opens the marked one once they come within half a second, unless the human did anything else since. A text longer than 1,000 characters is matched by its first 1,000 and Enter opens nothing

When the view is hidden the box is emptied, the mark reset and the list put back at its top. A view still on screen at the next Ctrl+P, as after Enter or a click, keeps its text, which hetu selects, so typing replaces it

A row shows the note's name, without `.md`, and its folder after it, in grey but on the row Enter opens. Matching ignores case and whether an accented letter is stored as one character or two, the name drawn as it is stored. The whole text typed found in the name ranks first, then its letters in order in the name, then the same two through the whole path. A tie goes to the shorter name and then to path order. `.md` is matched only by a text with a dot that is found whole, so `plan.md` finds `plan` and `pln.md` finds nothing. A row's tip is its whole path, cut to 200 characters

A row carries its note as a payload, so a click anywhere on it, or Enter or Space on its name with focus, is the human opening that note, which the drawer does. A row's nodes keep their ids while it is drawn, so a focused row keeps naming its note when the list is drawn again

The notes are listed, a page of `luoshu.list` at a time until the last one:
- when a view opens, and the first time a view the layout opened comes on screen
- when a view is shown after it was hidden, as at the next Ctrl+P or when its tab is picked again
- in a view that stays on screen, at the first input after an Enter in the box or a click on a row
- there too, with no listing running or owed: at the first text after the box was emptied, at a text that starts with another letter or is more than one character shorter than the one before, and at any text more than 30 seconds after the last listing ended

One listing runs at a time and at most one more is owed. A second passes between two, and none starts once every view is closed. The status line says `Listing notes` from the moment one is asked for until it is done, and the rows of the one before stay until the new one is whole. A page that comes back throttled is asked for again a second later, for a minute in all. Any other refusal ends the listing: the rows before stay and the status line says so

It hears no change to the notes, as it holds no `events.subscribe`: a note made, renamed or deleted shows from the next listing. Until then a view on screen keeps the old names

Known limits, which need hetu to change:
- Enter pressed right behind an arrow key opens the row that was marked before the arrow
- after the plugin is switched off and on with its view on screen, the text stays in the box while the rows show every note, up to 50, and Enter opens nothing until something is typed

- `hetu-plugin.json`: the manifest, api 6
- `src/notes.ts`: listing the notes, ranking and filtering them
- `src/view.ts`: the view's tree and its row ids
- `src/worker.ts`: the plugin
- `../shared/`: how a name is drawn, one listing at a time and the build tools
- `test/`: the plugin on `@hetu/sdk/testing` with the fake drawer, the listing and the filter

`npm test -- quick-open/` runs the tests
