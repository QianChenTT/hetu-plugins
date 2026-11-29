// hetu's cap on one message either way between a worker and its frame (MAX_FRAME_MESSAGE in core/api/ui-limits.ts). A
// test holds it to hetu's
export const MAX_MESSAGE_BYTES = 64 * 1024

// The size hetu holds a message to (core/api/measure.ts): the UTF-8 bytes of every key and string, a surrogate counted
// 2, an array's indexes counted as keys and 8 for every value and every array slot
export function sizeOf(value: unknown): number {
  let bytes = 8
  if (typeof value === 'string') {
    for (let at = 0; at < value.length; at++) {
      const unit = value.charCodeAt(at)
      bytes += unit < 0x80 ? 1 : unit < 0x800 || (unit >= 0xd800 && unit <= 0xdfff) ? 2 : 3
    }
  } else if (Array.isArray(value)) {
    for (const [at, item] of value.entries()) bytes += slot(at, item)
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) bytes += sizeOf(key) - 8 + sizeOf(item)
  }
  return bytes
}

// Whether hetu takes the value as one message of a frame, which it holds to the cap as JSON text and as plain data
export const fits = (value: unknown) => JSON.stringify(value).length <= MAX_MESSAGE_BYTES && sizeOf(value) <= MAX_MESSAGE_BYTES

// What an item adds to an array at its index
export const slot = (at: number, item: unknown) => 8 + String(at).length + sizeOf(item)
