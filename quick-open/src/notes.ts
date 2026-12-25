import { Refused } from '@hetu/sdk'

// The note names, listed a page at a time and filtered as the human types

// Pages listed each time, 1,000 names each
export const PAGES = 20
// A throttled page is asked for again after RETRY_MS, until the listing waited WAIT_MS in all
export const RETRY_MS = 1000
export const WAIT_MS = 60_000

export type Page = { paths: string[], next: string | null }
export type Lister = (args: { after?: string }) => Promise<Page>
// cut says there were more names than PAGES pages, refused the refusal that ended the listing early
export type Listed = { names: string[], cut: boolean, refused: string | null }

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// Every name a page at a time, each page after the last name of the one before, up to PAGES pages. The luoshu charges a
// listing to the plugin's budget, so a page can come back throttled once the SDK's own retries ran out: the same page
// is asked for again. Any other refusal ends the listing with the names listed so far
// onPage hears each page's names as it comes, so the view shows names while the rest are listed
export async function listNames(list: Lister, wait = pause, onPage: (names: readonly string[]) => void = () => {}): Promise<Listed> {
  const names: string[] = []
  let after: string | undefined
  let waited = 0
  for (let page = 0; page < PAGES;) {
    let got: Page
    try {
      got = await list(after === undefined ? {} : { after })
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      if (err.code !== 'throttled' || waited >= WAIT_MS) return { names, cut: false, refused: err.code }
      await wait(RETRY_MS)
      waited += RETRY_MS
      continue
    }
    names.push(...got.paths)
    onPage(names)
    if (got.next === null) return { names, cut: false, refused: null }
    after = got.next
    page++
  }
  return { names, cut: true, refused: null }
}

const NOTE = '.md'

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
// in the whole path. Null when it doesn't match
function rankOf(name: string, path: string, query: string): number | null {
  if (name.includes(query)) return 0
  if (inOrder(name, query)) return 1
  if (path.includes(query)) return 2
  return inOrder(path, query) ? 3 : null
}

// The paths matching query, ignoring case, best first, at most max. A tie goes to the shorter name, then to path order.
// An empty query keeps path order
export function filterNames(paths: readonly string[], query: string, max: number): string[] {
  const wanted = query.trim().toLowerCase()
  if (wanted === '') return paths.slice(0, max)
  const scored: { path: string, rank: number, length: number }[] = []
  for (const path of paths) {
    const { name } = partsOf(path)
    const rank = rankOf(name.toLowerCase(), path.toLowerCase(), wanted)
    if (rank !== null) scored.push({ path, rank, length: name.length })
  }
  scored.sort((a, b) => a.rank - b.rank || a.length - b.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return scored.slice(0, max).map(found => found.path)
}
