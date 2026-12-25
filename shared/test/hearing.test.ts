import { Refused, type Subscription } from '@hetu/sdk'
import { describe, expect, it } from 'vitest'
import { Hearing } from '../hearing.ts'

// A Hearing on subscriptions that write down what was done to them. standing names the topics the next one waits on
function made() {
  const done: string[] = []
  const state = { refuse: false, standing: [] as string[], end: () => {}, resync: () => {} }
  let count = 0
  const hearing = new Hearing(
    { try: async work => work.then(value => ({ ok: true as const, value }), refused => ({ ok: false as const, refused: refused as Refused })) },
    async (resync, ended): Promise<Subscription> => {
      const nth = ++count
      Object.assign(state, { resync, end: ended })
      done.push(`on ${nth}`)
      if (state.refuse) throw new Refused('switched-off', 'events.subscribe')
      return { topics: ['luoshu.changed'], standing: state.standing, off: async () => { done.push(`off ${nth}`) } }
    },
    () => done.push('heard'),
    () => done.push('lost'),
  )
  return { hearing, done, state }
}

describe('a subscription at start', () => {
  it('that is refused is one that ended', async () => {
    const { hearing, done, state } = made()
    state.refuse = true
    expect([await hearing.start(), hearing.blind, done]).toEqual([false, true, ['on 1', 'lost']])
  })

  it('says whether it is heard, which one that stands is not', async () => {
    expect(await made().hearing.start()).toBe(true)
    const { hearing, state } = made()
    state.standing = ['luoshu.changed']
    expect(await hearing.start()).toBe(false)
  })
})

describe('a subscription asked for again', () => {
  it('takes the one before off first, once however often it is asked meanwhile', async () => {
    const { hearing, done, state } = made()
    await hearing.start()
    state.end()
    await Promise.all([hearing.again(), hearing.again(), hearing.again()])
    expect(done).toEqual(['on 1', 'lost', 'off 1', 'on 2', 'heard'])
    expect(hearing.blind).toBe(false)
  })

  it('hears nothing while the gate holds it standing, until the resync that starts it', async () => {
    const { hearing, done, state } = made()
    await hearing.start()
    state.end()
    state.standing = ['luoshu.changed']
    await hearing.again()
    expect([hearing.blind, done.at(-1)]).toEqual([true, 'on 2'])
    state.resync()
    expect([hearing.blind, done.at(-1)]).toEqual([false, 'heard'])
  })
})
