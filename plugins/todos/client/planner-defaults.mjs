import { Temporal } from './planner-dates.mjs';

export function newTaskDefaults({ view, listId, zone }) {
  const today = Temporal.Now.plainDateISO(zone);
  if (view === 'today') return { startAt: today.toString(), endAt: null, allDay: true };
  if (view === 'future') return { startAt: today.add({ days: 1 }).toString(), endAt: null, allDay: true };
  if (view === 'all' && listId) return { listId };
  return {};
}
