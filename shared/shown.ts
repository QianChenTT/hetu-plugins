// Control characters and the marks that set the direction of text, which could reorder or hide the text around a name.
// Each is drawn as U+FFFD, so a name made only of them still draws as something and two names that differ only in them
// still differ. A path with a control character matches no grant and is never listed, so those reach the frame only in
// a typed path
const HIDING = /[\p{Cc}\p{Bidi_Control}]/gu

export function shown(text: string): string {
  return text.replace(HIDING, '\ufffd')
}
