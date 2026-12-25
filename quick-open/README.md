# quick-open

Quick open, a sandboxed plugin built on `@hetu/sdk`. It requires the luoshu and holds `luoshu.list` on `**`, `ui.view` and `ui.command`. It never reads a note and never opens one itself

Its view `open` holds an input, a status line and a row for each note matching what was typed, up to 50. The box does not take focus by itself, so click it first and type. Enter in the box opens nothing: click a row, or Tab to one and press Enter or Space. Esc, from the box or a row, closes the view

A row shows the note's name, without `.md`, and its folder after it in grey. Matching ignores case. The whole text typed found in the name ranks first, then its letters in order in the name, then the same two through the whole path, a tie going to the shorter name and then to path order

A row carries its note as a payload, so a click anywhere on it, or Enter or Space on its name with focus, is the human opening that note, which the drawer does. A row's nodes keep their ids while it is drawn, so a focused row keeps naming its note when the list is drawn again. The names are listed when a view opens, a page of `luoshu.list` at a time, up to 20 pages. A page that comes back throttled is asked for again a second later, for a minute in all. Any other refusal ends the listing and the status line says so

It binds Mod-p, Ctrl+P or Cmd+P on macOS, through `editor.bind`. On it the views open close and a fresh one opens, which the layout shows, with the names listed again

- `hetu-plugin.json`: the manifest, api 6
- `src/notes.ts`: listing the names, ranking and filtering them
- `src/view.ts`: the view's tree and its row ids
- `src/worker.ts`: the plugin
- `../shared/`: how a name is drawn and the build tools
- `test/`: the plugin on `@hetu/sdk/testing` with the fake drawer, the listing and the filter

`npm test -- quick-open/` runs the tests
