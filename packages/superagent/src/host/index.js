import { homedir } from 'node:os';
import { join, dirname, isAbsolute, resolve } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import z from '@deepseek-ai/schemastery';
import { SuperagentStore } from './store.js';
import { SuperagentRuntime } from './runtime.js';
import { registerSuperagentApi } from './api.js';
import { registerSuperagentActionCards } from './action-cards.js';

export const name = 'corilo-superagent';
export const inject = ['tools', 'systemPrompt'];

export const Config = z.object({
  root: z.string().description('Absolute directory for the Superagent SQLite database. Defaults to the Corilo instance or ~/.dsh/corilo-superagent.'),
  defaultCwd: z.string().description('Optional default absolute working directory for Main and Worker Sessions.'),
  maxConcurrent: z.natural().min(1).max(20).default(3).description('Maximum concurrent running Worker Sessions.'),
  workerPreset: z.string().default('superagent-worker').description('DSH agent preset id for Worker Sessions.'),
  researcherPreset: z.string().default('superagent-researcher').description('DSH agent preset id for read-only Researcher Sessions.'),
  reviewerPreset: z.string().default('superagent-reviewer').description('DSH agent preset id for Maker-Checker Reviewer Sessions.'),
  masterPreset: z.string().default('superagent-coordinator').description('DSH agent preset id for the Main Session.'),
});

// The launcher opts into instance storage. Preserve explicit standalone roots.
export function storagePaths(config = {}, instance = process.env.CORILO_INSTANCE_ROOT) {
  const custom = config.root?.trim();
  if (custom || !instance) {
    const dataRoot = custom || join(homedir(), '.dsh', 'corilo-superagent');
    if (dataRoot !== ':memory:' && lstatSync(join(dataRoot, 'superagent.sqlite'), { throwIfNoEntry: false })) {
      throw new Error('Managed SuperAgent database requires its original Corilo instance');
    }
    return { dataRoot, dbPath: dataRoot === ':memory:' ? ':memory:' : join(dataRoot, 'superagent.db') };
  }
  if (!isAbsolute(instance) || resolve(instance) === dirname(resolve(instance))) throw new Error('Invalid Corilo instance root');
  const root = resolve(instance);
  const dbRoot = join(root, 'data', 'superagent');
  const dataRoot = join(root, 'assistant');
  for (const dir of [root, join(root, 'data'), dbRoot, dataRoot]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (dir === root && !stat) throw new Error('Missing Corilo instance directory');
    if (stat && (!stat.isDirectory() || realpathSync(dir) !== dir)) throw new Error('Unsafe Corilo instance directory');
  }
  if ([dbRoot, dataRoot, join(root, 'superagent')].some(dir => lstatSync(join(dir, 'superagent.db'), { throwIfNoEntry: false }))) throw new Error('Legacy SuperAgent database requires explicit offline migration');
  return { dataRoot, dbPath: join(dbRoot, 'superagent.sqlite') };
}

export async function apply(ctx, config = {}) {
  const { dataRoot, dbPath } = storagePaths(config);

  const store = new SuperagentStore(dbPath, {
    maxConcurrent: config.maxConcurrent ?? 3,
    defaultCwd: config.defaultCwd || '',
  });

  const runtime = new SuperagentRuntime(ctx, store, {
    dataRoot,
    worktreeBaseDir: dataRoot === ':memory:' ? undefined : join(dataRoot, 'worktrees'),
    defaultCwd: config.defaultCwd || '',
    workerPreset: config.workerPreset || 'superagent-worker',
    researcherPreset: config.researcherPreset || 'superagent-researcher',
    reviewerPreset: config.reviewerPreset || 'superagent-reviewer',
    masterPreset: config.masterPreset || 'superagent-coordinator',
  });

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
      description: 'Browse active SuperAgent tasks or dispatch a new background worker',
      input: { hint: '<task title or brief>' },
      handler: async (invocation) => {
        if (invocation?.signal?.aborted) {
          return { kind: 'error', text: 'Dispatch cancelled.' };
        }
        const header = invocation?.agent?.session?.header;
        if (header?.origin === 'subagent' || header?.parentSession || (header?.delegationDepth ?? 0) > 0) {
          return { kind: 'error', text: '/dispatch cannot be used from a subagent session.' };
        }
        const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : '';
        if (!raw) {
          const summary = runtime.getStatusSummary();
          return {
            kind: 'success',
            text: `Superagent: ${summary.running} running, ${summary.queued} queued, ${summary.inbox} attention. Usage: /dispatch <title or brief>`,
          };
        }
        const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        const title = [...(lines[0] || raw)].slice(0, 160).join('');
        const rawCwd = invocation?.agent?.cwd || invocation?.agent?.session?.header?.cwd || '';
        const cwd = typeof rawCwd === 'string' && isAbsolute(rawCwd.trim()) ? rawCwd.trim() : undefined;
        if (invocation?.signal?.aborted) {
          return { kind: 'error', text: 'Dispatch cancelled.' };
        }
        try {
          const task = await runtime.dispatchTask({
            title,
            brief: raw,
            role: 'worker',
            ...(cwd ? { cwd } : {}),
          }, invocation.agent);
          return {
            kind: 'success',
            text: `Dispatched [${task.id}] ${task.title}`,
          };
        } catch (err) {
          return {
            kind: 'error',
            text: err instanceof Error ? err.message : String(err),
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
export { createMasterTools, createWorkerTools } from './tools.js';
export { PLAYBOOKS, buildPlaybookScheduleRequest, buildScheduleTiming, formatTiming, matchPlaybookId } from './playbooks.js';
export {
  SUPERAGENT_DECISION_ACTION,
  decisionDetailsSchema,
  createSuperagentDecisionKind,
  registerSuperagentActionCards,
} from './action-cards.js';
export { detectWorktrees, detectAgentTeams, detectVoiceInput } from './capabilities.js';
