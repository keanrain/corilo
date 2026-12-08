import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import {
  buildMasterPrompt,
  buildWorkerPrompt,
  formatMasterRelayMessage,
  formatWorkerFollowupMessage,
  formatWorkerInitialMessage,
} from './prompts.js';
import { createMasterTools, createWorkerTools } from './tools.js';

const execFileAsync = promisify(execFile);

const TRANSIENT_ERROR_RE = /\b(408|429|500|502|503|504)\b|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|rate.?limit|overloaded|temporarily unavailable|fetch failed|socket hang up|timed?\s*out/i;

export function isTransientError(message) {
  return typeof message === 'string' && TRANSIENT_ERROR_RE.test(message);
}

export async function createGitWorktree(cwd, taskId, worktreeBaseDir) {
  const { stdout: topOut } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], { cwd });
  const repoRoot = topOut.trim();
  if (!repoRoot) throw new Error('工作目录不是有效的 git 仓库');
  const branch = `superagent/${taskId}`;
  const worktreePath = join(worktreeBaseDir, taskId);
  mkdirSync(dirname(worktreePath), { recursive: true });
  await execFileAsync('git', ['worktree', 'add', '-b', branch, worktreePath], { cwd: repoRoot });
  return { worktreePath, worktreeBranch: branch };
}

export class SuperagentRuntime {
  constructor(ctx, store, options = {}) {
    this.ctx = ctx;
    this.store = store;
    this.defaultCwd = options.defaultCwd || store.defaultCwd || process.cwd();
    this.worktreeBaseDir = options.worktreeBaseDir
      || (store.dbPath && store.dbPath !== ':memory:' ? join(dirname(store.dbPath), 'worktrees') : join(tmpdir(), 'corilo-superagent-worktrees'));
    this.workerPreset = options.workerPreset || 'superagent-worker';
    this.masterPreset = options.masterPreset || 'superagent-coordinator';
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.transientRetryDelayBaseMs = options.transientRetryDelayBaseMs ?? 3000;
    this.bindings = new Map(); // Agent -> (() => void)[]
    this.reportedInTurn = new Set(); // taskId -> reported during current turn
    this.pumping = false;
    this.pumpAgain = false;
    this.stopped = false;
    this.timer = null;
    this.abort = new AbortController();
    this.logger = typeof ctx.logger === 'function' ? ctx.logger('corilo-superagent') : console;
  }

  start() {
    const recovered = this.store.recoverInterrupted();
    if (recovered > 0) {
      this.logger.info?.(`Recovered ${recovered} interrupted superagent task(s) after restart`);
    }

    const existing = this.ctx.get?.('agents');
    if (existing && typeof existing.values === 'function') {
      for (const agent of existing.values()) {
        this.decorateAgent(agent);
      }
    }

    this.timer = setInterval(() => {
      void this.pumpEffects();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    void this.pumpEffects();
  }

  stop() {
    this.stopped = true;
    this.abort.abort();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const agent of [...this.bindings.keys()]) {
      this.releaseAgent(agent);
    }
  }

  get sessionController() {
    return this.ctx.get?.('sessionController') ?? this.ctx.sessionController ?? null;
  }

  get scheduleService() {
    return this.ctx.get?.('schedule') ?? this.ctx.schedule ?? null;
  }

  get workspaceRegistry() {
    return this.ctx.get?.('workspaceRegistry') ?? this.ctx.workspaceRegistry ?? null;
  }

  decorateAgent(agent) {
    if (!agent || !agent.id || this.bindings.has(agent)) return false;
    let masterId = this.store.getMasterSessionId();
    const agentPreset = agent.session?.meta?.agentPreset || agent.meta?.agentPreset || '';
    const isCoordinatorPreset = Boolean(this.masterPreset && agentPreset === this.masterPreset);
    const isMaster = Boolean((masterId && agent.id === masterId) || isCoordinatorPreset);
    if (isCoordinatorPreset && masterId !== agent.id) {
      masterId = this.store.setMasterSessionId(agent.id);
    }
    const task = isMaster ? null : this.store.getTaskBySessionId(agent.id);
    if (!isMaster && !task) return false;

    const scope = agent.ctx;
    if (!scope?.tools || !scope?.systemPrompt) return false;

    const disposers = [];
    if (isMaster) {
      for (const def of createMasterTools(this)) {
        disposers.push(scope.tools.register(def));
      }
      disposers.push(scope.systemPrompt.section({
        name: 'corilo-superagent-master',
        order: 900,
        interpolate: false,
        text: () => {
          const settings = this.store.getSettings();
          return buildMasterPrompt({
            masterSessionId: this.store.getMasterSessionId() || agent.id,
            maxConcurrent: settings.maxConcurrent,
            defaultCwd: settings.defaultCwd || this.defaultCwd,
            workspaces: settings.workspaces,
            customPrompt: settings.customPrompt,
          });
        },
      }));
    } else if (task) {
      for (const def of createWorkerTools(this, task.id)) {
        disposers.push(scope.tools.register(def));
      }
      disposers.push(scope.systemPrompt.section({
        name: 'corilo-superagent-worker',
        order: 900,
        interpolate: false,
        text: () => buildWorkerPrompt(this.store.getTask(task.id) ?? task),
      }));
    }

    this.bindings.set(agent, disposers);
    return true;
  }

  releaseAgent(agent) {
    const disposers = this.bindings.get(agent);
    if (!disposers) return;
    this.bindings.delete(agent);
    for (const dispose of disposers) {
      try { dispose?.(); } catch {}
    }
  }

  handleSessionEvent(session, event) {
    if (this.stopped || !session?.id || !event?.type) return;
    const task = this.store.getTaskBySessionId(session.id);
    if (!task || task.status !== 'running') return;

    if (event.type === 'turn/start') {
      this.reportedInTurn.delete(task.id);
      return;
    }

    if (event.type === 'turn/end') {
      if (event.error) {
        const msg = typeof event.error === 'string' ? event.error : (event.error.message || 'Worker 执行异常中止');
        if (isTransientError(msg) && task.transientRetries < 3) {
          const updated = this.store.incrementTransientRetries(task.id);
          const delayMs = this.transientRetryDelayBaseMs * (2 ** Math.max(0, updated.transientRetries - 1));
          try {
            this.store.queueMessageToWorker(
              task.id,
              `上一轮遇到瞬时错误（${msg}），这是第 ${updated.transientRetries}/3 次自动续跑，请检查当前进度后继续执行。`,
              { delayMs },
            );
            void this.pumpEffects();
          } catch {}
          return;
        }
        try {
          this.store.recordReport(task.id, { kind: 'failed', summary: msg });
          void this.pumpEffects();
        } catch {}
        return;
      }

      // Clean turn end without calling superagent_report: nudge once, then escalate to waiting_human.
      if (this.reportedInTurn.has(task.id)) {
        this.reportedInTurn.delete(task.id);
        return;
      }
      if (task.idleNudges < 1) {
        this.store.incrementIdleNudges(task.id);
        try {
          this.store.queueMessageToWorker(
            task.id,
            '你结束了当前轮次但尚未调用 `superagent_report`。请立即调用 `superagent_report` 汇报结果（`ready`）、进度（`progress`）或需要确认的问题（`blocked`）。',
          );
          void this.pumpEffects();
        } catch {}
      } else {
        try {
          this.store.recordReport(task.id, {
            kind: 'blocked',
            summary: 'Worker 连续结束轮次但未调用 superagent_report，已暂停以释放并发槽位。',
            humanAction: '请打开 Worker Session 检查当前进展，决定补充指令、重试或取消任务。',
          });
          void this.pumpEffects();
        } catch {}
      }
    }
  }

  checkTimeouts(nowMs = Date.now()) {
    const timedOut = this.store.findTimedOutRunning(nowMs);
    const maxMins = this.store.getMaxRuntimeMinutes();
    for (const task of timedOut) {
      try {
        this.store.recordReport(task.id, {
          kind: 'blocked',
          summary: `任务连续无进展或运行已超过 ${maxMins} 分钟，看门狗已暂停该任务并释放并发槽位。`,
          humanAction: '请检查 Worker Session 是否卡住，并决定继续、重试或取消。',
        });
        if (task.workerSessionId && this.sessionController) {
          try { this.sessionController.cancel({ sessionId: task.workerSessionId }); } catch {}
        }
      } catch {}
    }
    return timedOut.length;
  }

  async ensureMasterSession({ cwd } = {}) {
    const sc = this.sessionController;
    if (!sc) throw new Error('DSH sessionController 不可用');

    let masterId = this.store.getMasterSessionId();
    if (masterId) {
      const resolved = await sc.resolveAgent(masterId);
      if (!resolved?.error) {
        if (resolved?.agent) this.decorateAgent(resolved.agent);
        return { sessionId: masterId, created: false };
      }
      if (resolved.error.code !== 'session/not-found') {
        throw new Error(resolved.error.message || '无法恢复主 Session');
      }
    }

    const targetCwd = cwd || this.store.getDefaultCwd() || this.defaultCwd;
    const createReq = {
      ...(targetCwd ? { cwd: targetCwd } : {}),
      ...(this.masterPreset ? { agentPreset: this.masterPreset } : {}),
    };
    const created = await sc.create(createReq);
    masterId = created.sessionId;
    this.store.setMasterSessionId(masterId);

    const resolved = await sc.resolveAgent(masterId);
    if (resolved?.agent) this.decorateAgent(resolved.agent);
    try {
      await sc.rename({ sessionId: masterId, title: 'Superagent' });
    } catch {}

    return { sessionId: masterId, created: true };
  }

  async dispatchTask(args) {
    const task = this.store.createTask(args);
    if (!task.deduplicated) void this.pumpEffects();
    return task;
  }

  async handleWorkerReport(taskId, report) {
    this.reportedInTurn.add(taskId);
    const result = this.store.recordReport(taskId, report);
    void this.pumpEffects();
    return result;
  }

  async messageWorker(taskId, message) {
    const task = this.store.queueMessageToWorker(taskId, message);
    void this.pumpEffects();
    return task;
  }

  async retryTask(taskId, note = '') {
    const task = this.store.retryTask(taskId, note);
    void this.pumpEffects();
    return task;
  }

  async cancelTask(taskId, reason = '') {
    const task = this.store.cancelTask(taskId, reason);
    if (task.workerSessionId && this.sessionController) {
      try {
        this.sessionController.cancel({ sessionId: task.workerSessionId });
      } catch {}
    }
    void this.pumpEffects();
    return task;
  }

  setPaused(paused) {
    const next = this.store.setPaused(paused);
    if (!next) void this.pumpEffects();
    return { paused: next };
  }

  updateSettings(patch) {
    const settings = this.store.updateSettings(patch);
    if (!settings.paused) void this.pumpEffects();
    return settings;
  }

  clearFinishedTasks() {
    return this.store.clearFinishedTasks();
  }

  async listSchedules() {
    const svc = this.scheduleService;
    if (!svc || typeof svc.catalog !== 'function') return [];
    try {
      const entries = await svc.catalog();
      const masterId = this.store.getMasterSessionId();
      return (Array.isArray(entries) ? entries : []).map((entry) => ({
        id: entry.id,
        title: entry.title || entry.prompt?.slice(0, 60) || entry.id,
        prompt: entry.prompt || '',
        active: Boolean(entry.active ?? entry.status === 'active'),
        status: entry.status || (entry.active ? 'active' : 'inactive'),
        nextRunAt: entry.nextRunAt || entry.nextOccurrenceAt || null,
        targetSessionId: entry.target?.sessionId || null,
        targetsMaster: Boolean(masterId && entry.target?.sessionId === masterId),
      }));
    } catch {
      return [];
    }
  }

  async getOverview({ status = 'all', limit = 50 } = {}) {
    const [schedules] = await Promise.all([this.listSchedules()]);
    const settings = this.store.getSettings();
    return {
      masterSessionId: this.store.getMasterSessionId(),
      masterPreset: this.masterPreset,
      workerPreset: this.workerPreset,
      paused: settings.paused,
      maxConcurrent: settings.maxConcurrent,
      settings,
      stats: this.store.getStats(),
      tasks: this.store.listTasks({ status, limit }),
      schedules,
      scheduleAvailable: Boolean(this.scheduleService),
    };
  }

  async pumpEffects() {
    if (this.stopped) return;
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    this.pumping = true;
    try {
      this.checkTimeouts();
      const effects = this.store.dueEffects();
      for (const effect of effects) {
        if (this.stopped) break;
        try {
          const handled = await this.executeEffect(effect);
          if (handled) this.store.completeEffect(effect.id);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          this.logger.warn?.(`Effect ${effect.id} (${effect.kind}) failed: ${msg}`);
          this.store.failEffect(effect.id, msg);
        }
      }
    } finally {
      this.pumping = false;
      if (this.pumpAgain && !this.stopped) {
        this.pumpAgain = false;
        void this.pumpEffects();
      }
    }
  }

  async executeEffect(effect) {
    const sc = this.sessionController;
    if (!sc) return false;

    if (effect.kind === 'launch_worker') {
      if (this.store.isPaused()) return false;
      const task = this.store.getTask(effect.payload.taskId);
      if (!task || task.status !== 'queued') return true;

      // Dependency gate: wait until all upstream tasks are done; fail cleanly if any upstream failed/cancelled.
      const upstreamTasks = [];
      for (const depId of task.dependsOn || []) {
        const dep = this.store.getTask(depId);
        if (!dep) {
          this.store.recordReport(task.id, { kind: 'failed', summary: `依赖任务 ${depId} 已不存在，无法继续执行。` });
          return true;
        }
        if (dep.status === 'failed' || dep.status === 'cancelled') {
          this.store.recordReport(task.id, {
            kind: 'failed',
            summary: `上游依赖任务「${dep.title}」（${dep.id}）状态为 ${dep.status}，已自动中止当前任务。`,
          });
          return true;
        }
        if (dep.status !== 'done') {
          return false; // Still waiting for upstream completion
        }
        upstreamTasks.push(dep);
      }

      if (this.store.countRunning() >= this.store.getMaxConcurrent()) return false;

      let sessionId = task.workerSessionId;
      let worktreePath = task.worktreePath;
      let worktreeBranch = task.worktreeBranch;

      if (sessionId) {
        const resolved = await sc.resolveAgent(sessionId);
        if (resolved?.error?.code === 'session/not-found') {
          sessionId = null;
        } else if (resolved?.error) {
          throw new Error(resolved.error.message || '无法恢复 Worker Session');
        }
      }

      if (!sessionId) {
        let targetCwd = task.worktreePath || task.cwd || this.store.getDefaultCwd() || this.defaultCwd;
        if (task.isolateWorktree && !worktreePath && targetCwd) {
          try {
            const wt = await createGitWorktree(targetCwd, task.id, this.worktreeBaseDir);
            worktreePath = wt.worktreePath;
            worktreeBranch = wt.worktreeBranch;
            targetCwd = worktreePath;
          } catch (err) {
            this.store.recordReport(task.id, {
              kind: 'failed',
              summary: `创建隔离 git worktree 失败：${err instanceof Error ? err.message : String(err)}`,
            });
            return true;
          }
        }
        const created = await sc.create({
          ...(targetCwd ? { cwd: targetCwd } : {}),
          ...(this.workerPreset ? { agentPreset: this.workerPreset } : {}),
        });
        sessionId = created.sessionId;
      }

      this.store.markTaskLaunching(task.id, sessionId, { worktreePath, worktreeBranch });

      const resolved = await sc.resolveAgent(sessionId);
      if (resolved?.agent) this.decorateAgent(resolved.agent);

      const settings = this.store.getSettings();
      const provider = task.provider || settings.defaultProvider;
      const model = task.model || settings.defaultModel;
      if (provider && model && typeof sc.selectModel === 'function') {
        try {
          await sc.selectModel({ sessionId, provider, model });
        } catch {}
      }

      try {
        await sc.rename({ sessionId, title: `[Task] ${task.title}` });
      } catch {}

      const text = formatWorkerInitialMessage(this.store.getTask(task.id), {
        retry: Boolean(effect.payload.retry),
        note: effect.payload.note || '',
        upstreamTasks,
      });
      await sc.prompt(
        {
          requestId: `sa-launch-${effect.id}-${randomUUID().slice(0, 6)}`,
          sessionId,
          mode: 'steer',
          content: [{ type: 'text', text }],
        },
        this.abort.signal,
      );
      return true;
    }

    if (effect.kind === 'deliver_worker') {
      if (this.store.isPaused()) return false;
      const task = this.store.getTask(effect.payload.taskId);
      if (!task || task.status === 'cancelled' || !task.workerSessionId) return true;

      const resolved = await sc.resolveAgent(task.workerSessionId);
      if (resolved?.error) throw new Error(resolved.error.message || 'Worker Session 不可达');
      if (resolved?.agent) this.decorateAgent(resolved.agent);

      await sc.prompt(
        {
          requestId: `sa-msg-${effect.id}`,
          sessionId: task.workerSessionId,
          mode: 'steer',
          content: [{ type: 'text', text: formatWorkerFollowupMessage(effect.payload.text) }],
        },
        this.abort.signal,
      );
      return true;
    }

    if (effect.kind === 'relay_main') {
      const masterId = this.store.getMasterSessionId();
      if (!masterId) return true;

      const resolved = await sc.resolveAgent(masterId);
      if (resolved?.error?.code === 'session/not-found') return true;
      if (resolved?.error) throw new Error(resolved.error.message || '主 Session 不可达');
      if (resolved?.agent) this.decorateAgent(resolved.agent);

      await sc.prompt(
        {
          requestId: `sa-relay-${effect.id}`,
          sessionId: masterId,
          mode: 'steer',
          content: [{ type: 'text', text: formatMasterRelayMessage(effect.payload) }],
        },
        this.abort.signal,
      );
      return true;
    }

    return true;
  }
}
