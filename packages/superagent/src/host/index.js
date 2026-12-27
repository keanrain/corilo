import { homedir } from 'node:os';
import { join, dirname, isAbsolute, resolve } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import z from '@deepseek-ai/schemastery';
import { SuperagentStore } from './store.js';
import { SuperagentRuntime } from './runtime.js';
import { registerSuperagentApi } from './api.js';
import { registerSuperagentActionCards } from './action-cards.js';
import {
  DEFAULT_DECISION_TIMEOUT_MS,
  bindSuperagentAuxiliarySlot,
  createAuxiliaryDecisionService,
} from './decision-service.js';

export const name = 'corilo-superagent';
export const inject = ['tools', 'systemPrompt'];

export const Config = z.object({
  root: z.string().description('Absolute directory for the Superagent SQLite database. Defaults to the Corilo instance or ~/.dsh/corilo-superagent.'),
  defaultCwd: z.string().description('Absolute directory for new Main sessions and the fallback for read-only research. Independent Workers get task directories.'),
  maxConcurrent: z.natural().min(1).max(20).default(3).description('Maximum concurrent running Worker Sessions.'),
  workerPreset: z.string().default('superagent-worker').description('DSH agent preset id for Worker Sessions.'),
  researcherPreset: z.string().default('superagent-researcher').description('DSH agent preset id for read-only Researcher Sessions.'),
  reviewerPreset: z.string().description('Deprecated no-op kept for backward config compatibility.'),
  masterPreset: z.string().default('superagent-coordinator').description('DSH agent preset id for the Main Session.'),
  useDecisions: z.boolean().default(false).description('启用宿主 Gemini Decisions（优先）或 DSH 原生辅助模型用于 /dispatch 只读路由、静默收尾分类、交付轻量质检与心跳评估。默认关闭。'),
  decisionSlots: z.object({
    dispatchRole: z.boolean().default(true).description('启用 /dispatch 只读调研角色路由槽位（仅在 useDecisions 为 true 时生效）。'),
    silentTurn: z.boolean().default(true).description('启用 Worker 静默收尾分类槽位（仅在 useDecisions 为 true 时生效）。'),
    readyAudit: z.boolean().default(true).description('启用 Worker 完成交付轻量质检槽位（仅在 useDecisions 为 true 时生效）。'),
    heartbeat: z.boolean().default(true).description('启用定时心跳软变更价值评估槽位（仅在 useDecisions 为 true 时生效）。'),
  }).description('按槽位细分辅助决策开关（仅在 useDecisions 为 true 时生效；未指定时默认跟随总开关）。'),
  decisionTimeoutMs: z.natural().min(1).default(DEFAULT_DECISION_TIMEOUT_MS).description('决策请求超时时间（毫秒）。'),
  heartbeatMuteValve: z.boolean().default(false).description('开启定时心跳静音阀：无实质变更与待处理事项时静默跳过简报，可在面板实时切换。默认关闭。'),
  heartbeatHostWatch: z.boolean().default(false).description('开启宿主零唤醒后台感知：定时在宿主侧比对状态快照，无实质变化时不唤醒主模型，仅在有变化或待处理事项时投递观察。默认关闭。'),
  heartbeatPollMinutes: z.natural().min(1).max(1440).default(15).description('宿主零唤醒感知轮询间隔（分钟，1–1440）。默认 15 分钟。'),
});

// The launcher opts into instance storage. Preserve explicit standalone roots.
export function storagePaths(config = {}, instance = process.env.CORILO_INSTANCE_ROOT) {
  const custom = config.root?.trim();
  if (custom || !instance) {
    const dataRoot = custom ? (custom === ':memory:' ? ':memory:' : resolve(custom)) : join(homedir(), '.dsh', 'corilo-superagent');
    if (dataRoot !== ':memory:' && lstatSync(join(dataRoot, 'superagent.sqlite'), { throwIfNoEntry: false })) {
      throw new Error('Managed SuperAgent database requires its original Corilo instance');
    }
    return { dataRoot, dbPath: dataRoot === ':memory:' ? ':memory:' : join(dataRoot, 'superagent.db') };
  }
  if (!isAbsolute(instance) || resolve(instance) === dirname(resolve(instance))) throw new Error('Invalid Corilo instance root');
  const root = resolve(instance);
  const dbRoot = join(root, 'data', 'superagent');
  const dataRoot = join(root, 'assistant');
  const workspaceRoot = join(root, 'workspace');
  for (const dir of [root, join(root, 'data'), dbRoot, dataRoot, workspaceRoot]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (dir === root && !stat) throw new Error('Missing Corilo instance directory');
    if (stat && (!stat.isDirectory() || realpathSync(dir) !== dir)) throw new Error('Unsafe Corilo instance directory');
  }
  if ([dbRoot, dataRoot, join(root, 'superagent')].some(dir => lstatSync(join(dir, 'superagent.db'), { throwIfNoEntry: false }))) throw new Error('Legacy SuperAgent database requires explicit offline migration');
  return { dataRoot, dbPath: join(dbRoot, 'superagent.sqlite'), workspaceRoot };
}

export async function apply(ctx, config = {}) {
  const { dataRoot, dbPath, workspaceRoot } = storagePaths(config);

  const store = new SuperagentStore(dbPath, {
    maxConcurrent: config.maxConcurrent ?? 3,
    defaultCwd: config.defaultCwd || '',
    heartbeatMuteValve: config.heartbeatMuteValve === true,
    heartbeatHostWatch: config.heartbeatHostWatch === true,
    heartbeatPollMinutes: config.heartbeatPollMinutes ?? 15,
  });

  const runtime = new SuperagentRuntime(ctx, store, {
    dataRoot,
    workspaceRoot,
    workerPreset: config.workerPreset || 'superagent-worker',
    researcherPreset: config.researcherPreset || 'superagent-researcher',
    masterPreset: config.masterPreset || 'superagent-coordinator',
    useDecisions: config.useDecisions === true,
    decisionSlots: config.decisionSlots,
    decisionTimeoutMs: config.decisionTimeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS,
  });

  const auxiliarySlot = bindSuperagentAuxiliarySlot(ctx);
  const auxiliaryService = auxiliarySlot
    ? createAuxiliaryDecisionService({
        ctx,
        slot: auxiliarySlot,
        getPrimaryModel: () => ctx.get?.('agentDefaultModel')?.currentSelection?.(),
      })
    : null;

  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['geminiDecisions'], (scope) => {
        runtime.setDecisionService(scope.geminiDecisions);
        scope.effect?.(() => () => runtime.setDecisionService(null));
      })?.catch?.(() => {});
    } catch {}
    try {
      ctx.inject(['llm'], (scope) => {
        runtime.setAuxiliaryDecisionService(auxiliaryService);
        scope.effect?.(() => () => runtime.setAuxiliaryDecisionService(null));
      })?.catch?.(() => {});
    } catch {}
  }

  ctx.effect(() => {
    runtime.start();
    return () => {
      runtime.stop();
      store.close();
    };
  });

  // DSH awaits creation listeners before admitting the first message.
  ctx.on('agent/created', ({ agent }) => runtime.onAgentCreated(agent));

  ctx.on('agent/disposed', ({ agent }) => {
    runtime.releaseAgent(agent);
  });

  ctx.on('workspace/session-deleted', ({ sessionIds }) => runtime.handleDeletedSessions(sessionIds));

  ctx.on('session/event', (session, event) => {
    runtime.handleSessionEvent(session, event);
  });

  await ctx.inject(['connection'], (scope) => {
    registerSuperagentApi(scope, runtime);
  });

  registerSuperagentActionCards(ctx, runtime);

  ctx.inject(['commands'], (scope) => {
    scope.effect(() => scope.commands.register({
      definitionId: '@corilo/superagent:dispatch',
      name: 'dispatch',
      description: '查看任务状态，或交给 SuperAgent 后台执行 / Check status or dispatch a background task',
      input: { hint: '[--here] [任务描述 / task brief]' },
      handler: async (invocation) => {
        if (invocation?.signal?.aborted) {
          return { kind: 'error', text: '已取消派发 / Dispatch cancelled.' };
        }
        const header = invocation?.agent?.session?.header;
        if (header?.origin === 'subagent' || header?.parentSession || (header?.delegationDepth ?? 0) > 0) {
          return { kind: 'error', text: '请在主对话使用 /dispatch。Unavailable in a subagent chat.' };
        }
        const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : '';
        if (!raw) {
          const summary = runtime.getStatusSummary();
          return {
            kind: 'success',
            text: `SuperAgent · 运行中 ${summary.running} running · 排队 ${summary.queued} queued · 待处理 ${summary.inbox} pending. /dispatch [--here] <任务描述 / task brief>`,
          };
        }
        const here = /^--here(?:\s|$)/.test(raw);
        const brief = here ? raw.slice('--here'.length).trim() : raw;
        if (!brief) return { kind: 'error', text: '请在 --here 后输入任务描述。Add a task brief after --here.' };
        const title = [...brief.split(/\r?\n/, 1)[0].trim()].slice(0, 160).join('');
        try {
          const cwd = here ? runtime.currentCwd(invocation.agent) : undefined;
          if (here && (typeof cwd !== 'string' || !isAbsolute(cwd))) {
            return { kind: 'error', text: '无法确定当前工作目录。No current workspace for --here.' };
          }
          const routed = await runtime.classifyDispatchRole(brief, invocation?.signal);
          const role = routed || 'worker';
          const task = await runtime.dispatchTask({ title, brief, role, cwd }, invocation.agent);
          const locationLabel = role === 'researcher'
            ? (here ? '只读调研 · 当前目录 / Researcher · Here' : '只读调研 / Researcher')
            : (here ? '当前目录 / Here' : '独立目录 / Task folder');
          return {
            kind: 'success',
            text: `已派发 / Dispatched · ${task.id} · ${locationLabel} · ${task.title}`,
          };
        } catch (error) {
          if (error?.code === 'superagent/400') return { kind: 'error', text: error.message };
          return {
            kind: 'error',
            text: '未能派发任务，请检查任务内容和工作区后重试。Dispatch failed. Check the task brief and workspace, then retry.',
          };
        }
      },
    }));
  });

  ctx.logger?.('corilo-superagent')?.info?.(`Superagent ready (db: ${dbPath}, maxConcurrent: ${store.getMaxConcurrent()})`);
}

export { SuperagentStore } from './store.js';
export { SuperagentRuntime } from './runtime.js';
export { superagentMethods, registerSuperagentApi } from './api.js';
export { createHeartbeatTools, createMasterTools, createWorkerTools } from './tools.js';
export { PLAYBOOKS, buildPlaybookScheduleRequest, buildScheduleTiming, formatTiming, matchPlaybookId } from './playbooks.js';
export {
  SUPERAGENT_DECISION_ACTION,
  decisionDetailsSchema,
  createSuperagentDecisionKind,
  registerSuperagentActionCards,
} from './action-cards.js';
