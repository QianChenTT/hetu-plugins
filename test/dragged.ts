import { DRAG_PREFIX, type FrameView } from '@hetu/sdk/frame'
import type { FakeFrame } from '@hetu/sdk/testing'
import { dragNotes } from '../shared/drag.ts'

// The drags of one note's row on a frame's tokens, the pointer and the drag made by the test. issued holds every token
// asked for, oldest first
export function dragged(frame: FakeFrame, path: string) {
  const list = new EventTarget()
  const issued: (string | null)[] = []
  const view = {
    dragToken: async (note: string) => {
      const token = frame.dragToken(note)
      issued.push(token)
      return token
    },
  } as unknown as FrameView
  const drags = dragNotes(view, list as HTMLElement, () => path)
  return {
    issued,
    drop: () => drags.drop(),
    press: () => {
      for (const type of ['pointerover', 'pointerdown']) list.dispatchEvent(new Event(type))
    },
    // The text a drag carries, null for a drag stopped
    drag: () => {
      const data: string[] = []
      const event = Object.assign(new Event('dragstart', { cancelable: true }), { dataTransfer: { setData: (_: string, text: string) => data.push(text) } })
      return list.dispatchEvent(event) ? data[0]! : null
    },
  }
}
