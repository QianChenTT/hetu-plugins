// A path joined from a folder with ./ and ../ worked out, null when it climbs above the notes folder
export function joined(folder: string, target: string): string | null {
  const parts: string[] = folder === '' ? [] : folder.split('/')
  for (const part of target.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) return null
      parts.pop()
    } else {
      parts.push(part)
    }
  }
  return parts.length === 0 ? null : parts.join('/')
}
