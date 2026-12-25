# search

Search, a sandboxed plugin built on `@hetu/sdk`. It requires the luoshu. At each start it lists every note through every page of `luoshu.list` and reads each listed `.md` note again, 16 at a time, so a note never heard of or changed while hetu was closed is indexed too. A page that comes back throttled is asked for again a second later, for a minute in all. Any other refusal ends the listing, its pages are still read and the index keeps the rest of what it has. A path the index holds that a whole listing no longer names is read again and leaves once its read answers not-found. The index from the cache answers meanwhile. After that it reads every note it hears about through `luoshu.changed` and `luoshu.outside`. It answers `search.query` with the notes holding every word of `{ text }` that the caller may read too, through `gate.filterReadable`, so a caller with no read gets nothing. A note whose read fails for a passing reason keeps its words and is read again later, up to 1024 notes at once. A failed read past that lists every note again at the next retry, so no note is left unread. A resync, which follows dropped events, a gate outage or a pick of another notes folder, empties the index and deletes the saved one, then reads every note it knew again and lists again, so a word read before it is never found again and a note made meanwhile is read. A listing cut short after a resync is asked for again until one comes whole. An answer to a read sent before a resync is dropped. The index lives in memory and goes to its cache at stop. A path with a dot segment in a saved index, which a build from before dot names were refused could have left, is dropped when it loads

Its view `search`, drawn in a frame of its own page, is the human's own: an input, a status line and a button for each note holding every word typed, up to 200. It lists the index as it is with no `gate.filterReadable`, since the human may read every note. A row opens its note in front as the human's on a click or Enter, through hetu right after the press, and a drag into the editor carries a token of hetu's for the note, while search may read it. Space on a row opens its note in the background, since hetu counts no Space in a frame as the human's press. The arrow keys go from the input down through the rows and back up to it, Home and End to the first and the last row. The view draws again each time the notes due for reading are read, so words typed while the index filled find what came after. Each query of a frame has a number, so an answer to an older one never puts its words back in the input, and a worker started again is sent the words in it. A path's control and bidi characters are drawn as U+FFFD

- `hetu-plugin.json`: the manifest the plugins manager checks and the fake core grants
- `src/index.ts`: the word index, saved as `{ v: 1, notes }`
- `src/listing.ts`: every page of a listing
- `src/threw.ts`: logs a throw that is no refusal, so no task left running ends unhandled
- `src/view.ts`: the view's lines
- `src/viewer.ts`: the view's frames and what was typed
- `src/protocol.ts`: what the worker and the frame send each other
- `src/frame/`: the frame's page, its state apart from the page in `pane.ts`
- `../shared/`: what plugins share, the lines sent in pieces, note rows, drags, the theme, the build and reading notes again
- `src/worker.ts`: the plugin
- `test/`: search on `@hetu/sdk/testing` in each of its modes, the listing, the view on the fake drawer and a vault of 469 notes it never saw

`npm test -- search/` runs the tests
