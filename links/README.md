# links

Links, a sandboxed plugin built on `@hetu/sdk`. Its view lists, for the note open in the editor, the notes linking to it and the `[[wikilinks]]` it holds. A click on a row opens that note with `editor.open`. It requires the luoshu

It holds `luoshu.read` on every note, which lists the notes too, `events.subscribe` on `luoshu.changed` and `ui.view`. No write, no `ui.read`, no `ui.edit`: it reads the notes as saved and never the text in the editor, so a link typed shows once the note is saved

At each start it lists every note through every page of `luoshu.list`, a throttled page asked for again a second later for a minute in all, and reads each `.md` note 16 at a time. After that it reads each note `luoshu.changed` names, and a note gone or no longer its to read leaves the index. A resync reads every note it knows again. A note changed outside hetu is read at the next start, as it follows no `luoshu.outside`. The index lives in memory

A wikilink is `[[target]]`, `[[target|alias]]`, `[[target#heading]]` or an embed `![[target]]` on one line, outside inline code and fenced blocks. A target resolves as Obsidian resolves it, case not counted: the path from the notes folder with or without `.md`, else for a bare name the note of that name nearest the top of the folder, else for a name with a folder the note whose path ends with it. A link to no note is drawn as text with `(no note)` and opens nothing. A note's links are listed once each in the order written, the notes linking to it in name order with the note itself left out, each list up to 200 rows

hetu tells only the layout which note is current, so the view follows the note last opened, typed in or scrolled among those still open. A note closed is told only to a plugin that marked it, so the open notes are listed again when a note not known is heard of and when the view shows. The view is a pane the layout places on the side holding fewer views, as the layout offers no place under the note

- `hetu-plugin.json`: the manifest the plugins manager checks and the fake core grants, api 3 for `editor.open`
- `src/links.ts`: the wikilinks of a note and the index resolving them
- `src/current.ts`: the note open in the editor as far as the plugin can tell
- `src/view.ts`: the view's tree, its row ids and how a path is drawn
- `src/worker.ts`: the plugin
- `test/`: the wikilinks and the index on their own, the plugin on `@hetu/sdk/testing` and its fake drawer

`npm test -- links/` runs the tests
