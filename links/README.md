# links

Links, a sandboxed plugin built on `@hetu/sdk`. Its view, drawn in a frame of its own page, lists, for the note open in the editor, the notes linking to it and the links it holds, `[[wikilinks]]` and Markdown links to notes. A row opens its note in front as the human's on a click or Enter, through hetu right after the press, and a drag into the editor carries a token of hetu's for the note, while links may read it. Space on a row opens its note in the background, since hetu counts no Space in a frame as the human's press. It requires the luoshu

It holds `luoshu.read` on every note, which lists the notes too, `ui.view` and `events.subscribe` on `luoshu.changed` and `luoshu.outside`. No write, no `ui.read`, no `ui.edit`: it reads the notes as saved and never the text in the editor, so a link typed shows once the note is saved

At each start it lists every note through every page of `luoshu.list`, a throttled page asked for again a second later for a minute in all, and reads each `.md` note 16 at a time. After that it reads each note `luoshu.changed` or `luoshu.outside` names, so a note git or another program changed is read too, and a note gone or no longer its to read leaves the index. A resync reads every note it knows again. The index lives in memory

A wikilink is `[[target]]`, `[[target|alias]]`, `[[target#heading]]` or an embed `![[target]]` on one line, outside inline code and fenced blocks. A target resolves as Obsidian resolves it, case not counted: the path from the notes folder with or without `.md`, else for a bare name the note of that name nearest the top of the folder, else for a name with a folder the note whose path ends with it. A Markdown link is an inline link, a reference link by its definition or an image, outside code, HTML and frontmatter, as `@lezer/markdown` parses one, the parser the editor reads notes with. At most 1000 brackets of one paragraph and fewer in a very long one, nested at most 100 quotes and lists deep, are read as links. A note whose parse throws has none. Its target is a path from the note's folder, else from the notes folder, with or without `.md`, case not counted, its `%20` and the like decoded and its `#anchor` left off. A URL, a target that ends in `/`, `.` or `..` and one to no note whose name ends in another file's extension are left out, and any other target to no note is listed as one to a missing note. A wikilink and a Markdown link to the same note count once

A link to no note is drawn as text with `(no note)` and opens nothing. A note's links are listed once each in the order written, the notes linking to it in name order with the note itself left out, each list up to 200 rows

A note hetu moved keeps its place in the view under its new path, and the notes whose links still use its old one are listed under a heading of their own, until each is changed. No note is rewritten. A link that still leads to the note is no old one. Once another note is at the old path, only the notes that named it until then stay listed. At most 1000 old paths are known in all, for this run of the plugin only. A move by another program names no old path, so it lists nothing

hetu tells no plugin which note is current, so the view follows the note last opened, typed in or scrolled among those still open. A note closed is told only to a plugin that marked it, so the open notes are listed again when a note not known is heard of and when the view shows. hetu's layout places the view in its bottom panel under the note at first

- `hetu-plugin.json`: the manifest the plugins manager checks and the fake core grants
- `src/links.ts`: the wikilinks of a note and the index resolving every link
- `src/markdown.ts`: the Markdown links of a note
- `src/current.ts`: the note open in the editor as far as the plugin can tell
- `src/view.ts`: the view's lines and how a path is drawn
- `src/protocol.ts`: what the worker sends the frame
- `src/frame/`: the frame's page, its state apart from the page in `pane.ts`
- `../shared/`: what plugins with a frame share, the lines sent in pieces, drags, the theme and the build, and a path joined from a folder
- `src/worker.ts`: the plugin
- `test/`: the links and the index on their own, the plugin on `@hetu/sdk/testing` and its fake drawer

`npm test -- links/` runs the tests
