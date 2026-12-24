# images

Images, a sandboxed plugin built on `@hetu/sdk`. Its view shows, for the note open in the editor, the images the note embeds, in the order written, each with its name and folder as a caption. hetu's layout places the view in its bottom panel under the note at first

The plugin doesn't read an image's bytes. It draws an `image` node naming the file and the core serves the image to the view, judged against the plugin's `luoshu.read` scope on each request (D-699). Chromium decodes it and an SVG is shown as an image, with no scripts

It holds `ui.read` on every note, to read the open note as typed, `luoshu.read` on image files only (`**/*.png` and the other seven extensions hetu shows, in lower and upper case), which lists them too, `events.subscribe` on `luoshu.changed` and `luoshu.outside` and `ui.view`. It can't read a note through the luoshu, and a file whose extension is in mixed case, `photo.Png`, is outside its grant and shows as no image

An embed is `![[name.png]]`, `![[name.png|alt text]]`, `![[name.png|300]]` (a size, no alt, the last bar piece and only when it reads as one) or `![alt](path.png)`, with a path in angle brackets, one level of parentheses or `%` escapes taken too, on one line. An escaped `/` or `\` (`%2F`, `%5C`) stays as written and never splits a folder, and a malformed escape leaves its part as written outside inline code and fenced blocks. A wikilink resolves as Obsidian resolves a link, case not counted: the path from the notes folder, else for a bare name the image of that name nearest the top of the folder, else for a name with a folder the image whose path ends with it. A Markdown path is tried from the note's folder, then from the top, then as a wikilink. A path climbing above the notes folder resolves to nothing. A web image, a data URL or another URL is drawn as text with `(not in the notes folder)` and never loaded, an embed that finds no image as text with `(no image)`. Embeds that resolve to one file show it once. Up to 50 images are drawn, each at its own size or shrunk to the panel's width and 320 px of height, never larger

At each start it lists every image file through every page of `luoshu.list`, a throttled page asked for again a second later for a minute in all, and lists them again half a second after a change to an image file is heard or after a resync, a listing overtaken by a newer one dropped. A changed image file gets a new node id, so the drawer loads it again. A listing refused for another reason keeps the images listed before and says so in the view. The note's text is read again only after the editor says it changed, and what was known of an instance is dropped when it opens or closes, since an id may come back for another note after the editor page reloads

- `hetu-plugin.json`: the manifest the plugins manager checks and the fake core grants, api 3 for `ui.read`
- `src/images.ts`: the embeds of a note and the index resolving them
- `src/current.ts`: the note open in the editor as far as the plugin can tell
- `src/view.ts`: the view's tree and the ids that keep each image node across draws
- `src/worker.ts`: the plugin
- `test/`: the embeds and the index on their own, the plugin on `@hetu/sdk/testing` and its fake drawer

`npm test -- images/` runs the tests
