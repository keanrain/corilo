import z from '@deepseek-ai/schemastery';
import { ScheduleService } from './schedule-service.mjs';
import { registerScheduleApi } from './schedule-api.mjs';
import { taskTools } from './task-tools.mjs';
import { scheduleTools } from './schedule-tools.mjs';
import { startReminders } from './reminders.mjs';
import { registerTodoActionCards } from './action-cards.mjs';

export const name = 'corilo-todos';
export const inject = ['tools'];
export const Config = z.object({
  root: z.string().required().description('Absolute private directory for Planner v3. Use a new empty directory or an existing v3 database.'),
  notesRoot: z.string().description('Optional absolute Markdown library directory. It must not overlap the todo data directory.'),
});

export async function apply(ctx, config) {
  const store = await ScheduleService.open(config.root, { notesRoot: config.notesRoot });
  ctx.effect(() => {
    const stop = startReminders(store);
    return () => { stop(); store.close(); };
  });
  for (const tool of [...taskTools(store), ...scheduleTools(store)]) ctx.tools.register(tool);
  await ctx.inject(['connection'], scope => registerScheduleApi(scope, store));
  registerTodoActionCards(ctx, store);
  ctx.inject(['commands'], (scope) => {
    scope.effect(() => scope.commands.register({
      name: 'todo',
      description: 'Quickly add a personal task to Todos',
      input: { hint: 'Task title to add to Inbox' },
      async handler({ rawInput, signal }) {
        signal?.throwIfAborted();
        const title = typeof rawInput === 'string' ? rawInput.trim() : '';
        if (!title) {
          return { kind: 'error', text: 'Task title is required. Usage: /todo <title>' };
        }
        try {
          const task = await store.createTask({ title });
          return { kind: 'success', text: `Added to Inbox: ${task.title}` };
        } catch (error) {
          if (signal?.aborted) throw error;
          return { kind: 'error', text: error?.message || 'Failed to add task' };
        }
      },
    }));
  });
}
