import path from 'node:path'
import { definePlugin, type Plugin, type PluginContext } from '@hetu/sdk'
import { type FakeCore, fakeCore, type FakeCoreOptions, FakeDrawer, type FakeFrame } from '@hetu/sdk/testing'
import { Pane } from '../src/frame/pane.ts'
import { shown } from '../../shared/shown.ts'
import search from '../src/worker.ts'

export const manifest = path.join(import.meta.dirname, '..', 'hetu-plugin.json')

const cores: FakeCore[] = []
const pumps: ReturnType<typeof setInterval>[] = []

// A fake core with a drawer, closed by close()
export function core(options: Omit<FakeCoreOptions, 'manifest' | 'drawer'> = {}): { fake: FakeCore, drawer: FakeDrawer } {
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

// Waits ms of the clock, however long each check takes
export async function until(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

// The paths a query found, or the refusal's code
export async function query(fake: FakeCore, text: unknown, grants?: Parameters<FakeCore['call']>[2]): Promise<string[] | string> {
  const reply = await fake.call('search.query', { text }, grants)
  return reply.ok ? (reply.result as { paths: string[] }).paths : reply.refusal.code
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export const finds = (fake: FakeCore, text: string, paths: string[], ms?: number) => until(async () => same(await query(fake, text), paths), ms)

// opened holds the note instance each open of the frame's answered, null when nothing opened
// link is the frame the pane posts to now and what the pane's drop of the drag tokens calls
export type Mounted = { frame: FakeFrame, pane: Pane, opened: (string | null)[], link: { frame: FakeFrame, drop?: () => void } }

// The view's frame loaded with a pane on it as the frame's script holds one, what the worker posts fed to it as it comes
// With kept, its page and pane still open under a worker started again, told to the worker as opened
export async function mount(drawer: FakeDrawer, kept?: Mounted): Promise<Mounted> {
  await until(() => drawer.instances().length > 0)
  const { instance, view } = drawer.instances().at(-1)!
  const frame = drawer.mountFrame(instance)
  const opened = kept?.opened ?? []
  const link: Mounted['link'] = kept?.link ?? { frame }
  link.frame = frame
  const pane = kept?.pane ?? new Pane({ post: data => link.frame.post(data), open: path => void opened.push(link.frame.open(path)), dropTokens: () => link.drop?.() })
  let fed = 0
  pumps.push(setInterval(() => {
    while (fed < frame.received.length) pane.receive(frame.received[fed++])
  }, 2))
  if (kept === undefined) pane.ready()
  else drawer.emit({ topic: 'view.opened', instance, view })
  return { frame, pane, opened, link }
}

// The text each row shows
export const rows = (pane: Pane): string[] => pane.paths.map(shown)

// search with parts of its ctx swapped by change, for a test that needs a call to fail in a way the fake core can't make
export function wrapped(change: (ctx: PluginContext) => Partial<PluginContext>): Plugin {
  return definePlugin({ start: ctx => search.spec.start({ ...ctx, ...change(ctx) }) })
}
