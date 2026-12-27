// Heartbeat mute-valve and host-watch perception helpers for SuperagentRuntime.
import { createHash, randomUUID } from 'node:crypto';
import { evaluateHeartbeatWorthiness } from './decision-service.js';
import { fail } from './store.js';

export function captureHeartbeatSnapshot(runtime, { nowMs = Date.now() } = {}) {
  const inboxRows = runtime.store.getDecisionInbox();
  const inbox = inboxRows
    .map((item) => `${item.id}:${item.status}:${item.updatedAt || ''}`)
    .sort();
  const activeRows = runtime.store.listTasks({ status: 'active', limit: 100 });
  const active = activeRows
    .map((item) => `${item.id}:${item.status}`)
    .sort();
  const doneRows = runtime.store.listTasks({ status: 'done', limit: 20 });
  const recentDone = doneRows
    .map((item) => `${item.id}:${item.finishedAt || ''}`)
    .sort();
  const goalRows = runtime.store.listGoals({ includeCompleted: false });
  const goals = goalRows
    .map((item) => `${item.id}:${item.status}:${item.updatedAt || ''}`)
    .sort();
  const memMeta = runtime.readMemoryMeta();
  const memory = {
    exists: Boolean(memMeta.exists),
    bytes: Number.isFinite(memMeta.bytes) ? memMeta.bytes : 0,
    updatedAt: memMeta.updatedAt || null,
  };

  const canonical = { inbox, active, recentDone, goals, memory };
  const digest = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  const snapshot = { ...canonical, digest, capturedAt: new Date(nowMs).toISOString() };
  return { canonical, snapshot };
}

export async function runHostPerceptionTick(runtime, { nowMs = Date.now(), signal } = {}) {
  if (runtime.stopped) return { woke: false, skipped: true, reason: 'stopped' };
  if (!runtime.store.isHeartbeatHostWatchEnabled()) return { woke: false, skipped: true, reason: 'disabled' };
  if (runtime.store.isPaused()) return { woke: false, skipped: true, reason: 'paused' };
  if (runtime.hostWatchRunning) return { woke: false, skipped: true, reason: 'busy' };

  const checkedAt = new Date(nowMs).toISOString();
  runtime.hostWatchRunning = true;
  try {
    const { canonical, snapshot } = captureHeartbeatSnapshot(runtime, { nowMs });
    const prev = runtime.store.getHeartbeatSnapshot('host-watch');
    const changedFields = [];
    if (prev) {
      for (const field of ['inbox', 'active', 'recentDone', 'goals', 'memory']) {
        if (JSON.stringify(prev[field]) !== JSON.stringify(canonical[field])) {
          changedFields.push(field);
        }
      }
    }

    if (!prev) {
      runtime.store.setHeartbeatSnapshot('host-watch', snapshot);
      runtime.store.recordHostWatchTick({ woke: false, reason: 'baseline_established', checkedAt });
      return { woke: false, reason: 'baseline_established', changedFields: [] };
    }

    const persistedLastWakeIso = runtime.store.getHostWatchStats().lastWakeAt;
    const persistedLastWakeMs = persistedLastWakeIso ? Date.parse(persistedLastWakeIso) : NaN;
    const lastWakeMs = Math.max(
      runtime.lastHostWatchWakeAt,
      Number.isFinite(persistedLastWakeMs) ? persistedLastWakeMs : 0,
    );
    const prevInboxSet = new Set(Array.isArray(prev.inbox) ? prev.inbox : []);
    const hasNewInbox = canonical.inbox.some((entry) => !prevInboxSet.has(entry));

    if (changedFields.length === 0) {
      if (canonical.inbox.length === 0) {
        runtime.store.recordHostWatchTick({ woke: false, reason: 'silent_no_change', checkedAt });
        return { woke: false, reason: 'silent_no_change', changedFields: [] };
      }
      const prevCapturedMs = prev.capturedAt ? Date.parse(prev.capturedAt) : NaN;
      const reminderRefMs = lastWakeMs > 0 ? lastWakeMs : (Number.isFinite(prevCapturedMs) ? prevCapturedMs : 0);
      const inboxReminderMs = Math.max(60_000, runtime.hostWatchInboxReminderMs);
      if (reminderRefMs > 0 && nowMs >= reminderRefMs && (nowMs - reminderRefMs) < inboxReminderMs) {
        runtime.store.recordHostWatchTick({ woke: false, reason: 'inbox_reminder_cooldown', checkedAt });
        return { woke: false, reason: 'inbox_reminder_cooldown', changedFields: [] };
      }
    }

    if (changedFields.length > 0 && !hasNewInbox) {
      const defaultCooldownMs = Math.max(30_000, runtime.store.getHeartbeatPollMinutes() * 60_000 - 5_000);
      const cooldownMs = runtime.hostWatchCooldownMs ?? defaultCooldownMs;
      if (lastWakeMs > 0 && nowMs >= lastWakeMs && (nowMs - lastWakeMs) < cooldownMs) {
        // Leave snapshot untouched so deferred substantive changes are re-evaluated after cooldown.
        runtime.store.recordHostWatchTick({ woke: false, reason: 'cooldown', checkedAt });
        return { woke: false, reason: 'cooldown', changedFields };
      }
    }

    const softOnly = !hasNewInbox
      && changedFields.length > 0
      && changedFields.every((field) => field === 'goals' || field === 'memory');
    if (softOnly && runtime.decisionsEnabled('heartbeat')) {
      const worth = await evaluateHeartbeatWorthiness({
        scheduleKey: 'host-watch',
        changedFields,
        summary: {
          inboxCount: canonical.inbox.length,
          activeCount: canonical.active.length,
          recentDoneCount: canonical.recentDone.length,
          goalsCount: canonical.goals.length,
          memoryExists: canonical.memory.exists,
          memoryBytes: canonical.memory.bytes,
          dueTodos: 0,
          overdueTodos: 0,
          dueReviews: 0,
        },
        config: runtime.decisionConfig,
        service: runtime.activeDecisionService(),
        signal: signal || runtime.abort.signal,
        logger: runtime.logger,
      });
      if (worth && worth.worthNotifying === false) {
        runtime.store.setHeartbeatSnapshot('host-watch', snapshot);
        runtime.store.recordHostWatchTick({ woke: false, reason: 'decision_low_signal', checkedAt });
        return { woke: false, reason: 'decision_low_signal', changedFields, decision: { prob: worth.prob } };
      }
    }

    const reason = (hasNewInbox || (changedFields.length === 0 && canonical.inbox.length > 0))
      ? 'inbox_attention'
      : 'state_changed';
    const observation = [
      '[SuperAgent Host Watch]',
      `reason=${reason}`,
      `changedFields=${changedFields.join(',') || 'none'}`,
      `inbox=${canonical.inbox.length} active=${canonical.active.length} recentDone=${canonical.recentDone.length} goals=${canonical.goals.length} memoryBytes=${canonical.memory.bytes}`,
      'Check superagent_list(status="attention") and recent task changes; send a concise update only if user action is needed.',
    ].join('\n');

    const masterId = runtime.store.getMasterSessionId();
    if (!masterId || runtime.archivedAncestor(masterId) || typeof runtime.sessionController?.prompt !== 'function') {
      runtime.store.recordHostWatchTick({ woke: false, reason: 'no_target', checkedAt });
      return { woke: false, reason: 'no_target', changedFields };
    }

    try {
      const resolved = await runtime.sessionController.resolveAgent?.(masterId);
      if (!resolved?.agent || resolved?.error) {
        runtime.store.recordHostWatchTick({ woke: false, reason: 'no_target', checkedAt });
        return { woke: false, reason: 'no_target', changedFields };
      }
      runtime.decorateAgent(resolved.agent);
      await runtime.sessionController.prompt(
        {
          requestId: `sa-watch-${randomUUID().slice(0, 8)}`,
          sessionId: masterId,
          mode: 'queue',
          content: [{ type: 'text', text: observation }],
        },
        signal || runtime.abort.signal,
      );
    } catch (error) {
      const code = error?.code || error?.name || 'unknown';
      runtime.logger.warn?.(`Host watch session prompt failed (code=${code})`);
      runtime.store.recordHostWatchTick({ woke: false, reason: 'delivery_error', checkedAt });
      return { woke: false, reason: 'delivery_error', changedFields };
    }

    const delivery = 'session_prompt';
    runtime.store.setHeartbeatSnapshot('host-watch', snapshot);
    runtime.lastHostWatchWakeAt = nowMs;
    runtime.store.recordHostWatchTick({ woke: true, reason, delivery, checkedAt });
    return { woke: true, reason, delivery, changedFields };
  } finally {
    runtime.hostWatchRunning = false;
  }
}

export async function checkHeartbeat(runtime, {
  scheduleKey = 'default',
  dueTodos = 0,
  overdueTodos = 0,
  dueReviews = 0,
  force = false,
  signal,
} = {}) {
  const parseNonNegInt = (val, label) => {
    if (val === undefined || val === null) return 0;
    const num = Number(val);
    if (!Number.isInteger(num) || num < 0) {
      throw fail(`${label} 必须是非负整数`);
    }
    return num;
  };
  const safeDueTodos = parseNonNegInt(dueTodos, 'dueTodos');
  const safeOverdueTodos = parseNonNegInt(overdueTodos, 'overdueTodos');
  const safeDueReviews = parseNonNegInt(dueReviews, 'dueReviews');
  const normalizedKey = runtime.store.normalizeHeartbeatKey(scheduleKey);
  const valveEnabled = runtime.store.isHeartbeatMuteValveEnabled();

  const { canonical, snapshot } = captureHeartbeatSnapshot(runtime);
  const { inbox, active, recentDone, goals, memory } = canonical;
  const prev = runtime.store.getHeartbeatSnapshot(normalizedKey);

  const changedFields = [];
  if (prev) {
    for (const field of ['inbox', 'active', 'recentDone', 'goals', 'memory']) {
      if (JSON.stringify(prev[field]) !== JSON.stringify(canonical[field])) {
        changedFields.push(field);
      }
    }
  }

  const buildResult = ({ muted, reason, decision = null }) => {
    const stats = runtime.store.recordHeartbeatCheck({ scheduleKey: normalizedKey, muted, reason });
    const guidance = muted
      ? 'No substantive changes, attention items, or due reminders. Reply with a single brief silent acknowledgment line and do not dispatch workers or produce a long briefing.'
      : 'Proceed with composing the scheduled briefing.';
    return {
      muted,
      valveEnabled,
      action: muted ? 'mute' : 'wake',
      reason,
      scheduleKey: normalizedKey,
      changedFields,
      decision,
      stats,
      guidance,
    };
  };

  if (!valveEnabled) {
    runtime.store.setHeartbeatSnapshot(normalizedKey, snapshot);
    return buildResult({ muted: false, reason: 'valve_disabled' });
  }
  if (force === true) {
    runtime.store.setHeartbeatSnapshot(normalizedKey, snapshot);
    return buildResult({ muted: false, reason: 'forced' });
  }
  if (Date.now() < runtime.manualRunBypassUntil) {
    runtime.manualRunBypassUntil = 0;
    runtime.store.setHeartbeatSnapshot(normalizedKey, snapshot);
    return buildResult({ muted: false, reason: 'manual_run' });
  }
  if (inbox.length > 0) {
    runtime.store.setHeartbeatSnapshot(normalizedKey, snapshot);
    return buildResult({ muted: false, reason: 'inbox_attention' });
  }
  if (safeDueTodos > 0 || safeOverdueTodos > 0 || safeDueReviews > 0) {
    runtime.store.setHeartbeatSnapshot(normalizedKey, snapshot);
    return buildResult({ muted: false, reason: 'due_items' });
  }
  if (!prev) {
    runtime.store.setHeartbeatSnapshot(normalizedKey, snapshot);
    return buildResult({ muted: false, reason: 'initial_baseline' });
  }
  if (changedFields.length === 0) {
    return buildResult({ muted: true, reason: 'no_substantive_change' });
  }

  runtime.store.setHeartbeatSnapshot(normalizedKey, snapshot);
  const softOnly = changedFields.every((field) => field === 'goals' || field === 'memory');
  if (softOnly && runtime.decisionsEnabled('heartbeat')) {
    const worth = await evaluateHeartbeatWorthiness({
      scheduleKey: normalizedKey,
      changedFields,
      summary: {
        inboxCount: inbox.length,
        activeCount: active.length,
        recentDoneCount: recentDone.length,
        goalsCount: goals.length,
        memoryExists: memory.exists,
        memoryBytes: memory.bytes,
        dueTodos: safeDueTodos,
        overdueTodos: safeOverdueTodos,
        dueReviews: safeDueReviews,
      },
      config: runtime.decisionConfig,
      service: runtime.activeDecisionService(),
      signal,
      logger: runtime.logger,
    });
    if (worth && worth.worthNotifying === false) {
      return buildResult({ muted: true, reason: 'decision_low_signal', decision: { prob: worth.prob } });
    }
    if (worth) {
      return buildResult({ muted: false, reason: 'state_changed', decision: { prob: worth.prob } });
    }
  }
  return buildResult({ muted: false, reason: 'state_changed' });
}
