import z from '@deepseek-ai/schemastery';
import { ScheduleService } from './schedule-service.mjs';
import { registerScheduleApi } from './schedule-api.mjs';
import { taskTools } from './task-tools.mjs';
import { scheduleTools } from './schedule-tools.mjs';
import { startReminders } from './reminders.mjs';
import { registerTodoActionCards } from './action-cards.mjs';
import { parseSmartDate } from './smart-date.mjs';

export const name = 'corilo-todos';
export const inject = ['tools'];
export const Config = z.object({
  root: z.string().required().description('Absolute private directory for Planner v3. Use a new empty directory or an existing v3 database.'),
  notesRoot: z.string().description('Optional absolute Markdown library directory. It must not overlap the todo data directory.'),
});

export async function apply(ctx, config) {
  const store = await ScheduleService.open(config.root, { notesRoot: config.notesRoot });
  ctx.effect(() => {
    const stop = startReminders(store, ctx.fiber);
    return () => { stop(); store.close(); };
  });
  for (const tool of [...taskTools(store), ...scheduleTools(store)]) ctx.tools.register(tool);
  await ctx.inject(['connection'], scope => registerScheduleApi(scope, store));
  registerTodoActionCards(ctx, store);
  ctx.inject(['commands'], (scope) => {
    scope.effect(() => scope.commands.register({
      name: 'todo',
      description: '查看今日及逾期待办，或添加任务 / Browse today’s and overdue tasks or add a task with smart dates',
      input: { hint: '任务标题，可带日期和时间 / Task title, optional date and time' },
      async handler({ rawInput, signal }) {
        signal?.throwIfAborted();
        const raw = typeof rawInput === 'string' ? rawInput.trim() : '';
        if (!raw) {
          return { kind: 'error', text: '请输入任务标题 / Enter a task title, e.g. /todo tomorrow 3pm Review' };
        }
        try {
          const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
          const parsed = parseSmartDate(raw, { timeZone });
          const payload = parsed
            ? {
                title: parsed.cleanTitle,
                startAt: parsed.startAt,
                endAt: parsed.endAt,
                allDay: parsed.allDay,
                reminderAt: parsed.reminderAt,
              }
            : { title: raw };
          const task = await store.createTask(payload);
          if (parsed) {
            const schedule =
              parsed.matchedText && parsed.matchedText !== parsed.plannedDate
                ? `${parsed.matchedText} (${parsed.plannedDate})`
                : parsed.plannedDate;
            return { kind: 'success', text: `已添加任务 / Added task · ${task.title} [${schedule}]` };
          }
          return { kind: 'success', text: `已加入收集箱 / Added to Inbox · ${task.title}` };
        } catch (error) {
          if (signal?.aborted) throw error;
          return { kind: 'error', text: '添加待办失败，请检查标题和日期 / Could not add task. Check the title and date.' };
        }
      },
    }));
  });
}
