# quick-open

Quick open, a sandboxed plugin built on `@hetu/sdk`. It requires the luoshu and holds `luoshu.list` on `**`, `ui.view` and `ui.command`. It never reads a note and never opens one itself

Its view `open` holds an input, a status line and a row for each note whose name matches what was typed, up to 50, the whole name typed ranking first and then its letters in order. Each row carries its note as a payload, so a click on it, or Enter or Space on it with focus, is the human opening that note, which the drawer does. Each row keeps one node id while it is drawn, so a focused row keeps naming its note when the list is drawn again. The names are listed when a view opens, a page of `luoshu.list` at a time, up to 20 pages. A page that comes back throttled is asked for again a second later, for a minute in all. Any other refusal ends the listing and the status line says so

It binds Mod-p, Ctrl+P or Cmd+P on macOS, through `editor.bind`. On it the views open close and a fresh one opens, which the layout shows, with the names listed again

- `hetu-plugin.json`: the manifest, api 5
- `src/notes.ts`: listing the names and filtering them
- `src/view.ts`: the view's tree, its row ids and how a path is drawn
- `src/worker.ts`: the plugin
- `test/`: the plugin on `@hetu/sdk/testing` with the fake drawer, the listing and the filter

`npm test -- quick-open/` runs the tests
