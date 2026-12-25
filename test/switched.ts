import { definePlugin, type Plugin, type PluginContext, Refused } from '@hetu/sdk'
import type { FakeCore } from '@hetu/sdk/testing'

type Read = PluginContext['luoshu']['read']
type List = PluginContext['luoshu']['list']

// A plugin whose luoshu a test bends and whose resync it calls, as hetu drops events at a pick of another notes folder
// or after a gate outage
export function switched(made: Plugin) {
  const resyncs: (() => void)[] = []
  const held: (() => void)[] = []
  const test = {
    // Every path the plugin asked to read
    reads: [] as string[],
    listings: 0,
    // What a read of a path does instead of answering at once: refused with a code, never answered, or answered with
    // what the folder held when it was sent once release() is called
    bend: (_path: string): string | 'never' | 'late' | null => null,
    // The listing answers one name, its next page refused, as many times as this says
    cut: 0,
    held: () => held.length,
    release: () => { for (const free of held.splice(0)) free() },
    resync: () => { for (const each of resyncs) each() },
    plugin: definePlugin({
      start: ctx => {
        let cutting = false
        const read: Read = async args => {
          test.reads.push(args.path)
          const bent = test.bend(args.path)
          if (bent === 'never') return new Promise(() => {})
          if (bent === 'late') {
            const answer = await ctx.luoshu.read(args)
            await new Promise<void>(resolve => held.push(resolve))
            return answer
          }
          if (bent !== null) throw new Refused(bent as never, 'luoshu.read')
          return ctx.luoshu.read(args)
        }
        const list: List = async args => {
          if (args?.after === undefined) test.listings++
          if (cutting) {
            cutting = false
            throw new Refused('unavailable', 'luoshu.list')
          }
          const page = await ctx.luoshu.list(args)
          if (test.cut === 0) return page
          test.cut--
          cutting = true
          return { paths: page.paths.slice(0, 1), next: page.paths[0]! }
        }
        const on: PluginContext['events']['on'] = (topics, handler, options) => {
          if (options?.onResync !== undefined) resyncs.push(() => options.onResync!(['luoshu.changed', 'luoshu.outside']))
          return ctx.events.on(topics, handler, options)
        }
        return made.spec.start({ ...ctx, luoshu: { ...ctx.luoshu, read, list }, events: { ...ctx.events, on } })
      },
    }),
  }
  return test
}

// Another notes folder behind the same luoshu, with no event telling of any note
export function pick(fake: FakeCore, notes: Record<string, string>): void {
  const held = (fake as unknown as { memory: { notes: Map<string, string> } }).memory.notes
  held.clear()
  for (const [path, text] of Object.entries(notes)) held.set(path, text)
}
