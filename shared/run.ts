// A name for this run of a worker, so a frame still open from a run before tells this run's messages as new
export function runName(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('')
}
