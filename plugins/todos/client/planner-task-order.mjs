import { Temporal } from './planner-dates.mjs';

const PRIO_RANK = { urgent: 0, high: 1, normal: 2 };

function taskSortDate(task, zone) {
  if (!task.startAt) return '9999-12-31';
  if (task.allDay) return task.startAt;
  if (zone) {
    try {
      return Temporal.Instant.from(task.startAt).toZonedDateTimeISO(zone).toPlainDate().toString();
    } catch {}
  }
  return task.startAt.slice(0, 10);
}

export function sortTasks(items, sortBy = 'default', zone = '') {
  if (sortBy === 'default' || items.length < 2) return items;
  return [...items].sort((a, b) => {
    if (sortBy === 'priority') {
      const diff = (PRIO_RANK[a.priority] ?? 2) - (PRIO_RANK[b.priority] ?? 2);
      if (diff !== 0) return diff;
    }
    if (sortBy === 'date') {
      const da = taskSortDate(a, zone);
      const db = taskSortDate(b, zone);
      if (da !== db) return da < db ? -1 : 1;
    }
    return 0;
  });
}

export function groupAndSortTasks(items, view, sortBy = 'default', zone = '') {
  const groups = new Map();
  for (const task of items) {
    const group = view === 'today' ? task.classification?.group : view === 'future' ? task.classification?.future : '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(task);
  }
  if (sortBy !== 'default') {
    for (const [group, list] of groups) {
      groups.set(group, sortTasks(list, sortBy, zone));
    }
  }
  return groups;
}

export function flattenVisibleTasks(items, view, sortBy = 'default', collapsed = null, zone = '') {
  const groups = groupAndSortTasks(items, view, sortBy, zone);
  const visible = [];
  for (const [group, list] of groups) {
    if (collapsed?.has(group)) continue;
    visible.push(...list);
  }
  return visible;
}
