import path from 'node:path'
import { definePlugin } from '@hetu/sdk'
import { type FakeCore, fakeCore, type FakeCoreOptions, FakeDrawer, type FakeFrame } from '@hetu/sdk/testing'
import { Explorer } from '../src/explorer.ts'
import { keyOf, labelOf, Pane, type Row } from '../src/frame/pane.ts'

export const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')

// The wait between two listings for tests that make one change after another, where GAP_MS would only slow them
export const QUICK_MS = 10
export const quick = definePlugin({ start: ctx => new Explorer(ctx, QUICK_MS).start() })

const cores: FakeCore[] = []
const pumps: ReturnType<typeof setInterval>[] = []

// A fake core with a drawer, closed by close()
export function core(options: Omit<FakeCoreOptions, 'manifest' | 'drawer'> & { manifest?: FakeCoreOptions['manifest'] } = {}): { fake: FakeCore, drawer: FakeDrawer } {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer, ...options })
  cores.push(fake)
  return { fake, drawer }
}

export async function close(): Promise<void> {
  for (const pump of pumps.splice(0)) clearInterval(pump)
  for (const made of cores.splice(0)) await made.close()
}

export const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

export async function until(check: () => boolean, ms = 3000): Promise<void> {
  for (let waited = 0; !check(); waited += 10) {
    if (waited > ms) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// fed says the pane took every message the worker posted so far, opened holds the note instance each open of the
// frame's answered, null when nothing opened
export type Mounted = { frame: FakeFrame, pane: Pane, instance: string, fed: () => boolean, opened: (string | null)[] }

// The view's frame loaded with a pane on it as the frame's script holds one, what the worker posts fed to the pane as it
// comes. ready says the frame is ready, as the script does once it holds the port
export async function mount(drawer: FakeDrawer, ready = true): Promise<Mounted> {
  await until(() => drawer.instances().length > 0)
  const instance = drawer.instances().at(-1)!.instance
  const frame = drawer.mountFrame(instance)
  const opened: (string | null)[] = []
  const pane = new Pane({ post: data => void frame.post(data), open: path => void opened.push(frame.open(path)), dropTokens: () => {} }, { mac: false })
  let fed = 0
  pumps.push(setInterval(() => {
    while (fed < frame.received.length) pane.receive(frame.received[fed++])
  }, 2))
  if (ready) pane.ready()
  return { frame, pane, instance, fed: () => fed === frame.received.length, opened }
}

// The explorer started on notes with its frame mounted and its first tree shown
export async function started(notes: Record<string, string>, made = core({ notes }), plugin = quick) {
  await made.fake.start(plugin)
  const mounted = await mount(made.drawer)
  await until(() => shown(mounted))
  return { ...made, ...mounted }
}

// The run the last tree the frame got was listed in, which it asks under
export const runOf = (frame: FakeFrame) => (frame.received.findLast(data => (data as { type?: string }).type === 'tree') as { run: string }).run

// Whether the frame took a whole tree and every message after it
export const shown = (mounted: Mounted) => mounted.fed() && mounted.frame.received.some(data => (data as { type?: string, last?: boolean }).type === 'tree' && (data as { last: boolean }).last)

// The rows as the frame shows them: a folder's arrow and name, a note's name
export const text = (row: Row) => (row.kind === 'folder' ? `${row.open ? '▾' : '▸'} ${labelOf(row)}` : labelOf(row))
export const rows = (pane: Pane) => pane.rows.map(text)

// The key of the row a text names, the one a click on it hits
export function row(pane: Pane, label: string): string {
  const found = pane.rows.find(at => text(at) === label)
  if (found === undefined) throw new Error(`no row ${label} in ${JSON.stringify(rows(pane))}`)
  return keyOf(found)
}

// A click on a row: selected, then opened as the human's after the press when it is a note, or folded when a folder
export function click(mounted: Mounted, label: string): void {
  mounted.frame.pressed()
  mounted.pane.activate(row(mounted.pane, label))
}
