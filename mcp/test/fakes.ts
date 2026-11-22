import { type Client, Refused } from '@hetu/sdk'

// A call a tool made on the client it was handed, with its args
export type Made = { action: string, args: Record<string, unknown> }
export type Commit = { commit: string, author: string, committer: string, date: string, message: string }

export const COMMIT = 'c'.repeat(40)
const versionOf = (n: number) => n.toString(16).padStart(64, '0')

// The client a handle call carries for the agent, in memory: notes with a version each, a history log for every path
// and any action refused with the code named or broken. changedAfterRead is a note's text once it was read
// and asked what core.identityAsk answers Every call lands in made, refused or not
export function agentClient(notes: Record<string, string> = {}, options: { log?: Commit[], refuse?: Record<string, string>, throws?: string, commit?: string | null, changedAfterRead?: string, asked?: string } = {}) {
  const made: Made[] = []
  const held = new Map(Object.entries(notes).map(([path, text], n) => [path, { text, version: versionOf(n + 1) }]))
  let written = 100
  const step = <T>(action: string, work: (args: Record<string, unknown>) => T) => async (args: Record<string, unknown>) => {
    made.push({ action, args })
    if (options.throws === action) throw new Error('broken')
    const code = options.refuse?.[action]
    if (code !== undefined) throw new Refused(code as 'not-granted', action)
    return work(args)
  }
  const client = {
    luoshu: {
      read: step('luoshu.read', ({ path }) => {
        const note = held.get(path as string)
        if (note === undefined) throw new Refused('not-found', 'luoshu.read')
        // Someone else's write landing between this read and the next write
        if (options.changedAfterRead !== undefined) held.set(path as string, { text: options.changedAfterRead, version: versionOf(written++) })
        return { path, ...note }
      }),
      list: step('luoshu.list', () => ({ paths: [...held.keys()].sort(), next: null })),
      write: step('luoshu.write', ({ path, text, baseVersion }) => {
        if (held.get(path as string)?.version !== baseVersion) throw new Refused('stale', 'luoshu.write')
        const version = versionOf(written++)
        held.set(path as string, { text: text as string, version })
        return { version }
      }),
    },
    history: {
      log: step('history.log', ({ limit }) => ({ commits: (options.log ?? []).slice(0, (limit as number | undefined) ?? 200) })),
      commit: step('history.commit', () => ({ commit: options.commit === undefined ? COMMIT : options.commit })),
    },
    // The lock answers with the time asked, as a lock with no cap of its own would, so a test sees what a tool asked
    lock: {
      set: step('lock.set', ({ ms }) => ({ ms })),
      clear: step('lock.clear', () => null),
    },
    call: (target: string, name: string, args: Record<string, unknown>) => step(`${target}.${name}`, () => ({ asked: options.asked ?? 'waiting' }))(args),
  }
  return { client: client as unknown as Client, made, held }
}
