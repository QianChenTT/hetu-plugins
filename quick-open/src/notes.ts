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

type Scored = { name: string, rank: number, at: number }

// Where the query's letters fall in name in order, ignoring case: the whole query as a substring ranks first, then
// letters in order, each by where the match starts. Null when they don't
function score(name: string, query: string): Scored | null {
  const lower = name.toLowerCase()
  const whole = lower.indexOf(query)
  if (whole >= 0) return { name, rank: 0, at: whole }
  let from = 0
  let first = -1
  for (const letter of query) {
    const found = lower.indexOf(letter, from)
    if (found < 0) return null
    if (first < 0) first = found
    from = found + letter.length
  }
  return { name, rank: 1, at: first }
}

// The names matching query, best first, at most max. An empty query keeps name order
export function filterNames(names: readonly string[], query: string, max: number): string[] {
  const wanted = query.trim().toLowerCase()
  if (wanted === '') return names.slice(0, max)
  const scored: Scored[] = []
  for (const name of names) {
    const found = score(name, wanted)
    if (found !== null) scored.push(found)
  }
  scored.sort((a, b) => a.rank - b.rank || a.at - b.at || a.name.length - b.name.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return scored.slice(0, max).map(found => found.name)
}
