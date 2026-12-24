import type { UiNode } from '@hetu/sdk'
import type { Embed } from './images.ts'

// The most images drawn at once. Each is a box of a caption and an image node, far under the nodes one draw may carry
export const MAX_SHOWN = 50
// The most a caption or alt text may hold
const MAX_TEXT = 200

const ROOT = { display: 'flex', 'flex-direction': 'column', height: '100%', padding: '8px 4px', 'box-sizing': 'border-box', 'overflow-y': 'auto' }
const HEADER = { padding: '6px 8px 2px', color: 'var(--hetu-color-muted)', 'font-size': '12px', 'font-weight': '600' }
const NOTE = { padding: '4px 8px', color: 'var(--hetu-color-muted)', 'font-size': '12px' }
const CARD = { display: 'flex', 'flex-direction': 'column', padding: '4px 8px 8px', 'flex-shrink': '0' }
const CAPTION = { color: 'var(--hetu-color-muted)', 'font-size': '12px', 'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis' }
// flex-start, as the card's column would stretch an image narrower than the panel to its width
const IMAGE = { 'align-self': 'flex-start', 'max-width': '100%', 'max-height': '320px', width: 'auto', height: 'auto', 'margin-top': '4px', 'border-radius': 'var(--hetu-radius)' }
const MISSING = { ...NOTE, 'font-style': 'italic', 'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis' }

// Control characters and the marks that set the direction of text, which could reorder or hide the text around a path,
// each drawn as U+FFFD
const HIDING = /[\p{Cc}\p{Bidi_Control}]/gu

export function shown(text: string): string {
  return text.replace(HIDING, '�').slice(0, MAX_TEXT)
}

// An image's path as a caption shows it: the name, then the folder
export function caption(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  return shown(folder === '' ? name : `${name} · ${folder}`)
}

// Node ids that stay with an image across draws, so the drawer keeps an image it already shows instead of loading it
// again after each keystroke
export class Ids {
  private readonly byPath = new Map<string, string>()
  private n = 0

  id(path: string): string {
    let id = this.byPath.get(path)
    if (id === undefined) {
      id = `i${++this.n}`
      this.byPath.set(path, id)
    }
    return id
  }

  // Gives an image a new id, so the drawer loads it again: the file changed on disk under the same path
  renew(path: string): void {
    this.byPath.delete(path)
  }

  // Drops the ids of images no longer drawn
  keep(paths: ReadonlySet<string>): void {
    for (const path of this.byPath.keys()) if (!paths.has(path)) this.byPath.delete(path)
  }

  clear(): void {
    this.byPath.clear()
  }
}

// One embed of the open note: the image file it resolved to, or null for one outside the notes folder or not found
export type Shown = { readonly embed: Embed, readonly path: string | null, readonly outside: boolean }

// What the view shows: the open note's path, or null with none, and its images in the order written
export type Look = {
  readonly note: string | null
  readonly images: readonly Shown[]
  readonly status: string | null
  readonly ids: Ids
}

export function viewOf(look: Look): UiNode {
  const drawn = new Set<string>()
  const children: UiNode[] = []
  if (look.status !== null) children.push({ id: 'status', kind: 'text', text: shown(look.status), style: { ...NOTE } })
  if (look.note === null) {
    children.push({ id: 'empty', kind: 'text', text: 'Open a note to see its images', style: { ...NOTE } })
  } else {
    // Embeds that resolve to one file show it once and count once
    const seen = new Set<string>()
    const images = look.images.filter(image => {
      if (image.path === null) return true
      if (seen.has(image.path)) return false
      seen.add(image.path)
      return true
    })
    const total = images.length
    const title = total > MAX_SHOWN ? `Images (first ${MAX_SHOWN} of ${total})` : `Images (${total})`
    children.push({ id: 'header', kind: 'text', text: title, style: { ...HEADER } })
    if (total === 0) children.push({ id: 'none', kind: 'text', text: 'None', style: { ...NOTE } })
    images.slice(0, MAX_SHOWN).forEach((image, at) => {
      if (image.path === null) {
        const why = image.outside ? 'not in the notes folder' : 'no image'
        children.push({ id: `missing-${at}`, kind: 'text', text: shown(`${image.embed.target} (${why})`), style: { ...MISSING } })
        return
      }
      drawn.add(image.path)
      const id = look.ids.id(image.path)
      const alt = shown(image.embed.alt ?? caption(image.path))
      children.push({
        id: `${id}-card`,
        kind: 'box',
        style: { ...CARD },
        children: [
          { id: `${id}-caption`, kind: 'text', text: caption(image.path), tip: shown(image.path), style: { ...CAPTION } },
          { id, kind: 'image', path: image.path, alt, style: { ...IMAGE } },
        ],
      })
    })
  }
  look.ids.keep(drawn)
  return { id: 'root', kind: 'box', style: { ...ROOT }, children }
}
