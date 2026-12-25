import { Refused } from '@hetu/sdk'

// The notes' paths, listed a page at a time and ranked as the human types

// A throttled page is asked for again after RETRY_MS, until the listing waited WAIT_MS in all
export const RETRY_MS = 1000
export const WAIT_MS = 60_000

export type Page = { paths: string[], next: string | null }
export type Lister = (args: { after?: string }) => Promise<Page>
// refused is the refusal that ended the listing early, null when every page came
export type Listed = { paths: string[], refused: string | null }

// A note, the files Files shows as notes
const NOTE = '.md'

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// The path of every note, a page at a time, each page after the last name of the one before. The luoshu charges a
// listing to the plugin's budget, so a page can come back throttled once the SDK's own retries ran out: the same page
// is asked for again. Any other refusal ends the listing with the paths listed so far
// onPage hears the paths listed as each page comes, so the view shows notes while the rest are listed
export async function listPaths(list: Lister, wait = pause, onPage: (paths: readonly string[]) => void = () => {}): Promise<Listed> {
  const paths: string[] = []
  let after: string | undefined
  let waited = 0
  for (;;) {
    let got: Page
    try {
      got = await list(after === undefined ? {} : { after })
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      if (err.code !== 'throttled' || waited >= WAIT_MS) return { paths, refused: err.code }
      await wait(RETRY_MS)
      waited += RETRY_MS
      continue
    }
    paths.push(...got.paths.filter(path => path.endsWith(NOTE)))
    onPage(paths)
    if (got.next === null) return { paths, refused: null }
    after = got.next
  }
}

// A path as a row shows it: the name, a note's without .md as file-explorer shows it, and the folder, '' at the top
export function partsOf(path: string): { name: string, folder: string } {
  const cut = path.lastIndexOf('/')
  const file = path.slice(cut + 1)
  return { name: file.endsWith(NOTE) ? file.slice(0, -NOTE.length) : file, folder: path.slice(0, Math.max(cut, 0)) }
}

// Whether the letters of query are in text in that order
function inOrder(text: string, query: string): boolean {
  let from = 0
  for (const letter of query) {
    const found = text.indexOf(letter, from)
    if (found < 0) return false
    from = found + letter.length
  }
  return true
}

// How well a path matches, best first: the whole query in the name, its letters in order in the name, then the same two
// in the whole path. No row shows .md, so it counts only for a query with a dot, plan.md say. Null when it doesn't match
function rankOf(name: string, path: string, query: string): number | null {
  if (name.includes(query)) return 0
  if (inOrder(name, query)) return 1
  const bare = path.endsWith(NOTE) ? path.slice(0, -NOTE.length) : path
  if ((query.includes('.') ? path : bare).includes(query)) return 2
  return inOrder(bare, query) ? 3 : null
}

// Text as it is matched: one spelling for a letter and its accent, whether stored as one character or two, and no case
const folded = (text: string) => text.normalize('NFC').toLowerCase()

// The paths matching query, ignoring case, best first, at most max. A tie goes to the shorter name, then to path order.
// An empty query keeps path order
export function rankPaths(paths: readonly string[], query: string, max: number): string[] {
  const wanted = folded(query.trim())
  if (wanted === '') return paths.slice(0, max)
  const scored: { path: string, rank: number, length: number }[] = []
  for (const path of paths) {
    const { name } = partsOf(path)
    const rank = rankOf(folded(name), folded(path), wanted)
    if (rank !== null) scored.push({ path, rank, length: name.normalize('NFC').length })
  }
  scored.sort((a, b) => a.rank - b.rank || a.length - b.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return scored.slice(0, max).map(found => found.path)
}
