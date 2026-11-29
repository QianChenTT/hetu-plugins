import { DRAG_PREFIX, type FrameView } from '@hetu/sdk/frame'

// Notes dragged out of a frame's list, each on a token of hetu's for one drag. A token is asked for a note row the
// pointer rests on for REST_MS, so it is held by the time a drag starts, and kept until a drag takes it or it is
// TOKEN_MS old. hetu's last 30 minutes
const REST_MS = 100
const TOKEN_MS = 25 * 60 * 1000

// Drags on list of the notes pathOf finds under an event. again() asks anew for the notes given no token, as when the
// rows changed, since what the plugin reads may have changed too
export function dragNotes(view: FrameView, list: HTMLElement, pathOf: (event: Event) => string | undefined): { again(): void } {
  // null is a note hetu gave none for, outside the plugin's read
  const tokens = new Map<string, { token: string | null, at: number }>()
  const asking = new Set<string>()
  const token = (path: string) => {
    const held = tokens.get(path)
    if ((held !== undefined && (held.token === null || Date.now() - held.at < TOKEN_MS)) || asking.has(path)) return
    asking.add(path)
    void view.dragToken(path).then(given => {
      asking.delete(path)
      tokens.set(path, { token: given, at: Date.now() })
    })
  }
  // Asked once the pointer rests on a note row or presses it, so a scroll sliding rows under the pointer asks for none
  // and the plugin stays far under hetu's 1000 tokens, past which the oldest end
  let resting: ReturnType<typeof setTimeout> | undefined
  list.addEventListener('pointerover', event => {
    clearTimeout(resting)
    const path = pathOf(event)
    if (path !== undefined) resting = setTimeout(() => token(path), REST_MS)
  })
  list.addEventListener('pointerdown', event => {
    const path = pathOf(event)
    if (path !== undefined) token(path)
  })
  list.addEventListener('dragstart', event => {
    const path = pathOf(event)
    if (path === undefined) return event.preventDefault()
    const held = tokens.get(path)
    if (held !== undefined && held.token === null) return event.preventDefault()
    tokens.delete(path)
    if (held === undefined || held.token === null || Date.now() - held.at >= TOKEN_MS || event.dataTransfer === null) {
      event.preventDefault()
      token(path)
      return
    }
    event.dataTransfer.setData('text/plain', `${DRAG_PREFIX}${held.token}`)
    event.dataTransfer.effectAllowed = 'copy'
  })
  list.addEventListener('dragend', event => {
    const path = pathOf(event)
    if (path !== undefined) token(path)
  })
  return {
    again() {
      for (const [path, held] of tokens) if (held.token === null) tokens.delete(path)
    },
  }
}
