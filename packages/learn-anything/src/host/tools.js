/**
 * Public tool calls, including direct calls in offline evaluations. Host calls
 * may already have a workspace snapshot, which the store reuses. A tool that
 * needs a remote decision owns its transaction boundaries instead.
 */
import { withWorkspaceRead, withWorkspaceWrite } from './store.js'
import { learnMap as map } from './tools/map.js'
import { learnNote as note } from './tools/note.js'
import { learnReview as review } from './tools/review.js'
import { learnVisual as visual } from './tools/visual.js'

function atomic(tool) {
  if (tool.managesTransaction) return tool
  return {
    ...tool,
    execute(args, env) {
      const readOnly = tool.isReadOnly?.(args) ?? tool.readOnly
      const transaction = readOnly ? withWorkspaceRead : withWorkspaceWrite
      return transaction(env.cwd, async () => {
        env.signal?.throwIfAborted()
        const result = await tool.execute(args, env)
        env.signal?.throwIfAborted()
        return result
      })
    },
  }
}

export const learnMap = atomic(map)
export const learnNote = atomic(note)
export const learnReview = atomic(review)
export const learnVisual = atomic(visual)
export const ALL_TOOLS = [learnMap, learnNote, learnReview, learnVisual]
export { INGEST_TOOLS } from './ingest.js'
