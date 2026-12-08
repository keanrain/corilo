import { homedir } from 'node:os';
import { join } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { SuperagentStore } from './store.js';
import { SuperagentRuntime } from './runtime.js';
import { registerSuperagentApi } from './api.js';

export const name = 'corilo-superagent';
export const inject = ['tools', 'systemPrompt'];

export const Config = z.object({
  root: z.string().description('Absolute directory for the Superagent SQLite database. Defaults to ~/.dsh/corilo-superagent.'),
  defaultCwd: z.string().description('Optional default absolute working directory for Main and Worker Sessions.'),
  maxConcurrent: z.natural().min(1).max(20).default(3).description('Maximum concurrent running Worker Sessions.'),
  workerPreset: z.string().default('superagent-worker').description('DSH agent preset id for Worker Sessions.'),
  researcherPreset: z.string().default('superagent-researcher').description('DSH agent preset id for read-only Researcher Sessions.'),
  reviewerPreset: z.string().default('superagent-reviewer').description('DSH agent preset id for Maker-Checker Reviewer Sessions.'),
  masterPreset: z.string().default('superagent-coordinator').description('DSH agent preset id for the Main Session.'),
});

export async function apply(ctx, config = {}) {
  const dataRoot = config.root?.trim() || join(homedir(), '.dsh', 'corilo-superagent');
  const dbPath = dataRoot === ':memory:' ? ':memory:' : join(dataRoot, 'superagent.db');

  const store = new SuperagentStore(dbPath, {
    maxConcurrent: config.maxConcurrent ?? 3,
    defaultCwd: config.defaultCwd || '',
  });

  const runtime = new SuperagentRuntime(ctx, store, {
    dataRoot,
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

  ctx.on('agent/created', ({ agent }) => {
    runtime.decorateAgent(agent);
  });

  ctx.on('agent/disposed', ({ agent }) => {
    runtime.releaseAgent(agent);
  });

  ctx.on('session/event', (session, event) => {
    runtime.handleSessionEvent(session, event);
  });

  await ctx.inject(['connection'], (scope) => {
    registerSuperagentApi(scope, runtime);
  });

  ctx.logger?.('corilo-superagent')?.info?.(`Superagent ready (db: ${dbPath}, maxConcurrent: ${store.getMaxConcurrent()})`);
}

export { SuperagentStore } from './store.js';
export { SuperagentRuntime } from './runtime.js';
export { superagentMethods, registerSuperagentApi } from './api.js';
export { createMasterTools, createWorkerTools } from './tools.js';
export { PLAYBOOKS, buildPlaybookScheduleRequest } from './playbooks.js';
