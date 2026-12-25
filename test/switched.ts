import { definePlugin, type EventOptions, type Plugin, type PluginContext, Refused } from '@hetu/sdk'
import type { FakeCore } from '@hetu/sdk/testing'

type Read = PluginContext['luoshu']['read']
type List = PluginContext['luoshu']['list']

// A plugin whose luoshu a test bends and whose resync it calls, as hetu drops events at a pick of another notes folder
// or after a gate outage, and whose subscription it ends, as hetu does when the human switches that item off. Both are
// called directly, not through the SDK's queue of events: the fake core has no way to drop or end a subscription's
// events or to take its gate down while a plugin runs, and overflowing the credits delivers an event first
export function switched(made: Plugin) {
  const subscribed = new Set<EventOptions>()
  const held: (() => void)[] = []
  const heldListings: (() => void)[] = []
  let picking = false
  let ended = false
  let waiting = false
  const topics = ['luoshu.changed', 'luoshu.outside']
  const test = {
    // Every path the plugin asked to read
    reads: [] as string[],
    listings: 0,
    // What a read of a path does instead of answering at once: refused with a code, or as a note over hetu's size for a
    // read, never answered, or answered with what the folder held when it was sent once release() is called
    bend: (_path: string): string | 'never' | 'late' | null => null,
    // The listing answers one name, its next page refused, as many times as this says
    cut: 0,
    // This many listings answer what the folder held when sent once releaseListings() is called
    lateListings: 0,
    held: () => held.length,
    heldListings: () => heldListings.length,
    release: () => { for (const free of held.splice(0)) free() },
    releaseListings: () => { for (const free of heldListings.splice(0)) free() },
    // Another notes folder behind the same luoshu, with no note's event reaching the plugin
    pick: async (fake: FakeCore, notes: Record<string, string>) => {
      picking = true
      const listed = await fake.call('luoshu.list', {})
      if (!listed.ok) throw new Error(`the old folder was not listed: ${listed.refusal.code}`)
      for (const path of (listed.result as { paths: string[] }).paths) if (!Object.hasOwn(notes, path)) await fake.luoshu.remove(path)
      for (const [path, text] of Object.entries(notes)) await fake.luoshu.write(path, text)
      await new Promise(resolve => setTimeout(resolve, 20))
      picking = false
    },
    resync: () => {
      waiting = false
      for (const each of [...subscribed]) each.onResync!(topics)
    },
    // The subscription ended and refused again, and each one the plugin makes after refused with this code until it is null
    refuseOn: null as string | null,
    ends: (code = 'switched-off') => {
      ended = true
      test.refuseOn = code
      for (const each of [...subscribed]) each.onEnded?.(new Refused(code as never, 'events.subscribe'), topics)
    },
    // The next subscription stands and hears nothing until resync(), as hetu holds one until its gate allows it
    stands: false,
    // How often the plugin subscribed
    subscribes: 0,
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
          if (bent === 'too-large') throw new Refused('failed', 'luoshu.read', { reason: 'too-large' })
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
          if (test.lateListings > 0) {
            test.lateListings--
            await new Promise<void>(resolve => heldListings.push(resolve))
            return page
          }
          if (test.cut === 0) return page
          test.cut--
          cutting = true
          return { paths: page.paths.slice(0, 1), next: page.paths[0]! }
        }
        const on: PluginContext['events']['on'] = async (named, handler, options) => {
          if (options?.onResync === undefined) return ctx.events.on(named, handler, options)
          test.subscribes++
          if (test.refuseOn !== null) throw new Refused(test.refuseOn as never, 'events.subscribe')
          const made = await ctx.events.on(named, event => (picking || ended || waiting ? undefined : handler(event)), options)
          ended = false
          waiting = test.stands
          subscribed.add(options)
          return {
            ...made,
            standing: waiting ? topics : made.standing,
            off: async () => {
              subscribed.delete(options)
              await made.off()
            },
          }
        }
        return made.spec.start({ ...ctx, luoshu: { ...ctx.luoshu, read, list }, events: { ...ctx.events, on } })
      },
    }),
  }
  return test
}
