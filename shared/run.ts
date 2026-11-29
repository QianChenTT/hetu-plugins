// A name for this run of a worker or a frame's page, so what it numbers is told from what another run numbered
export function runName(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('')
}
