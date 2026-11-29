import { definePlugin, type PluginContext } from '@hetu/sdk'
import { type FakeCore, fakeCore, FakeDrawer } from '@hetu/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { FrameLines } from '../frame-lines.ts'

const manifest = {
  id: 'lines', name: 'Lines', version: '0.1.0', api: '^3',
  entries: { worker: 'dist/worker.js', frames: { lines: 'dist/lines.html' } },
  views: { lines: { title: 'Lines', kind: 'view', frame: 'lines' } },
  capabilities: [{ type: 'ui.view' }],
}
const cores: FakeCore[] = []

afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('nothing arrived in time')
    await tick(10)
  }
}

// A plugin of one frame view, its sender handed back and what its frames said written down
async function started(change = (ctx: PluginContext) => ctx) {
  const drawer = new FakeDrawer()
  const fake = fakeCore({ manifest, drawer })
  cores.push(fake)
  const heard: unknown[] = []
  const thrown: unknown[] = []
  let sender!: FrameLines<string>
  const plugin = definePlugin({
    start: ctx => {
      sender = new FrameLines<string>(change(ctx), data => heard.push(data), err => thrown.push(err))
      sender.start()
    },
  })
  expect(await fake.start(plugin)).toEqual({ state: 'ready' })
  await until(() => drawer.instances().length === 1)
  await tick(20)
  return { drawer, instance: drawer.instances()[0]!.instance, sender, heard, thrown }
}

const sent = (frame: { received: readonly unknown[] }) => frame.received.map(data => (data as { lines: string[] }).lines)

describe("the lines sent to a view's frames", () => {
  it('reach a frame that says ready after they were shown, and each change after', async () => {
    const { drawer, instance, sender, heard } = await started()
    sender.show(['a'])
    await tick(30)
    const frame = drawer.mountFrame(instance)
    await tick(30)
    expect(sent(frame)).toEqual([])
    frame.post({ type: 'ready' })
    await until(() => sent(frame).length === 1)
    sender.show(['a', 'b'])
    await until(() => sent(frame).length === 2)
    expect(sent(frame)).toEqual([['a'], ['a', 'b']])
    expect(heard).toEqual([])
  })

  it('wait for the first show when the frame is ready before it', async () => {
    const { drawer, instance, sender } = await started()
    const frame = drawer.mountFrame(instance)
    frame.post({ type: 'ready' })
    await tick(30)
    expect(sent(frame)).toEqual([])
    sender.show([])
    await until(() => sent(frame).length === 1)
  })

  it('go out only when they changed', async () => {
    const { drawer, instance, sender } = await started()
    const frame = drawer.mountFrame(instance)
    sender.show(['a'])
    sender.show(['a'])
    sender.show(['b'])
    sender.show(['b'])
    await tick(30)
    expect(sent(frame)).toEqual([['a'], ['b']])
  })

  it('go again after hetu refused them, with no ask from the frame, and not past newer ones', async () => {
    const { drawer, instance, sender } = await started()
    const frame = drawer.mountFrame(instance)
    drawer.refuseNext('view.post', 'throttled')
    sender.show(['a'])
    await until(() => sent(frame).length === 1)
    expect(sent(frame)).toEqual([['a']])
    drawer.refuseNext('view.post', 'throttled')
    sender.show(['b'])
    await tick(20)
    sender.show(['c'])
    await tick(700)
    expect(sent(frame)).toEqual([['a'], ['c']])
  })

  // Every post refused, the first and each of the three again
  async function givenUp(drawer: FakeDrawer, sender: FrameLines<string>, lines: string[]): Promise<void> {
    const posts = () => drawer.calls.filter(verb => verb === 'view.post').length
    const from = posts()
    for (let refused = 0; refused < 4; refused++) {
      drawer.refuseNext('view.post', 'throttled')
      if (refused === 0) void sender.show(lines)
      await until(() => posts() === from + refused + 1)
    }
    await tick(700)
    expect(posts()).toBe(from + 4)
  }

  it('given up on go again when they are shown again, the same ones, and then no more', async () => {
    const { drawer, instance, sender } = await started()
    const frame = drawer.mountFrame(instance)
    await givenUp(drawer, sender, ['a'])
    expect(sent(frame)).toEqual([])
    void sender.show(['a'])
    await until(() => sent(frame).length === 1)
    void sender.show(['a'])
    await tick(30)
    expect(sent(frame)).toEqual([['a']])
  })

  it('given up on go again when the view shows, and a view that has its lines is sent none', async () => {
    const { drawer, instance, sender } = await started()
    const frame = drawer.mountFrame(instance)
    const shows = async () => {
      drawer.emit({ topic: 'view.shown', instance, width: 100, height: 100 })
      await tick(30)
    }
    void sender.show(['a'])
    await until(() => sent(frame).length === 1)
    await shows()
    expect(sent(frame)).toEqual([['a']])
    await givenUp(drawer, sender, ['b'])
    await shows()
    expect(sent(frame)).toEqual([['a'], ['b']])
    await shows()
    expect(sent(frame)).toEqual([['a'], ['b']])
  })

  it('given up on while newer ones went out are not sent for the newer ones', async () => {
    const { drawer, instance, sender } = await started()
    const frame = drawer.mountFrame(instance)
    const posts = () => drawer.calls.filter(verb => verb === 'view.post').length
    void sender.show(['a'])
    await until(() => posts() === 1)
    for (let refused = 0; refused < 3; refused++) {
      drawer.refuseNext('view.post', 'throttled')
      if (refused === 0) void sender.show(['b'])
      await until(() => posts() === refused + 2)
    }
    const answer = drawer.delay('view.post')
    drawer.refuseNext('view.post', 'throttled')
    await until(() => posts() === 5)
    void sender.show(['c'])
    await until(() => posts() === 6)
    answer()
    await tick(30)
    void sender.show(['c'])
    await tick(30)
    expect(sent(frame)).toEqual([['a'], ['c']])
  })

  it('given up on go nowhere once their view is closed', async () => {
    const { drawer, instance, sender } = await started()
    drawer.mountFrame(instance)
    await givenUp(drawer, sender, ['a'])
    drawer.emit({ topic: 'view.closed', instance })
    await tick(20)
    const posts = drawer.calls.length
    void sender.show(['a'])
    drawer.emit({ topic: 'view.shown', instance, width: 100, height: 100 })
    await tick(30)
    expect(drawer.calls).toHaveLength(posts)
  })

  it('are done showing once hetu answered, so a caller that waits sends no faster than hetu takes them', async () => {
    const { drawer, instance, sender } = await started()
    drawer.mountFrame(instance)
    const answer = drawer.delay('view.post')
    let done = false
    const showing = sender.show(['a']).then(() => {
      done = true
    })
    await tick(30)
    expect(done).toBe(false)
    answer()
    await showing
  })

  it('are not sent again to a frame that never loaded, which asks with ready', async () => {
    const { drawer, sender } = await started()
    sender.show(['a'])
    await tick(700)
    expect(drawer.calls.filter(verb => verb === 'view.post')).toHaveLength(1)
  })

  // Nothing waits on a send a view or a frame asked for, so its throw is handed over and never left unhandled
  it('hand a throw that is no refusal to the plugin, whichever send threw', async () => {
    const broken = new TypeError('broken')
    const { drawer, instance, sender, thrown } = await started(ctx => ({ ...ctx, ui: { ...ctx.ui, on: ctx.ui.on.bind(ctx.ui), views: { ...ctx.ui.views, post: () => Promise.reject(broken) } } }))
    await sender.show(['a'])
    expect(thrown).toEqual([broken])
    drawer.mountFrame(instance).post({ type: 'ready' })
    await until(() => thrown.length === 2)
    drawer.emit({ topic: 'view.opened', instance, view: 'lines' })
    await until(() => thrown.length === 3)
  })

  it('go no further to a closed view', async () => {
    const { drawer, instance, sender } = await started()
    drawer.emit({ topic: 'view.closed', instance })
    await tick(20)
    sender.show(['a'])
    await tick(20)
    expect(drawer.calls).not.toContain('view.post')
  })

  it('leave every other message of a frame to the plugin, and none of a view not its own', async () => {
    const { drawer, instance, heard } = await started()
    drawer.mountFrame(instance).post({ type: 'define' })
    drawer.emit({ topic: 'view.message', instance: 'v99', data: { type: 'define' } })
    await tick(30)
    expect(heard).toEqual([{ type: 'define' }])
  })
})
