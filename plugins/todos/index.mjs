import { ScheduleService } from './schedule-service.mjs';
import { registerScheduleApi } from './schedule-api.mjs';
import { taskTools } from './task-tools.mjs';
import { scheduleTools } from './schedule-tools.mjs';
import { startReminders } from './reminders.mjs';
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { TodoStore } from './storage.mjs';
import { registerTodosApi } from './api.mjs';
import { coreTodos } from './core.mjs';

export const name = 'corilo-todos';
export const inject = ['tools'];
export const Config = z.object({
  planner: z.boolean().description('Enable the v3 planner in a new empty directory. Existing v1 and v2 databases require their compatible configuration and package.'),
  root: z.string().required().description('Absolute private directory for this personal todo SQLite database, outside the Markdown knowledge base.'),
  notesRoot: z.string().description('Optional absolute Markdown library directory. It must not overlap the todo data directory.'),
});

const string = { type: 'string', required: true };
const status = { type: 'string', enum: ['open', 'done'] };
const output = { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };
const check = signal => signal?.throwIfAborted();

// Personal records use the same SQLite service as the direct page. These are
// not Harness's execution-plan tasks and do not schedule notifications.
export function todoTools(rawStore) {
  const store = coreTodos(rawStore);
  return [
    defineTool({
      name: 'corilo_todos_list', description: 'List the user\'s personal todos, not the Agent execution plan. Defaults to open items, at most 100 per page. Continue using nextCursor; optional literal query searches titles and details.',
      parameters: { status: { type: 'string', enum: ['open', 'done', 'all'] }, cursor: { oneOf: [{ type: 'string' }, { type: 'null' }] }, query: { type: 'string' } }, output,
      async execute(args, exec) { check(exec.signal); return store.list({ ...args, signal: exec.signal }); },
    }),
    defineTool({
      name: 'corilo_todos_read', description: 'Read a personal todo and its integer version before editing, completing or reopening it.',
      parameters: { id: string }, output,
      async execute({ id }, exec) { check(exec.signal); return store.get(id); },
    }),
    defineTool({
      name: 'corilo_todos_create', description: 'Create a personal todo only when the user asks. Supply one UUID v4 requestId and reuse it unchanged when retrying an unknown result, to avoid duplicates. No reminder or notification is scheduled.',
      parameters: { requestId: string, title: string, body: { type: 'string' } }, output,
      async execute(args, exec) { check(exec.signal); return store.create({ ...args, signal: exec.signal }); },
    }),
    defineTool({
      name: 'corilo_todos_update', description: 'Edit, complete or reopen a personal todo. Read it first and supply its integer version as expected. Set patch.status to done or open. A stale version is a conflict: read again and reconcile. Reuse the same requestId and payload only when retrying an unknown response. No notification is scheduled.',
      parameters: { requestId: string, id: string, expected: { type: 'integer', required: true }, patch: { type: 'object', required: true, additionalProperties: false, properties: { title: { type: 'string' }, body: { type: 'string' }, status } } }, output,
      async execute(args, exec) { check(exec.signal); return store.update({ ...args, signal: exec.signal }); },
    }),
    defineTool({
      name: 'corilo_todos_export', description: 'Export all personal todo records in the versioned public corilo-todos-v1 JSON format. This is not a full Harness instance backup and does not include credentials or Agent sessions.',
      parameters: {}, output,
      async execute(_args, exec) { check(exec.signal); return store.export({ signal: exec.signal }); },
    }),
  ];
}

export async function apply(ctx, config) {
  if (config.planner) {
    const store = await ScheduleService.open(config.root, { notesRoot: config.notesRoot });
    ctx.effect(() => { const stop = startReminders(store); return () => { stop(); store.close(); }; });
    for (const tool of [...taskTools(store), ...scheduleTools(store)]) ctx.tools.register(tool);
    await ctx.inject(['connection'], scope => registerScheduleApi(scope, store));
    return;
  }
  const store = await TodoStore.open(config.root, { notesRoot: config.notesRoot });
  ctx.effect(() => () => store.close());
  for (const tool of todoTools(store)) ctx.tools.register(tool);
  await ctx.inject(['connection'], scope => { registerTodosApi(scope, store); });
  ctx.logger('corilo-todos').info('Corilo personal todo tools registered');
}
