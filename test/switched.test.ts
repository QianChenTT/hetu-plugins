import path from 'node:path'
import { definePlugin } from '@hetu/sdk'
import { fakeCore } from '@hetu/sdk/testing'
import { expect, it } from 'vitest'
import { switched } from './switched.ts'

const manifest = path.join(import.meta.dirname, '..', 'search', 'hetu-plugin.json')

it('picks another folder with no note\'s event reaching the plugin', async () => {
  const heard: (string | undefined)[] = []
  const test = switched(definePlugin({ start: async ctx => {
    await ctx.events.on(['luoshu.changed'], event => { heard.push(event.path) }, { onResync: () => {} })
  } }))
  const fake = fakeCore({ manifest, notes: { 'a.md': 'alpha', 'b.md': 'bravo' } })
  try {
    await fake.start(test.plugin)
    await test.pick(fake, { 'b.md': 'two', 'c.md': 'three' })
    expect(heard).toEqual([])
    expect([fake.luoshu.read('a.md'), fake.luoshu.read('b.md'), fake.luoshu.read('c.md')]).toEqual([undefined, 'two', 'three'])
    await fake.luoshu.write('d.md', 'four')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(heard).toEqual(['d.md'])
  } finally {
    await fake.close()
  }
})
