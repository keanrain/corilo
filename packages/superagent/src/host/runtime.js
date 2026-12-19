import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { detectAgentTeams, detectVoiceInput, detectWorktrees } from './capabilities.js';
import { createGitWorktree, getWorktreeDiff, mergeWorktree, removeWorktree } from './git-ops.js';
import { appendMemorySection, memoryPromptExcerpt, readMemoryFile, resolveMemoryPath, writeMemoryFile } from './memory.js';
import {
  buildPlaybookScheduleRequest,
  buildScheduleTiming,
  formatTiming,
  matchPlaybookId,
  PLAYBOOKS,
} from './playbooks.js';
import {
  buildMasterPrompt,
  buildReviewerBrief,
  buildWorkerPrompt,
  formatMasterRelayMessage,
  formatWorkerFollowupMessage,
  formatWorkerInitialMessage,
} from './prompts.js';
import { fail } from './store.js';
import { createLearningTools, createMasterTools, createWorkerTools } from './tools.js';

export { createGitWorktree } from './git-ops.js';
export { formatTiming } from './playbooks.js';

const TRANSIENT_ERROR_RE = /\b(408|429|500|502|503|504)\b|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|rate.?limit|overloaded|temporarily unavailable|fetch failed|socket hang up|timed?\s*out/i;

export function isTransientError(message) {
  return typeof message === 'string' && TRANSIENT_ERROR_RE.test(message);
}

function extractSessionError(event) {
  if (event.error) return event.error;
  const reason = event.data?.reason;
  if (reason && typeof reason === 'object' && reason.kind === 'error') {
    return reason.error ?? reason.message ?? 'Worker 执行异常中止';
  }
  return null;
}

function extractTokenUsage(event) {
  const usage = event.data?.usage ?? event.usage;
  if (!usage || typeof usage !== 'object') return null;
  const inputTokens = Math.max(0, Math.trunc(Number(usage.inputTokens ?? usage.input_tokens) || 0));
  const outputTokens = Math.max(0, Math.trunc(Number(usage.outputTokens ?? usage.output_tokens) || 0));
  const rawTotal = Math.max(0, Math.trunc(Number(usage.totalTokens ?? usage.total_tokens) || 0));
  const totalTokens = rawTotal > 0 ? rawTotal : inputTokens + outputTokens;
  if (inputTokens === 0 && outputTokens === 0 && totalTokens === 0) return null;
  return { inputTokens, outputTokens, totalTokens };
}

export class SuperagentRuntime {
  constructor(ctx, store, options = {}) {
    this.ctx = ctx;
    this.store = store;
    this.defaultCwd = options.defaultCwd || store.defaultCwd || process.cwd();
    this.dataRoot = options.dataRoot
      || (store.dbPath && store.dbPath !== ':memory:' ? dirname(store.dbPath) : ':memory:');
    this.worktreeBaseDir = options.worktreeBaseDir
      || (store.dbPath && store.dbPath !== ':memory:' ? join(dirname(store.dbPath), 'worktrees') : join(tmpdir(), 'corilo-superagent-worktrees'));
    this.workerPreset = options.workerPreset || 'superagent-worker';
    this.researcherPreset = options.researcherPreset || 'superagent-researcher';
    this.reviewerPreset = options.reviewerPreset || 'superagent-reviewer';
    this.masterPreset = options.masterPreset || 'superagent-coordinator';
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.transientRetryDelayBaseMs = options.transientRetryDelayBaseMs ?? 3000;
    this.learningChecks = new Map();
    this.bindings = new Map(); // Agent -> (() => void)[]
    this.pendingWorkerTasks = new Map(); // childSessionId -> { taskId, parentSessionId }
    this.reportedInTurn = new Set(); // taskId -> reported during current turn
    this.inMemoryContent = '';
    this.pumping = false;
    this.pumpAgain = false;
    this.stopped = false;
    this.timer = null;
    this.scheduleRevision = 0;
    this.offScheduleChanged = null;
    this.abort = new AbortController();
    this.logger = typeof ctx.logger === 'function' ? ctx.logger('corilo-superagent') : console;
  }

  start() {
    const recovered = this.store.recoverInterrupted();
    if (recovered > 0) {
      this.logger.info?.(`Recovered ${recovered} interrupted superagent task(s) after restart`);
    }

    for (const agent of this.ctx.get('agents')?.list() ?? []) this.decorateAgent(agent);

    if (typeof this.ctx?.on === 'function' && !this.offScheduleChanged) {
      const dispose = this.ctx.on('schedule/changed', () => {
        this.scheduleRevision += 1;
        this.logger.debug?.(`Schedule catalog changed (rev ${this.scheduleRevision})`);
      });
      this.offScheduleChanged = typeof dispose === 'function' ? dispose : null;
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
    if (this.offScheduleChanged) {
      try { this.offScheduleChanged(); } catch {}
      this.offScheduleChanged = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const agent of [...this.bindings.keys()]) {
      this.releaseAgent(agent);
    }
  }

  get sessionController() {
    return (typeof this.ctx.get === 'function' ? this.ctx.get('sessionController') : this.ctx.sessionController) ?? null;
  }

  get subagentService() {
    return (typeof this.ctx.get === 'function' ? this.ctx.get('subagents') : this.ctx.subagents) ?? null;
  }

  supportsNativeSubagents() {
    const svc = this.subagentService;
    return Boolean(svc && typeof svc.startActivation === 'function' && svc.getProvider?.('spawn'));
  }

  resolveWorkerParentId(workerSessionId) {
    if (!workerSessionId) return null;
    const pending = this.pendingWorkerTasks.get(workerSessionId);
    if (pending?.parentSessionId) return pending.parentSessionId;
    const liveParent = this.ctx.get?.('sessions')?.get?.(workerSessionId)?.header?.parentSession;
    if (liveParent) return liveParent;
    return this.store.getWorkerParent(workerSessionId);
  }

  enrichTask(task) {
    if (!task || typeof task !== 'object') return task;
    const workerParentSessionId = task.workerSessionId ? this.resolveWorkerParentId(task.workerSessionId) : null;
    const enriched = { ...task, workerParentSessionId };
    if (Array.isArray(task.childReviews)) {
      enriched.childReviews = task.childReviews.map((item) => this.enrichTask(item));
    }
    return enriched;
  }

  getTask(id) {
    return this.enrichTask(this.store.getTask(id));
  }

  getTaskWithReports(id) {
    return this.enrichTask(this.store.getTaskWithReports(id));
  }

  cancelWorkerSession(workerSessionId) {
    if (!workerSessionId) return;
    const parentId = this.resolveWorkerParentId(workerSessionId);
    if (parentId && typeof this.subagentService?.interrupt === 'function') {
      try {
        this.subagentService.interrupt(workerSessionId, { kind: 'user' });
        return;
      } catch {}
    }
    if (this.sessionController) {
      try {
        this.sessionController.cancel({ sessionId: workerSessionId });
      } catch {}
    }
  }

  get scheduleService() {
    return (typeof this.ctx.get === 'function' ? this.ctx.get('schedule') : this.ctx.schedule) ?? null;
  }

  get workspaceRegistry() {
    return (typeof this.ctx.get === 'function' ? this.ctx.get('workspaceRegistry') : this.ctx.workspaceRegistry) ?? null;
  }

  get agentTeamsService() {
    return (typeof this.ctx.get === 'function' ? this.ctx.get('agentTeams') : this.ctx.agentTeams) ?? null;
  }

  getLiveMasterAgent() {
    const masterId = this.store.getMasterSessionId();
    if (!masterId) return null;
    const agents = (typeof this.ctx.get === 'function' ? this.ctx.get('agents') : this.ctx.agents) ?? null;
    return agents?.get?.(masterId) ?? null;
  }

  resolveMemoryTarget() {
    return resolveMemoryPath(this.dataRoot, this.store.getMemoryPath());
  }

  readMemory() {
    const target = this.resolveMemoryTarget();
    return readMemoryFile(target, this.inMemoryContent);
  }

  readMemoryMeta() {
    try {
      const mem = this.readMemory();
      return { path: mem.path, exists: mem.exists, bytes: mem.bytes, updatedAt: mem.updatedAt };
    } catch (err) {
      return {
        path: this.store.getMemoryPath() || (this.dataRoot === ':memory:' ? ':memory:' : join(this.dataRoot, 'memory.md')),
        exists: false,
        bytes: 0,
        updatedAt: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  writeMemory(content) {
    const target = this.resolveMemoryTarget();
    const res = writeMemoryFile(target, content);
    if (target === ':memory:') this.inMemoryContent = res.content;
    return res;
  }

  appendMemory({ section = 'Notes', entry } = {}) {
    const current = this.readMemory();
    const next = appendMemorySection(current.content, { section, entry });
    return this.writeMemory(next);
  }

  resolveAgentPreset(agent) {
    if (!agent) return '';
    const presetsSvc = this.ctx.get?.('agentPresets');
    return (typeof presetsSvc?.composedPreset === 'function' && agent.ctx ? presetsSvc.composedPreset(agent.ctx) : '')
      || (typeof presetsSvc?.presetForSession === 'function' && agent.session ? presetsSvc.presetForSession(agent.session) : '')
      || agent.session?.header?.agentPreset
      || agent.session?.meta?.agentPreset
      || agent.meta?.agentPreset
      || '';
  }

  get learningTopics() {
    return this.ctx.get?.('learningTopics') ?? null;
  }

  isLearningCoordinator(agent) {
    return Boolean(!this.stopped && agent?.id && agent.session?.id === agent.id &&
      this.store.getMasterSessionId() === agent.id && !this.store.getTaskBySessionId(agent.id) &&
      !this.learningChecks.get(agent)?.shared);
  }

  async authorizeLearning(agent, signal, requireUser = false) {
    const topics = this.learningTopics;
    if (!topics || !this.isLearningCoordinator(agent) ||
        !await topics.allowsCoordinator(agent.session, signal, requireUser) ||
        topics !== this.learningTopics || !this.isLearningCoordinator(agent)) {
      throw fail('学习入口仅供已绑定的个人助理主会话使用', 403);
    }
    return topics;
  }

  resolveSuperagentWorkerRef(ref, masterAgent = null) {
    if (typeof ref !== 'string') return null;
    const candidate = ref.trim();
    if (!candidate) return null;
    const bySession = this.store.getTaskBySessionId(candidate);
    if (bySession) return bySession;
    const pending = this.pendingWorkerTasks.get(candidate);
    if (pending) {
      const pendingTask = this.store.getTask(pending.taskId);
      if (pendingTask) return pendingTask;
    }
    if (candidate.startsWith('sa-')) {
      const byTaskId = this.store.getTask(candidate);
      if (byTaskId) return byTaskId;
    }
    const subagents = this.subagentService;
    const liveAgents = this.ctx.get?.('agents')?.list?.() ?? [];
    if (subagents && typeof subagents.namesOf === 'function' && liveAgents.length > 0) {
      for (const live of liveAgents) {
        if (!live?.id) continue;
        try {
          const names = subagents.namesOf(live);
          if (names?.self === candidate) {
            const matched = this.store.getTaskBySessionId(live.id);
            if (matched) return matched;
          }
        } catch {}
      }
    }
    // Inspect masterAgent.session's durable subagentCatalog projection so cold/evicted workers (e.g. "agent-1") cannot be cold-resumed or targeted.
    const masterSession = masterAgent?.session;
    if (masterSession) {
      try {
        const catalog = this.ctx.get?.('sessionProjections')
          ?.getProjections?.(masterSession, ['subagentCatalog'])
          ?.values?.subagentCatalog;
        if (Array.isArray(catalog)) {
          for (const entry of catalog) {
            if (!entry || typeof entry !== 'object') continue;
            const entryId = typeof entry.id === 'string'
              ? entry.id
              : (typeof entry.childId === 'string' ? entry.childId : '');
            if (!entryId) continue;
            if (entry.name === candidate || entryId === candidate) {
              const matched = this.store.getTaskBySessionId(entryId);
              if (matched) return matched;
              const pendingMatched = this.pendingWorkerTasks.get(entryId);
              if (pendingMatched) {
                const pendingTask = this.store.getTask(pendingMatched.taskId);
                if (pendingTask) return pendingTask;
              }
            }
          }
        }
      } catch {}
    }
    return null;
  }

  guardMasterSubagentControl(agent, exec) {
    const toolName = exec?.name;
    if (toolName !== 'send_message' && toolName !== 'interrupt_agent' && toolName !== 'wait_agent') {
      return undefined;
    }
    const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
    const candidates = [
      args.agent,
      args.target,
      args.targetId,
      args.sessionId,
      args.session_id,
      args.agentId,
      args.agent_id,
    ].filter((val) => typeof val === 'string' && val.trim());

    for (const ref of candidates) {
      const task = this.resolveSuperagentWorkerRef(ref, agent);
      if (!task) continue;
      if (toolName === 'send_message') {
        return `Blocked: "${ref}" is a SuperAgent-managed worker (task ${task.id}). Do not use send_message on superagent_dispatch workers; use superagent_message(task_id="${task.id}", message=...) instead.`;
      }
      if (toolName === 'interrupt_agent') {
        return `Blocked: "${ref}" is a SuperAgent-managed worker (task ${task.id}). Do not use interrupt_agent on superagent_dispatch workers; use superagent_cancel(task_id="${task.id}") instead.`;
      }
      return `Blocked: "${ref}" is a SuperAgent-managed worker (task ${task.id}). Do not call wait_agent for superagent_dispatch workers; end your turn and wait for automatic [Superagent Report] messages instead.`;
    }

    const hasActiveSuperagentWork = this.store.countRunning() > 0
      || this.pendingWorkerTasks.size > 0
      || (this.store.getStats()?.queued ?? 0) > 0;
    if (toolName === 'wait_agent' && hasActiveSuperagentWork) {
      let teamEnabled = false;
      try {
        teamEnabled = Boolean(this.agentTeamsService?.isEnabled?.(agent));
      } catch {}
      const liveAgents = this.ctx.get?.('agents')?.list?.() ?? [];
      const hasNonSuperagentChild = liveAgents.some((live) => {
        if (!live?.id || live.id === agent?.id) return false;
        const parentId = live.session?.header?.parentSession;
        if (parentId !== agent?.id) return false;
        return !this.store.getTaskBySessionId(live.id) && !this.pendingWorkerTasks.has(live.id);
      });
      if (!teamEnabled && !hasNonSuperagentChild) {
        return 'Blocked: do not call wait_agent for SuperAgent-managed workers. End your turn and wait for automatic [Superagent Report] messages; wait_agent is only for subagent_fork or Agent Team teammates.';
      }
    }

    return undefined;
  }

  decorateAgent(agent) {
    if (!agent || !agent.id || this.bindings.has(agent)) return false;
    let masterId = this.store.getMasterSessionId();
    const agentPreset = this.resolveAgentPreset(agent);
    const isCoordinatorPreset = Boolean(this.masterPreset && agentPreset === this.masterPreset);

    // Only auto-bind on first coordinator creation to avoid silently hijacking an existing bound Master Session.
    if (isCoordinatorPreset && !masterId) {
      masterId = this.store.setMasterSessionId(agent.id);
    }

    const isMaster = Boolean((masterId && agent.id === masterId) || isCoordinatorPreset);
    const pending = isMaster ? null : this.pendingWorkerTasks.get(agent.id);
    const task = isMaster ? null : (this.store.getTaskBySessionId(agent.id) ?? (pending ? this.store.getTask(pending.taskId) : null));
    if (!isMaster && !task) return false;
    if (task && agent.session?.header?.parentSession && !this.store.getWorkerParent(agent.id)) {
      this.store.setWorkerParent(agent.id, agent.session.header.parentSession);
    }

    const scope = agent.ctx;
    if (!scope?.tools || !scope?.systemPrompt) return false;

    const disposers = [];
    if (isMaster) {
      if (this.learningTopics) {
        const registry = new AgentToolRegistry();
        const tools = createLearningTools(this);
        for (const tool of tools) disposers.push(registry.register(tool));
        disposers.push(scope.tools.include(registry));
        const names = tools.map(tool => tool.name);
        // DSH captures the step's tools immediately after claiming its inbox,
        // before pre-step hooks or user/message. Track peer input until the
        // next turn, including mixed turns and claims not yet in the log.
        const check = { shared: undefined, refresh: null };
        let generation = 0;
        check.refresh = async (event) => {
          if (event?.type === 'turn/start') check.shared = false;
          if (event?.data?.source?.principal) check.shared = true;
          const current = ++generation;
          registry.set(agent, []);
          try {
            const topics = this.learningTopics;
            if (!topics || !this.isLearningCoordinator(agent)) return;
            if (check.shared !== undefined && topics.allowsCoordinatorSession) {
              if (topics.allowsCoordinatorSession(agent.session) === true) registry.set(agent, names);
              return;
            }
            // On late attachment or with older tutors, observe the whole turn.
            await this.authorizeLearning(agent, this.abort.signal);
            if (current === generation) registry.set(agent, names);
          } catch {
            // A missing observation or a rejected permission leaves the tools hidden.
          }
        };
        this.learningChecks.set(agent, check);
        disposers.push(scope.on('agent/inbox/claimed', ({ agent: source, message }) => {
          if (source === agent && message.source?.principal) void check.refresh({ data: message });
        }));
        disposers.unshift(() => { generation++; this.learningChecks.delete(agent); });
        void check.refresh();
      }
      if (typeof scope.tools.guard === 'function') {
        disposers.push(scope.tools.guard((exec) => this.guardMasterSubagentControl(agent, exec)));
      }
      for (const def of createMasterTools(this)) {
        disposers.push(scope.tools.register(def));
      }
      disposers.push(scope.systemPrompt.section({
        name: 'corilo-superagent-master',
        order: 900,
        interpolate: false,
        text: () => {
          const settings = this.store.getSettings();
          let memoryExcerpt = '';
          try {
            memoryExcerpt = memoryPromptExcerpt(this.readMemory().content);
          } catch {}
          return buildMasterPrompt({
            masterSessionId: this.store.getMasterSessionId() || agent.id,
            maxConcurrent: settings.maxConcurrent,
            defaultCwd: settings.defaultCwd || this.defaultCwd,
            workspaces: settings.workspaces,
            customPrompt: settings.customPrompt,
            memoryExcerpt,
            autoReview: settings.autoReview,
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

  tripBudgetBreaker(task, reason) {
    const latest = this.store.getTask(task.id);
    if (!latest || latest.status !== 'running') return false;
    try {
      this.store.recordReport(latest.id, {
        kind: 'blocked',
        summary: reason,
        humanAction: '任务已触发成本/轮次预算熔断器自动暂停。请在面板或下方选择处理方式：',
        options: ['在配置中调高预算并重试', '取消任务'],
      });
      if (latest.workerSessionId) {
        this.cancelWorkerSession(latest.workerSessionId);
      }
      void this.pumpEffects();
      return true;
    } catch {
      return false;
    }
  }

  checkBudgetAndTrip(task, today) {
    const maxTaskTokens = this.store.getMaxTaskTokens();
    const maxDailyTokens = this.store.getMaxDailyTokens();
    const maxTaskTurns = this.store.getMaxTaskTurns();

    if (maxTaskTokens > 0 && task.totalTokens >= maxTaskTokens) {
      return this.tripBudgetBreaker(
        task,
        `单任务 Token 用量已达 ${task.totalTokens}（上限 ${maxTaskTokens}），已自动熔断。`,
      );
    }
    if (maxDailyTokens > 0 && today && today.totalTokens >= maxDailyTokens) {
      return this.tripBudgetBreaker(
        task,
        `今日累计 Token 用量已达 ${today.totalTokens}（上限 ${maxDailyTokens}），已自动熔断。`,
      );
    }
    if (maxTaskTurns > 0 && task.turns >= maxTaskTurns) {
      return this.tripBudgetBreaker(
        task,
        `单任务执行轮次已达 ${task.turns} 轮（上限 ${maxTaskTurns} 轮），已自动熔断。`,
      );
    }
    return false;
  }

  handleSessionEvent(session, event) {
    if (this.stopped || !session?.id || !event?.type) return;
    if (['user/message', 'turn/start', 'agent-preset/selected'].includes(event.type)) {
      const agent = this.ctx.get('agents')?.get(session.id);
      if (agent) void this.learningChecks.get(agent)?.refresh(event);
    }
    if (event.type === 'agent-preset/selected' && event.data?.agentPreset === this.masterPreset) {
      const liveAgent = this.ctx.get?.('agents')?.get?.(session.id);
      if (liveAgent) this.decorateAgent(liveAgent);
      return;
    }
    const task = this.store.getTaskBySessionId(session.id);
    if (!task || task.status !== 'running') return;

    if (event.type === 'turn/start') {
      this.reportedInTurn.delete(task.id);
      return;
    }

    if (event.type === 'assistant/message') {
      const usage = extractTokenUsage(event);
      if (usage) {
        const res = this.store.recordUsage(task.id, { ...usage, steps: 1 });
        if (res) this.checkBudgetAndTrip(res.task, res.today);
      } else {
        this.store.recordUsage(task.id, { steps: 1 });
      }
      return;
    }

    if (event.type === 'turn/end') {
      const rawError = extractSessionError(event);
      if (rawError) {
        const msg = typeof rawError === 'string'
          ? rawError
          : (rawError.message || rawError.code || 'Worker 执行异常中止');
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

      const usageRes = this.store.recordUsage(task.id, { turns: 1 });
      if (usageRes && this.checkBudgetAndTrip(usageRes.task, usageRes.today)) {
        this.reportedInTurn.delete(task.id);
        return;
      }

      // Clean turn end without calling superagent_report: nudge once, then escalate to waiting_human.
      if (this.reportedInTurn.has(task.id)) {
        this.reportedInTurn.delete(task.id);
        return;
      }
      const latest = this.store.getTask(task.id) ?? task;
      if (latest.idleNudges < 1) {
        this.store.incrementIdleNudges(latest.id);
        try {
          this.store.queueMessageToWorker(
            latest.id,
            '你刚才结束了本轮回复，但还没有调用 `superagent_report`。纯文本回复不会被视为任务汇报，请立即调用 `superagent_report` 提交结果（`ready`）、阶段进展（`progress`）或需要确认的问题（`blocked`）。',
          );
          void this.pumpEffects();
        } catch {}
      } else {
        try {
          this.store.recordReport(latest.id, {
            kind: 'blocked',
            summary: 'Worker 停止了回复但没有提交任务结果，已暂停并释放并发名额。',
            humanAction: '你可以让 Worker 整理目前进展并提交结果、继续执行原任务，或直接取消。',
            options: ['整理当前结果并提交', '继续执行原任务', '取消任务'],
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
          options: ['继续并要求汇报进展', '取消任务'],
        });
        if (task.workerSessionId) {
          this.cancelWorkerSession(task.workerSessionId);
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
    this.setMasterSession(masterId);

    const resolved = await sc.resolveAgent(masterId);
    if (resolved?.agent) this.decorateAgent(resolved.agent);
    try {
      await sc.rename({ sessionId: masterId, title: 'Superagent' });
    } catch {}

    return { sessionId: masterId, created: true };
  }

  setMasterSession(sessionId) {
    this.store.setMasterSessionId(sessionId);
    for (const check of this.learningChecks.values()) void check.refresh();
  }

  async bindMasterSession(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') throw fail('Session ID 无效');
    if (this.store.getTaskBySessionId(sessionId) || this.store.getWorkerParent(sessionId)) {
      throw fail('不能将子代理 Worker 会话绑定为主 Session', 400);
    }
    const resolved = await this.sessionController?.resolveAgent(sessionId);
    if (resolved?.error) throw fail(resolved.error.message || '目标 Session 不存在', 404);
    const header = resolved?.agent?.session?.header;
    if (header?.origin === 'subagent' || header?.parentSession || (header?.delegationDepth ?? 0) > 0) {
      throw fail('不能将子代理会话绑定为主 Session', 400);
    }
    this.setMasterSession(sessionId);
    if (resolved?.agent) this.decorateAgent(resolved.agent);
    return { sessionId };
  }

  async resolveMasterAgent({ cwd } = {}) {
    const sc = this.sessionController;
    if (!sc) throw new Error('DSH sessionController 不可用');
    const ensured = await this.ensureMasterSession({ cwd });
    const resolved = await sc.resolveAgent(ensured.sessionId);
    if (resolved?.error || !resolved?.agent) {
      throw new Error(resolved?.error?.message || '无法恢复主 Session');
    }
    this.decorateAgent(resolved.agent);
    return { masterId: ensured.sessionId, masterAgent: resolved.agent };
  }

  async ensureMasterAgent({ cwd } = {}) {
    const live = this.getLiveMasterAgent();
    if (live) {
      this.decorateAgent(live);
      return live;
    }
    const { masterAgent } = await this.resolveMasterAgent({ cwd });
    return masterAgent;
  }

  async dispatchTask(args) {
    const task = this.store.createTask(args);
    if (!task.deduplicated) void this.pumpEffects();
    return this.enrichTask(task);
  }

  async handleWorkerReport(taskId, report) {
    this.reportedInTurn.add(taskId);
    const result = this.store.recordReport(taskId, report);
    let reviewTaskId = null;

    // Maker-Checker: when a worker task with reviewEnabled finishes cleanly for the first time, dispatch a read-only Reviewer.
    if (result.task.role === 'worker' && report.kind === 'ready' && result.task.reviewEnabled && !result.task.reviewStatus) {
      this.store.setReviewStatus(result.task.id, 'pending');
      const reviewTask = this.store.createTask({
        title: `审查: ${result.task.title}`.slice(0, 160),
        brief: buildReviewerBrief(result.task, report),
        cwd: result.task.worktreePath || result.task.cwd || this.store.getDefaultCwd() || this.defaultCwd,
        role: 'reviewer',
        parentTaskId: result.task.id,
        isolateWorktree: false,
        reviewEnabled: false,
      });
      reviewTaskId = reviewTask.id;
      result.task = this.store.getTask(result.task.id);
    } else if (result.task.role === 'reviewer' && result.task.parentTaskId) {
      if (report.kind === 'ready') {
        this.store.setReviewStatus(result.task.parentTaskId, 'approved');
      } else if (report.kind === 'blocked' || report.kind === 'failed') {
        this.store.setReviewStatus(result.task.parentTaskId, 'changes_requested');
      }
    }

    void this.pumpEffects();
    const enrichedResult = { ...result, task: this.enrichTask(result.task) };
    return reviewTaskId ? { ...enrichedResult, reviewTaskId } : enrichedResult;
  }

  async messageWorker(taskId, message) {
    const task = this.store.queueMessageToWorker(taskId, message);
    void this.pumpEffects();
    return this.enrichTask(task);
  }

  async decideTask(taskId, choiceOrPayload, note = '') {
    let rawChoice = choiceOrPayload;
    let rawNote = note;
    if (choiceOrPayload && typeof choiceOrPayload === 'object' && !Array.isArray(choiceOrPayload)) {
      rawChoice = choiceOrPayload.choice;
      rawNote = choiceOrPayload.note ?? '';
    }
    const cleanChoice = typeof rawChoice === 'string' ? rawChoice.trim() : '';
    if (!cleanChoice) throw fail('决策选项不能为空');
    const cleanNote = typeof rawNote === 'string' ? rawNote.trim() : '';
    const task = this.store.getTask(taskId);
    if (!task) throw fail('任务不存在', 404);

    if (cleanChoice === '取消任务') {
      return this.cancelTask(taskId, cleanNote ? `用户选择取消：${cleanNote}` : '用户选择取消任务');
    }

    const lines = [`[用户拍板决策] 我选择：「${cleanChoice}」`];
    if (cleanNote) {
      lines.push(`补充说明：${cleanNote}`);
    }
    lines.push('请按此决定继续执行，完成后务必调用 superagent_report 汇报结果。');
    return this.messageWorker(taskId, lines.join('\n'));
  }

  async retryTask(taskId, note = '') {
    const task = this.store.retryTask(taskId, note);
    void this.pumpEffects();
    return this.enrichTask(task);
  }

  async cancelTask(taskId, reason = '') {
    const task = this.store.cancelTask(taskId, reason);
    if (task.workerSessionId) {
      this.cancelWorkerSession(task.workerSessionId);
    }
    void this.pumpEffects();
    return this.enrichTask(task);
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

  async clearFinishedTasks() {
    const worktreeTasks = this.store.listFinishedWorktreeTasks();
    const excludeIds = [];
    let skippedUnmerged = 0;
    let cleanedWorktrees = 0;

    for (const task of worktreeTasks) {
      if (task.status === 'done' && !task.worktreeMerged) {
        excludeIds.push(task.id);
        skippedUnmerged += 1;
        continue;
      }
      if (task.worktreeMerged || task.status === 'cancelled') {
        try {
          await removeWorktree(task, {
            deleteBranch: true,
            forceDeleteBranch: task.status === 'cancelled',
          });
          this.store.markWorktreeCleaned(task.id);
          cleanedWorktrees += 1;
        } catch (err) {
          this.logger.warn?.(`Failed to clean worktree for finished task ${task.id}: ${err instanceof Error ? err.message : String(err)}`);
          excludeIds.push(task.id);
        }
      }
    }

    const { count: deleted } = this.store.clearFinishedTasks(excludeIds);
    return { deleted, skippedUnmerged, cleanedWorktrees };
  }

  getStatusSummary() {
    const summary = this.store.getStatusSummary();
    return {
      ...summary,
      tasks: summary.tasks.map((item) => ({
        ...item,
        workerParentSessionId: item.workerSessionId ? this.resolveWorkerParentId(item.workerSessionId) : null,
      })),
    };
  }

  async getWorktreeDiff(taskId) {
    const task = this.store.getTask(taskId);
    if (!task) throw fail('任务不存在', 404);
    return getWorktreeDiff(task);
  }

  async mergeWorktree(taskId) {
    const task = this.store.getTask(taskId);
    if (!task) throw fail('任务不存在', 404);
    if (task.status === 'running') {
      throw fail('任务仍在运行中，请等待任务结束或先取消后再合并 Worktree', 409);
    }
    const res = await mergeWorktree(task);
    const updated = this.store.markWorktreeMerged(taskId);
    return { ...res, task: updated };
  }

  async cleanupWorktree(taskId, { deleteBranch = false, forceDeleteBranch = false } = {}) {
    const task = this.store.getTask(taskId);
    if (!task) throw fail('任务不存在', 404);
    if (task.status === 'running') {
      throw fail('任务仍在运行中，请等待任务结束或先取消后再清理 Worktree', 409);
    }
    const res = await removeWorktree(task, { deleteBranch, forceDeleteBranch });
    const updated = this.store.markWorktreeCleaned(taskId);
    return { ...res, task: updated };
  }

  getWorktreeBackendInfo() {
    return detectWorktrees(this.ctx);
  }

  getTeamStatus(explicitMasterAgent = null) {
    const svc = this.agentTeamsService;
    if (!svc || typeof svc.isEnabled !== 'function' || typeof svc.listTasks !== 'function') {
      return {
        available: false,
        enabled: false,
        tasks: [],
        writeScopeWarnings: [],
      };
    }
    const masterAgent = explicitMasterAgent ?? this.getLiveMasterAgent();
    if (!masterAgent) {
      return {
        available: true,
        enabled: false,
        tasks: [],
        writeScopeWarnings: [],
      };
    }
    try {
      const enabled = Boolean(svc.isEnabled(masterAgent));
      const rawTasks = enabled ? svc.listTasks(masterAgent) : [];
      const tasks = Array.isArray(rawTasks) ? rawTasks : [];
      const writeScopeWarnings = tasks.flatMap((task) =>
        (Array.isArray(task?.writeScopeWarnings) ? task.writeScopeWarnings : [])
          .filter((w) => typeof w === 'string' && w.trim())
          .map((warning) => ({
            taskId: task.id,
            subject: task.subject || task.id,
            warning,
          })),
      );
      return {
        available: true,
        enabled,
        tasks,
        writeScopeWarnings,
      };
    } catch {
      return {
        available: true,
        enabled: false,
        tasks: [],
        writeScopeWarnings: [],
      };
    }
  }

  async toggleTeam(enabled, signal) {
    if (typeof enabled !== 'boolean') {
      throw fail('enabled 必须是布尔值', 400);
    }
    const svc = this.agentTeamsService;
    if (!svc || typeof svc.setEnabled !== 'function') {
      throw fail('当前 DSH 环境未启用 agentTeams 服务', 501);
    }
    let masterAgent = this.getLiveMasterAgent();
    if (!enabled) {
      if (!masterAgent) {
        const masterId = this.store.getMasterSessionId();
        if (!masterId) {
          return {
            available: true,
            enabled: false,
            tasks: [],
            writeScopeWarnings: [],
          };
        }
        const resolved = await this.sessionController?.resolveAgent?.(masterId);
        if (!resolved || resolved.error || !resolved.agent) {
          return {
            available: true,
            enabled: false,
            tasks: [],
            writeScopeWarnings: [],
          };
        }
        masterAgent = resolved.agent;
      }
    } else if (!masterAgent) {
      masterAgent = await this.ensureMasterAgent();
    }
    try {
      await svc.setEnabled(masterAgent, enabled, signal);
    } catch (err) {
      if (err?.code === 'TEAM_LEAD_REQUIRED') {
        throw fail(err.message || '仅根主会话可切换 Agent Team 模式', 409);
      }
      throw err;
    }
    return this.getTeamStatus(masterAgent);
  }

  async getCapabilities() {
    const sc = this.sessionController;
    const wr = this.workspaceRegistry;
    let models = [];
    let defaultModel = null;
    let workspaces = [];

    if (sc && typeof sc.modelCatalog === 'function') {
      try {
        const catalog = await sc.modelCatalog();
        models = Array.isArray(catalog?.groups) ? catalog.groups : [];
        defaultModel = catalog?.default || null;
      } catch {}
    }

    if (wr && typeof wr.list === 'function') {
      try {
        const list = wr.list();
        workspaces = (Array.isArray(list) ? list : [])
          .filter((ws) => ws && ws.path)
          .map((ws) => ({
            id: ws.id,
            path: ws.path,
            title: ws.title || ws.path,
            status: ws.status?.kind || 'ok',
          }));
      } catch {}
    }

    const scheduleAvailable = Boolean(this.scheduleService);
    const liveMasterAgent = this.getLiveMasterAgent();

    return {
      models,
      defaultModel,
      workspaces,
      scheduleAvailable,
      nativeSubagents: this.supportsNativeSubagents(),
      schedule: scheduleAvailable,
      actionCards: Boolean(this.ctx.get?.('actionCards')),
      learningTopics: Boolean(this.learningTopics),
      worktrees: this.getWorktreeBackendInfo(),
      agentTeams: detectAgentTeams(this.ctx, liveMasterAgent),
      voiceInput: detectVoiceInput(this.ctx),
    };
  }

  async createPlaybookSchedule({ playbookId, timeZone, time, weekdays, cwd, topic, locale } = {}) {
    const svc = this.scheduleService;
    if (!svc || typeof svc.create !== 'function') {
      throw fail('当前 DSH 环境未启用 dsh-schedule 服务', 503);
    }

    let masterId = this.store.getMasterSessionId();
    if (!masterId && this.sessionController) {
      const ensured = await this.ensureMasterSession({ cwd });
      masterId = ensured.sessionId;
    }

    const playbook = PLAYBOOKS.find((p) => p.id === playbookId);
    const req = buildPlaybookScheduleRequest(playbookId, {
      timeZone,
      time,
      weekdays,
      cwd: cwd || this.store.getDefaultCwd() || this.defaultCwd,
      topic,
      locale,
      masterSessionId: masterId,
      masterPreset: this.masterPreset,
    });
    const isParameterized = Boolean(playbook?.needsTopic || playbook?.needsCwd);
    const extractParamSuffix = (title) => {
      if (typeof title !== 'string') return '';
      const trimmed = title.trim();
      for (const base of [playbook?.title, playbook?.titleEn].filter(Boolean)) {
        if (trimmed === base) return '';
        if (trimmed.startsWith(`${base} · `)) return trimmed.slice(base.length + 3);
      }
      return trimmed;
    };
    const reqSuffix = isParameterized ? extractParamSuffix(req.title) : '';

    // Deduplicate against an existing active schedule for the same playbook (and matching parameter suffix for parameterized playbooks) on the matching target session.
    if (typeof svc.catalog === 'function') {
      let entries;
      try {
        entries = await svc.catalog();
      } catch (err) {
        if (err?.name === 'SuperagentError') throw err;
        const msg = err instanceof Error ? err.message : String(err);
        throw fail(`读取定时任务目录失败：${msg}`, 500);
      }

      const existing = (Array.isArray(entries) ? entries : []).find((entry) => {
        const isActive = entry?.status ? entry.status === 'active' : Boolean(entry?.active);
        if (!isActive || matchPlaybookId(entry) !== playbookId) return false;
        if (masterId && entry?.target?.kind === 'session' && entry.target.sessionId && entry.target.sessionId !== masterId) {
          return false;
        }
        if (isParameterized) {
          const entryTitle = typeof entry?.title === 'string' ? entry.title.trim() : '';
          return entryTitle === req.title || extractParamSuffix(entryTitle) === reqSuffix;
        }
        return true;
      });

      if (existing) {
        if (typeof svc.edit === 'function') {
          const patch = {
            title: req.title,
            prompt: req.prompt,
            timing: req.timing,
            active: true,
          };
          let updated;
          try {
            updated = await svc.edit({
              id: existing.id,
              action: 'update',
              patch,
              ...(existing.updatedAt !== undefined ? { expectedUpdatedAt: existing.updatedAt } : {}),
            }, masterId || undefined);
            if (updated?.code === 'schedule_conflict') {
              updated = await svc.edit({
                id: existing.id,
                action: 'update',
                patch,
              }, masterId || undefined);
            }
          } catch (err) {
            if (err?.name === 'SuperagentError') throw err;
            const msg = err instanceof Error ? err.message : String(err);
            throw fail(`更新已有定时剧本失败：${msg}`, 400);
          }
          if (updated?.code === 'schedule_not_found') throw fail('定时剧本已不存在，请重试', 404);
          if (updated?.code === 'schedule_conflict') throw fail('定时剧本已被其他会话修改，请刷新后重试', 409);
          if (updated?.code) throw fail(`更新已有定时剧本失败：${updated.code}`, 400);
          if (updated) {
            return { ...updated, deduplicated: true, updated: true };
          }
        }
        return { ...existing, deduplicated: true };
      }
    }

    try {
      const created = await svc.create(req, masterId || undefined);
      return created;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw fail(`创建定时剧本失败：${msg}`, 400);
    }
  }

  async createSchedule({
    title,
    prompt,
    timing,
    kind,
    time,
    timeZone,
    weekdays,
    expression,
    everySeconds,
    every_seconds,
    cwd,
  } = {}) {
    const svc = this.scheduleService;
    if (!svc || typeof svc.create !== 'function') {
      throw fail('当前 DSH 环境未启用 dsh-schedule 服务', 503);
    }

    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    if (!cleanTitle || cleanTitle.length > 120) {
      throw fail('定时任务标题不能为空且不能超过 120 字');
    }
    const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : '';
    if (!cleanPrompt) {
      throw fail('定时任务指令不能为空');
    }

    const rawTiming = (timing && typeof timing === 'object')
      ? timing
      : { kind, time, timeZone, weekdays, expression, everySeconds, every_seconds };
    const allowedKinds = new Set(['daily', 'weekly', 'cron', 'every']);
    const resolvedKind = typeof rawTiming.kind === 'string' ? rawTiming.kind.trim().toLowerCase() : '';
    if (!allowedKinds.has(resolvedKind)) {
      throw fail('自定义定时仅支持 daily、weekly、cron 或 every 类型');
    }
    const normalizedTiming = buildScheduleTiming(rawTiming);

    let masterId = this.store.getMasterSessionId();
    if (!masterId && this.sessionController) {
      const ensured = await this.ensureMasterSession({ cwd });
      masterId = ensured.sessionId;
    }

    const cleanCwd = (typeof cwd === 'string' && cwd.trim()) || this.store.getDefaultCwd() || this.defaultCwd;
    const target = masterId
      ? { kind: 'session', sessionId: masterId }
      : {
        kind: 'new_once',
        create: {
          ...(this.masterPreset ? { agentPreset: this.masterPreset } : {}),
          ...(cleanCwd ? { cwd: cleanCwd } : {}),
        },
      };

    try {
      return await svc.create(
        {
          title: cleanTitle,
          prompt: cleanPrompt,
          timing: normalizedTiming,
          target,
        },
        masterId || undefined,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw fail(`创建定时任务失败：${msg}`, 400);
    }
  }

  async updateSchedule({
    id,
    patch,
    title,
    prompt,
    timing,
    kind,
    time,
    timeZone,
    weekdays,
    expression,
    everySeconds,
    every_seconds,
    active,
    expectedUpdatedAt,
  } = {}) {
    const svc = this.scheduleService;
    if (!svc || typeof svc.edit !== 'function') {
      throw fail('当前 DSH 环境未启用 dsh-schedule 服务', 503);
    }
    if (!id || typeof id !== 'string') throw fail('定时任务 ID 无效');

    const basePatch = patch && typeof patch === 'object' && !Array.isArray(patch) ? { ...patch } : {};
    const finalPatch = {};

    const rawTitle = title !== undefined ? title : basePatch.title;
    if (rawTitle !== undefined) {
      const cleanTitle = typeof rawTitle === 'string' ? rawTitle.trim() : '';
      if (!cleanTitle || cleanTitle.length > 120) {
        throw fail('定时任务标题不能为空且不能超过 120 字');
      }
      finalPatch.title = cleanTitle;
    }

    const rawPrompt = prompt !== undefined ? prompt : basePatch.prompt;
    if (rawPrompt !== undefined) {
      const cleanPrompt = typeof rawPrompt === 'string' ? rawPrompt.trim() : '';
      if (!cleanPrompt) throw fail('定时任务指令不能为空');
      finalPatch.prompt = cleanPrompt;
    }

    const rawTiming = timing !== undefined
      ? timing
      : (basePatch.timing !== undefined
        ? basePatch.timing
        : (kind !== undefined ? { kind, time, timeZone, weekdays, expression, everySeconds, every_seconds } : undefined));
    if (rawTiming !== undefined) {
      finalPatch.timing = buildScheduleTiming(rawTiming);
    }

    const rawActive = active !== undefined ? active : basePatch.active;
    if (rawActive !== undefined) {
      if (typeof rawActive !== 'boolean') throw fail('active 必须是布尔值');
      finalPatch.active = rawActive;
    }

    if (Object.keys(finalPatch).length === 0) {
      throw fail('未提供需要更新的字段');
    }

    const req = {
      action: 'update',
      id,
      patch: finalPatch,
      ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
    };

    let result;
    try {
      result = await svc.edit(req, this.store.getMasterSessionId() || undefined);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw fail(`更新定时任务失败：${msg}`, 400);
    }
    if (result?.code === 'schedule_not_found') throw fail('定时任务不存在', 404);
    if (result?.code === 'schedule_conflict') throw fail('定时任务已被其他会话修改，请刷新后重试', 409);
    return result;
  }

  async getScheduleHistory({ id, limit = 20, before } = {}) {
    const svc = this.scheduleService;
    if (!svc || typeof svc.history !== 'function') {
      throw fail('当前 DSH 环境未启用 dsh-schedule 历史记录服务', 503);
    }
    if (!id || typeof id !== 'string') throw fail('定时任务 ID 无效');
    const parsedLimit = Math.min(100, Math.max(1, Math.trunc(Number(limit) || 20)));
    const req = {
      id,
      limit: parsedLimit,
      ...(typeof before === 'string' && before.trim() ? { before: before.trim() } : {}),
    };
    const result = await svc.history(req);
    if (result?.code === 'schedule_not_found') throw fail('定时任务不存在', 404);
    if (result?.code === 'delivery_cursor_not_found') throw fail('历史分页游标无效，请刷新重试', 400);
    return result;
  }

  async deleteInactiveSchedules() {
    const svc = this.scheduleService;
    if (!svc || typeof svc.deleteInactive !== 'function') {
      throw fail('当前 DSH 环境未启用 dsh-schedule 清理服务', 503);
    }
    const result = await svc.deleteInactive();
    return { deleted: Math.max(0, Number(result?.deleted) || 0) };
  }

  async toggleSchedule(id, active) {
    const svc = this.scheduleService;
    if (!svc || typeof svc.edit !== 'function') {
      throw fail('当前 DSH 环境未启用 dsh-schedule 服务', 503);
    }
    if (!id || typeof id !== 'string') throw fail('定时任务 ID 无效');
    if (typeof active !== 'boolean') throw fail('active 必须是布尔值');
    const result = await svc.edit({ id, action: 'update', patch: { active } });
    if (result?.code === 'schedule_not_found') throw fail('定时任务不存在', 404);
    if (result?.code === 'schedule_conflict') throw fail('定时任务状态已变化，请刷新后重试', 409);
    return result;
  }

  async runScheduleNow(id) {
    const svc = this.scheduleService;
    if (!svc || typeof svc.run !== 'function') {
      throw fail('当前 DSH 环境未启用 dsh-schedule 服务', 503);
    }
    if (!id || typeof id !== 'string') throw fail('定时任务 ID 无效');
    const result = await svc.run({ id });
    if (result?.code === 'schedule_not_found') throw fail('定时任务不存在', 404);
    if (result?.code === 'schedule_execution_pending') throw fail('该定时任务当前正在运行中', 409);
    return result;
  }

  async deleteSchedule(id) {
    const svc = this.scheduleService;
    if (!svc || typeof svc.edit !== 'function') {
      throw fail('当前 DSH 环境未启用 dsh-schedule 服务', 503);
    }
    if (!id || typeof id !== 'string') throw fail('定时任务 ID 无效');
    const result = await svc.edit({ id, action: 'delete' });
    if (result?.code === 'schedule_not_found') throw fail('定时任务不存在', 404);
    if (result?.code === 'schedule_conflict') throw fail('定时任务状态已变化，请刷新后重试', 409);
    return result;
  }

  async listSchedules() {
    const svc = this.scheduleService;
    if (!svc || typeof svc.catalog !== 'function') return [];
    try {
      const entries = await svc.catalog();
      const masterId = this.store.getMasterSessionId();
      return (Array.isArray(entries) ? entries : []).map((entry) => ({
        id: entry.id,
        kind: entry.kind || '',
        title: entry.title || entry.prompt?.slice(0, 60) || entry.id,
        prompt: entry.prompt || '',
        active: entry.status ? entry.status === 'active' : Boolean(entry.active),
        status: entry.status || (entry.active ? 'active' : 'paused'),
        nextRunAt: entry.scheduledAt || entry.nextRunAt || entry.nextOccurrenceAt || null,
        updatedAt: entry.updatedAt || null,
        time: entry.time || null,
        timeZone: entry.timeZone || null,
        weekdays: entry.weekdays || null,
        expression: entry.expression || null,
        everySeconds: entry.everySeconds || null,
        afterSeconds: entry.afterSeconds || null,
        rrule: entry.rrule || null,
        timingLabel: formatTiming(entry),
        playbookId: matchPlaybookId(entry),
        executionActive: Boolean(entry.executionActive),
        lastDeliveryAt: entry.lastDelivery?.deliveredAt || null,
        targetKind: entry.target?.kind || null,
        targetSessionId: entry.target?.sessionId || null,
        targetsMaster: Boolean(masterId && entry.target?.sessionId === masterId),
      }));
    } catch {
      return [];
    }
  }

  // A cwd can match a workspace without the session being attached.
  // Listing the panel must never open a session or change its membership.
  masterLocation(id) {
    if (!id) return null;
    const location = { cwd: null, workspaces: null };
    try {
      location.cwd = this.ctx.get?.('sessions')?.get?.(id)?.header?.cwd || null;
      const list = this.workspaceRegistry?.list?.();
      if (Array.isArray(list) && list.every(ws => Array.isArray(ws?.sessionIds))) {
        location.workspaces = list.filter(ws => ws.sessionIds.includes(id)).map(ws => ws.title || ws.path);
      }
    } catch {
      // A missing host service must not hide the queue or imply detachment.
    }
    return location;
  }

  async getOverview({ status = 'all', limit = 50 } = {}) {
    const [schedules] = await Promise.all([this.listSchedules()]);
    const settings = this.store.getSettings();
    const masterSessionId = this.store.getMasterSessionId();
    const activePlaybookSchedule = new Map();
    for (const sc of schedules) {
      if (sc.playbookId && sc.active && !activePlaybookSchedule.has(sc.playbookId)) {
        activePlaybookSchedule.set(sc.playbookId, sc.id);
      }
    }
    return {
      masterSessionId,
      masterLocation: this.masterLocation(masterSessionId),
      masterPreset: this.masterPreset,
      workerPreset: this.workerPreset,
      researcherPreset: this.researcherPreset,
      reviewerPreset: this.reviewerPreset,
      paused: settings.paused,
      maxConcurrent: settings.maxConcurrent,
      settings,
      stats: this.store.getStats(),
      usage: this.store.getUsageSummary(),
      inbox: this.store.getDecisionInbox().map((item) => this.enrichTask(item)),
      tasks: this.store.listTasks({ status, limit }).map((item) => this.enrichTask(item)),
      schedules,
      playbooks: PLAYBOOKS.map((p) => ({
        id: p.id,
        title: p.title,
        titleEn: p.titleEn,
        description: p.description,
        descriptionEn: p.descriptionEn,
        defaultKind: p.defaultKind,
        defaultTime: p.defaultTime,
        defaultWeekdays: p.defaultWeekdays,
        needsTopic: p.needsTopic,
        needsCwd: p.needsCwd,
        enabledScheduleId: activePlaybookSchedule.get(p.id) || null,
      })),
      memory: this.readMemoryMeta(),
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

  resolveModelForTask(task, settings) {
    if (task.provider && task.model) {
      return { provider: task.provider, model: task.model };
    }
    if ((task.role === 'researcher' || task.role === 'reviewer') && settings.researcherProvider && settings.researcherModel) {
      return { provider: settings.researcherProvider, model: settings.researcherModel };
    }
    if (settings.defaultProvider && settings.defaultModel) {
      return { provider: settings.defaultProvider, model: settings.defaultModel };
    }
    return { provider: '', model: '' };
  }

  resolvePresetForTask(task) {
    if (task.role === 'researcher') return this.researcherPreset;
    if (task.role === 'reviewer') return this.reviewerPreset;
    return this.workerPreset;
  }

  async executeEffect(effect) {
    const sc = this.sessionController;
    if (!sc) return false;
    const subagents = this.subagentService;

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
      const settings = this.store.getSettings();
      const { provider, model } = this.resolveModelForTask(task, settings);
      const roleTag = task.role === 'researcher' ? '[Research]' : task.role === 'reviewer' ? '[Review]' : '[Task]';

      // Retry an existing native subagent worker under its owning parent session.
      if (sessionId) {
        const existingParentId = this.resolveWorkerParentId(sessionId);
        if (existingParentId && subagents && typeof subagents.sendMessage === 'function') {
          const parentResolved = await sc.resolveAgent(existingParentId);
          if (parentResolved?.error?.code === 'session/not-found') {
            sessionId = null;
          } else if (parentResolved?.error || !parentResolved?.agent) {
            throw new Error(parentResolved?.error?.message || '无法恢复主 Session');
          } else {
            this.decorateAgent(parentResolved.agent);
            if (provider && model && typeof subagents.selectModel === 'function') {
              try {
                await subagents.selectModel(sessionId, { provider, model }, { kind: 'user' }, this.abort.signal);
              } catch {}
            }
            const text = formatWorkerInitialMessage(task, {
              retry: Boolean(effect.payload.retry),
              note: effect.payload.note || '',
              upstreamTasks,
            });
            try {
              this.reportedInTurn.delete(task.id);
              await subagents.sendMessage(
                parentResolved.agent,
                sessionId,
                [{ type: 'text', text }],
                { signal: this.abort.signal },
              );
              this.store.markTaskLaunching(task.id, sessionId, {
                worktreePath,
                worktreeBranch,
                parentSessionId: existingParentId,
              });
              const liveChild = this.ctx.get?.('agents')?.get?.(sessionId);
              if (liveChild) this.decorateAgent(liveChild);
              return true;
            } catch (err) {
              if (err?.code === 'CAPACITY_EXCEEDED') return false;
              if (err?.code === 'NOT_FOUND' || err?.code === 'CONTINUATION_UNAVAILABLE' || err?.code === 'UNAUTHORIZED') {
                sessionId = null;
              } else {
                throw err;
              }
            }
          }
        } else {
          const resolved = await sc.resolveAgent(sessionId);
          if (resolved?.error?.code === 'session/not-found') {
            sessionId = null;
          } else if (resolved?.error) {
            throw new Error(resolved.error.message || '无法恢复 Worker Session');
          }
        }
      }

      if (!sessionId) {
        let targetCwd = task.worktreePath || task.cwd || this.store.getDefaultCwd() || this.defaultCwd;
        const preset = this.resolvePresetForTask(task);
        const ensureWorktree = async () => {
          if (!task.isolateWorktree || worktreePath || !targetCwd) return true;
          try {
            const wt = await createGitWorktree(targetCwd, task.id, this.worktreeBaseDir);
            worktreePath = wt.worktreePath;
            worktreeBranch = wt.worktreeBranch;
            targetCwd = worktreePath;
            this.store.saveTaskWorktree(task.id, { worktreePath, worktreeBranch });
            return true;
          } catch (err) {
            this.store.recordReport(task.id, {
              kind: 'failed',
              summary: `创建隔离 git worktree 失败：${err instanceof Error ? err.message : String(err)}`,
            });
            return false;
          }
        };

        if (this.supportsNativeSubagents()) {
          const { masterId, masterAgent } = await this.resolveMasterAgent({ cwd: targetCwd });
          if (typeof subagents.capacityOf === 'function') {
            try {
              const cap = subagents.capacityOf(masterAgent);
              if (cap && cap.limit > 0 && cap.running >= cap.limit) return false;
            } catch {}
          }
          if (!await ensureWorktree()) return true;

          const taskForPrompt = {
            ...task,
            worktreePath: worktreePath ?? task.worktreePath,
            worktreeBranch: worktreeBranch ?? task.worktreeBranch,
          };
          const text = formatWorkerInitialMessage(taskForPrompt, {
            retry: Boolean(effect.payload.retry),
            note: effect.payload.note || '',
            upstreamTasks,
          });
          const childId = randomUUID();
          this.pendingWorkerTasks.set(childId, { taskId: task.id, parentSessionId: masterId });
          try {
            this.reportedInTurn.delete(task.id);
            const activation = await subagents.startActivation({
              provider: 'spawn',
              parent: masterAgent,
              childId,
              ...(targetCwd ? { cwd: targetCwd } : {}),
              ...(preset ? { agentPreset: preset } : {}),
              label: `${roleTag} ${task.title}`.slice(0, 160),
              prompt: [{ type: 'text', text }],
              ...(provider && model ? { agentOptions: { provider, model } } : {}),
              signal: this.abort.signal,
              delivery: 'caller',
            });
            sessionId = activation.childId;
            this.store.markTaskLaunching(task.id, sessionId, {
              worktreePath,
              worktreeBranch,
              parentSessionId: masterId,
            });
            const liveChild = this.ctx.get?.('agents')?.get?.(sessionId);
            if (liveChild) this.decorateAgent(liveChild);
            return true;
          } catch (err) {
            if (err?.code === 'CAPACITY_EXCEEDED') return false;
            throw err;
          } finally {
            this.pendingWorkerTasks.delete(childId);
          }
        }

        if (!await ensureWorktree()) return true;
        const created = await sc.create({
          ...(targetCwd ? { cwd: targetCwd } : {}),
          ...(preset ? { agentPreset: preset } : {}),
        });
        sessionId = created.sessionId;
      }

      this.reportedInTurn.delete(task.id);
      this.store.markTaskLaunching(task.id, sessionId, { worktreePath, worktreeBranch });

      const resolved = await sc.resolveAgent(sessionId);
      if (resolved?.agent) this.decorateAgent(resolved.agent);

      if (provider && model && typeof sc.selectModel === 'function') {
        try {
          await sc.selectModel({ sessionId, provider, model });
        } catch {}
      }

      try {
        await sc.rename({ sessionId, title: `${roleTag} ${task.title}` });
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

      const parentId = this.resolveWorkerParentId(task.workerSessionId);
      if (parentId && subagents && typeof subagents.sendMessage === 'function') {
        const parentResolved = await sc.resolveAgent(parentId);
        if (parentResolved?.error || !parentResolved?.agent) {
          throw new Error(parentResolved?.error?.message || '主 Session 不可达');
        }
        this.decorateAgent(parentResolved.agent);
        try {
          await subagents.sendMessage(
            parentResolved.agent,
            task.workerSessionId,
            [{ type: 'text', text: formatWorkerFollowupMessage(effect.payload.text) }],
            { signal: this.abort.signal },
          );
          return true;
        } catch (err) {
          if (err?.code === 'CAPACITY_EXCEEDED') return false;
          throw err;
        }
      }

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
