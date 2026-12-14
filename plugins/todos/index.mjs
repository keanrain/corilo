import z from '@deepseek-ai/schemastery';
import { ScheduleService } from './schedule-service.mjs';
import { registerScheduleApi } from './schedule-api.mjs';
import { taskTools } from './task-tools.mjs';
import { scheduleTools } from './schedule-tools.mjs';
import { startReminders } from './reminders.mjs';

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
}
