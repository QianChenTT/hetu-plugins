import { DRAG_PREFIX, type FrameView } from '@hetu/sdk/frame'
import { describe, expect, it } from 'vitest'
import { dragNotes } from '../drag.ts'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

// A list of one note, todo.md, whose drags the test makes, with the tokens asked for answered in turn when late is off
function list() {
  const target = new EventTarget()
  const waiting: ((token: string) => void)[] = []
  const made = { asked: 0, late: false }
  const view = {
    dragToken: () => {
      const token = `t${++made.asked}`
      return made.late ? new Promise<string>(resolve => { waiting.push(() => resolve(token)) }) : Promise.resolve(token)
    },
  } as unknown as FrameView
  const drags = dragNotes(view, target as HTMLElement, () => 'todo.md')
  const send = (type: string) => target.dispatchEvent(new Event(type, { cancelable: true }))
  return {
    made, drags, send,
    answer: () => { for (const each of waiting.splice(0)) each('') },
    // The text a drag carries, null for a drag stopped
    drag: () => {
      const data: string[] = []
      const event = Object.assign(new Event('dragstart', { cancelable: true }), { dataTransfer: { setData: (_: string, text: string) => data.push(text) } })
      return target.dispatchEvent(event) ? data[0] : null
    },
  }
}

describe('the drag tokens dropped at a resync', () => {
  it('are not used again, and the row the pointer is on gets one at once', async () => {
    const { drags, send, drag } = list()
    send('pointerover')
    send('pointerdown')
    await tick()
    drags.drop()
    await tick()
    expect(drag()).toBe(`${DRAG_PREFIX}t2`)
  })

  it('are not kept when they were asked for before it and come after', async () => {
    const { made, drags, send, answer, drag } = list()
    made.late = true
    send('pointerdown')
    drags.drop()
    answer()
    await tick()
    expect(drag()).toBeNull()
  })

  it('are asked for no row once the pointer left the list', async () => {
    const { made, drags, send } = list()
    send('pointerover')
    send('pointerdown')
    send('pointerleave')
    await tick()
    drags.drop()
    expect(made.asked).toBe(1)
  })
})
