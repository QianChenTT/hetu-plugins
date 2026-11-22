import type { UiNode } from '@hetu/sdk'

// A text shown whole or cut to fit what a draw call has room for, in nodes the drawer takes, and the measures behind it

// What one side of the texts shows past this is left out, and less when the draw call would pass its cap
export const MAX_SHOWN = 128 * 1024
// A text node holds at most MAX_NODE_TEXT
const CHUNK = 4000

export const MUTED = { color: 'var(--hetu-color-muted)', 'font-size': '12px' }
const PLAIN = { 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', 'font-family': 'monospace', 'font-size': '12px' }

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff

// The UTF-16 units of the character at at: 2 for a pair, 1 for anything else, half a pair alone included
function unitsAt(text: string, at: number): number {
  return isHigh(text.charCodeAt(at)) && isLow(text.charCodeAt(at + 1)) ? 2 : 1
}

// The UTF-8 bytes of the units, as the bridge counts them: half a pair alone is 2, so a pair is the 4 UTF-8 takes
function utf8(unit: number): number {
  if (unit < 0x80) return 1
  return unit < 0x800 || isHigh(unit) || isLow(unit) ? 2 : 3
}

// The bridge's measure of plain data, 8 a value and slot and the UTF-8 bytes of each key and string
function measure(value: unknown): number {
  let bytes = 8
  if (typeof value === 'string') for (let i = 0; i < value.length; i++) bytes += utf8(value.charCodeAt(i))
  else if (Array.isArray(value)) for (const item of value) bytes += 8 + measure(item)
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) bytes += measure(key) - 8 + measure(item)
  }
  return bytes
}

// What a value costs a draw call: the larger of the bridge's measure and its JSON length
export function weight(value: unknown): number {
  return Math.max(measure(value), JSON.stringify(value).length)
}

// What the character of units at at adds to a draw call, the larger of its UTF-8 bytes and its JSON length. JSON writes
// a quote, a backslash, backspace, tab, newline, form feed and carriage return in two characters and any other control
// character or half a pair in six
function costOf(text: string, at: number, units: number): number {
  if (units === 2) return 4
  const unit = text.charCodeAt(at)
  if (unit === 0x22 || unit === 0x5c) return 2
  if (unit < 0x20) return unit === 0x08 || unit === 0x09 || unit === 0x0a || unit === 0x0c || unit === 0x0d ? 2 : 6
  if (isHigh(unit) || isLow(unit)) return 6
  return utf8(unit)
}

// What one more node of a side costs a draw call, its slot included, with no text and with the longest cut line
const NODE_COST = weight({ id: 'old99999', kind: 'text', text: '', style: { ...PLAIN } }) + 8
const CUT_COST = weight({ id: 'old-cut', kind: 'text', text: `${Number.MAX_SAFE_INTEGER} more characters left out`, style: { ...MUTED } }) + 8

// The characters the human sees from at on, a pair counted once
function charactersFrom(text: string, at: number): number {
  let count = 0
  for (let i = at; i < text.length; i += unitsAt(text, i)) count++
  return count
}

// The text in nodes of at most CHUNK units, cut at MAX_SHOWN or once it would cost a draw call more than room, with a
// last line saying so. A cut never falls inside a pair, so no node holds half of one
export function plain(id: string, title: string, text: string, room: number): UiNode {
  const parts: string[] = []
  let from = 0
  let at = 0
  let spent = CUT_COST
  while (at < text.length) {
    const units = unitsAt(text, at)
    if (at + units > MAX_SHOWN) break
    const over = at + units - from > CHUNK
    const cost = costOf(text, at, units) + (at === from || over ? NODE_COST : 0)
    if (spent + cost > room) break
    if (over) {
      parts.push(text.slice(from, at))
      from = at
    }
    spent += cost
    at += units
  }
  if (at > from) parts.push(text.slice(from, at))
  const children: UiNode[] = [{ id: `${id}-title`, kind: 'text', text: title, style: { ...MUTED } }]
  parts.forEach((part, n) => children.push({ id: `${id}${n}`, kind: 'text', text: part, style: { ...PLAIN } }))
  if (at < text.length) children.push({ id: `${id}-cut`, kind: 'text', text: `${charactersFrom(text, at)} more characters left out`, style: { ...MUTED } })
  return { id, kind: 'scroll', children }
}
