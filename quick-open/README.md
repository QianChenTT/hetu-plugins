# quick-open

Quick open, a sandboxed plugin built on `@hetu/sdk`. It requires the luoshu and holds `luoshu.list` on `**`, `ui.view` and `ui.command`. It never reads a note and never opens one itself

Its view `open` holds an input, a status line and a row for each note matching what was typed, up to 50. A note is a `.md` file, as in Files: no other file gets a row or is counted

Its manifest declares Ctrl+P, Cmd+P on macOS, for the view and its box, so it needs a hetu with view shortcuts. hetu then does the keys itself: Ctrl+P shows the view with the cursor in the box, Enter there opens the marked row's note with the cursor in the note and Esc hides the view and gives the note its cursor back

The row Enter opens wears the ring a focused row wears. It is the first one until Arrow down or up moves it, stopping at the ends, and typing puts it back on the first. The list is not scrolled to it, as no tree can ask for that, so a mark moved past the rows on screen is out of sight. The box is emptied and the mark reset when the view is hidden. A view still on screen at the next Ctrl+P keeps its text

A row shows the note's name, without `.md`, and its folder after it in grey. Matching ignores case and whether an accented letter is stored as one character or two, the name drawn as it is stored. The whole text typed found in the name ranks first, then its letters in order in the name, then the same two through the whole path, a tie going to the shorter name and then to path order. A row's tip is its whole path, cut to 200 characters

A row carries its note as a payload, so a click anywhere on it, or Enter or Space on its name with focus, is the human opening that note, which the drawer does. A row's nodes keep their ids while it is drawn, so a focused row keeps naming its note when the list is drawn again. The notes are listed when a view opens, a page of `luoshu.list` at a time until the last one. They are listed again when a view is shown after it was hidden, as at the next Ctrl+P or when its tab is picked again, and the first time a view the layout opened comes on screen. A view opened or shown while they are being listed is drawn at once and at most one more listing follows, never two at a time and none once every view is closed. A second passes after each listing before the next starts. The status line says `Listing notes` from the moment one is asked for until it is done. The rows of the listing before stay until the new one is whole. A page that comes back throttled is asked for again a second later, for a minute in all. Any other refusal ends the listing, the rows before stay and the status line says so

It hears no change to the notes, as it holds no `events.subscribe`: a note made, renamed or deleted shows from the next listing, on a new view or the view shown again. A view that stays on screen keeps the old names until then

- `hetu-plugin.json`: the manifest, api 6
- `src/notes.ts`: listing the notes, ranking and filtering them
- `src/view.ts`: the view's tree and its row ids
- `src/worker.ts`: the plugin
- `../shared/`: how a name is drawn, one listing at a time and the build tools
- `test/`: the plugin on `@hetu/sdk/testing` with the fake drawer, the listing and the filter

`npm test -- quick-open/` runs the tests
