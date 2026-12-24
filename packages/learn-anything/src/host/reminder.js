/**
 * Daily「今日复习 N 项」reminder over dsh-schedule. One reminder per workspace: its
 * Session binding is kept in the selected `.learn/` store, so learning in several Sessions
 * does not stack reminders. Without the Schedule service none of this is mounted.
 * @module learn-anything/reminder
 */
import * as store from './store.js'
import { resolve } from 'node:path'
import { realpath, stat } from 'node:fs/promises'

export const REMINDER_TITLE = '今日复习'
export const REMINDER_PROMPT =
  '每日复习提醒：调用 learn_review(action="due")，用一两句话告诉学习者今天有几项到期，问是否现在花半分钟回想。' +
  '没有到期项就说今天无需复习。上次学习时间只引用工具给出的结果，不要推测，也不要开始新内容。'

// Exact v0.3 text distinguishes default tasks from learner-customized prompts.
export const LEGACY_REMINDER_PROMPT =
  '每日复习提醒：调用 review_due，只用一两句话告诉学习者「今日复习 N 项」（N 为到期项数；没有到期项就说今天没有要复习的），' +
  '并问是否现在开始。提到某一项是什么时候学的，只用 review_due 给出的上次答题时间（如「12 分钟前」「昨天」），' +
  '不要自己推测。不要开始新内容，全程用中文，不要描述你的推理。'

/** `HH:MM` or `HH:MM:SS` → the `HH:MM:SS` dsh-schedule expects. */
export function dailyAt(time, timeZone) {
  if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time)) throw new Error(`time must be HH:MM, got ${JSON.stringify(time)}`)
  return { time: time.length === 5 ? `${time}:00` : time, time_zone: timeZone }
}

// Agent presets construct their own reminder helpers, so the native-service
// queue must be shared by every helper in this host. Workspace identity, rather
// than a scoped schedule wrapper's object identity, owns the persisted binding.
// This serializes one process only; it is not a distributed service transaction.
const pending = new Map()
async function queue(cwd, operation) {
  // Session cwd may be a symlink alias. Resolve once before queuing and keep
  // store operations on this same physical path, even if the alias is retargeted.
  // Missing/non-directory workspaces fail before any native reminder is created.
  const key = await realpath(resolve(cwd))
  if (!(await stat(key)).isDirectory()) throw new Error('Reminder workspace must be a directory')
  const result = (pending.get(key) ?? Promise.resolve()).then(() => operation(key))
  const tail = result.then(() => {}, () => {})
  pending.set(key, tail)
  void tail.then(() => { if (pending.get(key) === tail) pending.delete(key) })
  return result
}

/**
 * @param schedule - the dsh-schedule service (`create`, `catalog`, `edit`)
 * @param defaults - `{ timeZone }` for a new reminder
 */
export function createReminders(schedule, defaults) {
  // Keep native service calls outside learner transactions: host timers must
  // not inherit a completed learner snapshot's async context.
  return {
    /**
     * Without a time, only look up the existing reminder. Creating or
     * restoring a schedule requires an explicit time from the learner.
     */
    ensure(cwd, sessionId, time, signal) {
      return queue(cwd, async (workspace) => {
        signal?.throwIfAborted()
        const saved = await store.withWorkspaceRead(workspace, () => store.readJson(store.paths(workspace).reminder, null))
        const existing = saved ? (await schedule.catalog()).find((e) => e.id === saved.id) : null
        if (!time) return existing ?? null
        if (!existing) {
          await store.validateStorePaths(workspace)
          const record = await schedule.create({ title: REMINDER_TITLE, prompt: REMINDER_PROMPT,
            timing: { kind: 'daily', daily: dailyAt(time, defaults.timeZone) },
            target: { kind: 'session', sessionId } }, sessionId, signal)
          try {
            await store.withWorkspaceWrite(workspace, () => store.writeJson(store.paths(workspace).reminder, { sessionId, id: record.id }))
          } catch (error) {
            if (typeof schedule.edit === 'function') {
              try {
                await schedule.edit({ id: record.id, action: 'delete', expectedUpdatedAt: record.updatedAt ?? null }, sessionId)
              } catch {}
            }
            throw error
          }
          return record
        }
        const patch = { timing: { kind: 'daily', daily: dailyAt(time, existing.timeZone) }, active: true }
        if (existing.prompt === LEGACY_REMINDER_PROMPT && existing.target?.sessionId === saved.sessionId) patch.prompt = REMINDER_PROMPT
        const record = await schedule.edit({ id: existing.id, action: 'update', expectedUpdatedAt: existing.updatedAt ?? null,
          patch }, sessionId, signal)
        if ('code' in record) throw new Error(record.code)
        return record
      })
    },
  }
}


/** Retarget an existing daily task in one native, version-checked edit. */
export function retargetReviewReminder(schedule, { cwd, topicId, sessionId, signal }) {
  return queue(cwd, async (workspace) => {
    if (workspace !== cwd) throw new Error('Learning workspace path changed')
    signal?.throwIfAborted()
    const saved = await store.withWorkspaceRead(workspace, () => store.readJson(store.paths(workspace).reminder, null))
    if (!saved?.id) return { status: 'unconfigured', changed: false }
    const existing = (await schedule.catalog()).find((entry) => entry.id === saved.id)
    if (!existing) return { status: 'deleted', changed: false }
    const prompt = `每日复习提醒：调用 learning_summary 读取主题 ${topicId}。告诉学习者到期项数，保留工具返回的学习入口。`
    const defaultPrompt = existing.prompt === REMINDER_PROMPT || existing.prompt === LEGACY_REMINDER_PROMPT
    if (existing.target?.kind !== 'session' || existing.kind !== 'daily' ||
        !(existing.prompt === prompt || (defaultPrompt && existing.target.sessionId === saved.sessionId))) {
      return { status: 'customized', changed: false }
    }
    if (existing.target.sessionId === sessionId && existing.prompt === prompt) {
      return { status: existing.status, changed: false }
    }
    // A due occurrence or one still executing may already belong to the old inbox.
    // Wait for native delivery to settle; the timestamp check also catches any
    // delivery, pause, or deletion that races this inspection.
    if (existing.executionActive || (existing.status === 'active' && !(Date.parse(existing.scheduledAt) > Date.now()))) {
      return { status: 'delivery_pending', changed: false }
    }
    const edit = await schedule.edit({
      id: existing.id, action: 'update', expectedUpdatedAt: existing.updatedAt ?? null,
      patch: { target: { kind: 'session', sessionId }, prompt },
    }, sessionId, signal)
    if ('code' in edit) return { status: edit.code, changed: false }
    return { status: edit.status, changed: true }
  })
}
