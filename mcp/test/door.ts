import { MessageChannel, type MessagePort } from 'node:worker_threads'
import type { FakeCore, FakeReply } from '@hetu/sdk/testing'
import { doorId } from '../../hetu/core/api/ids.ts'
import { VERSION } from '../../hetu/core/api/version.ts'

// hetu's door played on the fake core's own router: a port registered as the utility process the core started, which
// the floor alone takes for the door, and the role door.handle given to the plugin under test, as the plugins manager
// gives it to the one plugin granted it. The fake core plays no door for a role's holder under test, so this reaches
// its router, plugin table and gate by their field names, which a change to the fake core may break
type Internals = {
  router: { register(port: MessagePort, caller: unknown, via: 'utility'): void }
  pluginsManager: { infos: Map<string, unknown>, roles: Map<string, string> }
  gate: { pairs: Map<string, readonly unknown[]> }
}

export type Grants = readonly Record<string, unknown>[]

export type Door = {
  // One door.handle call on behalf of label, the pair of the door and the label's client holding pairGrants when named
  handle(args: unknown, label?: string, pairGrants?: Grants): Promise<FakeReply>
  close(): void
}

const DEADLINE_MS = 35_000

export function door(fake: FakeCore, holder: string): Door {
  const inside = fake as unknown as Internals
  const caller = { kind: 'plugin', id: doorId, half: 'host', incarnation: 1 }
  inside.pluginsManager.infos.set(doorId, { state: 'ready', place: 'utility', incarnation: 1, serves: 'host', actions: {}, topics: [] })
  inside.pluginsManager.roles.set('door.handle', holder)
  const { port1, port2 } = new MessageChannel()
  inside.router.register(port1, caller, 'utility')
  const waiting = new Map<number, (reply: FakeReply) => void>()
  port2.on('message', (message: Record<string, unknown>) => {
    if (message.kind !== 'reply' || typeof message.id !== 'number') return
    const reply: FakeReply = message.ok === true ? { ok: true, result: message.result } : { ok: false, refusal: message.refusal as never }
    waiting.get(message.id)?.(reply)
    waiting.delete(message.id)
  })
  let next = 1
  return {
    handle(args, label, pairGrants) {
      if (label !== undefined && pairGrants !== undefined) inside.gate.pairs.set(`${doorId}\n${label.split('#')[0]}`, pairGrants)
      const id = next++
      return new Promise(resolve => {
        const timer = setTimeout(() => {
          waiting.delete(id)
          resolve({ ok: false, refusal: { code: 'timeout', action: 'door.handle' } })
        }, DEADLINE_MS)
        waiting.set(id, reply => {
          clearTimeout(timer)
          resolve(reply)
        })
        port2.postMessage({ v: VERSION, kind: 'call', id, action: 'door.handle', args, ...(label === undefined ? {} : { onBehalf: label }) })
      })
    },
    close() {
      port1.close()
      port2.close()
    },
  }
}
