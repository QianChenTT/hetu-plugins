import { actionPathProblem, type PluginContext } from '@hetu/sdk'
import { permanent, sample } from './schedule.ts'

// A commit of the notes folder's own history and a note with a text in it. hetu keeps one history per notes folder, so
// history finds it only while that folder is the one picked. Two folders that hold the same names each lack the other's
export type Mark = { readonly path: string, readonly commit: string }

type Ctx = Pick<PluginContext, 'history' | 'try'>

const commitId = /^[0-9a-f]{40}$/

// The mark as storage kept it. Anything else is read as none
export function markOf(kept: unknown): Mark | null {
  if (typeof kept !== 'object' || kept === null) return null
  const { path, commit } = kept as { path?: unknown, commit?: unknown }
  if (typeof path !== 'string' || actionPathProblem(path) !== null || typeof commit !== 'string' || !commitId.test(commit)) return null
  return { path, commit }
}

// Whether history holds the mark: held, gone, or why it can't say, null for an error that is no refusal. A text too
// large or not text is there all the same. A refusal that lasts is gone, as nothing will ever show the folder is the same
export type Answer = 'held' | 'gone' | { readonly code: string } | null

export async function askFor(ctx: Ctx, mark: Mark): Promise<Answer> {
  const read = await ctx.try(ctx.history.read({ ...mark })).catch(() => null)
  if (read === null) return null
  if (read.ok || read.refused.reason === 'too-large' || read.refused.reason === 'not-text') return 'held'
  return read.refused.code === 'not-found' || permanent(read.refused) ? 'gone' : read.refused
}

// A mark from the commit these notes went into, or with null, when the commit changed nothing, from the newest commit of
// one of them. A note removed in that commit has no text there and is passed over
export async function findMark(ctx: Ctx, paths: readonly string[], commit: string | null): Promise<Mark | null> {
  for (const path of sample(paths)) {
    let id = commit
    if (id === null) {
      const log = await ctx.try(ctx.history.log({ path, limit: 1 }))
      if (!log.ok) return null
      id = log.value.commits[0]?.commit ?? null
      if (id === null) continue
    }
    const answer = await askFor(ctx, { path, commit: id })
    if (answer === 'held') return { path, commit: id }
    if (answer !== 'gone') return null
  }
  return null
}
