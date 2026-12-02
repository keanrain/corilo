import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortTasks, groupAndSortTasks, flattenVisibleTasks } from '../client/planner-task-order.mjs';
import { isTransientNotice } from '../client/planner-notices.mjs';

const sampleTasks = [
  { id: 't1', priority: 'normal', startAt: '2026-12-03', allDay: true, classification: { group: '今日安排', future: '本周' } },
  { id: 't2', priority: 'urgent', startAt: '2026-12-01', allDay: true, classification: { group: '逾期截止', future: '本周' } },
  { id: 't3', priority: 'high', startAt: '2026-12-02', allDay: true, classification: { group: '今日安排', future: '下周' } },
  { id: 't4', priority: 'urgent', startAt: '2026-12-05', allDay: true, classification: { group: '今日安排', future: '下周' } },
];

test('sortTasks orders by priority or date without mutating input', () => {
  const byPrio = sortTasks(sampleTasks, 'priority');
  assert.deepEqual(byPrio.map((t) => t.id), ['t2', 't4', 't3', 't1']);
  assert.deepEqual(sampleTasks.map((t) => t.id), ['t1', 't2', 't3', 't4']);

  const byDate = sortTasks(sampleTasks, 'date');
  assert.deepEqual(byDate.map((t) => t.id), ['t2', 't3', 't1', 't4']);

  assert.equal(sortTasks(sampleTasks, 'default'), sampleTasks);
});

test('groupAndSortTasks and flattenVisibleTasks keep keyboard navigation aligned with rendered groups and collapsed state', () => {
  const groups = groupAndSortTasks(sampleTasks, 'today', 'priority');
  assert.deepEqual([...groups.keys()], ['今日安排', '逾期截止']);
  assert.deepEqual(groups.get('今日安排').map((t) => t.id), ['t4', 't3', 't1']);

  const visibleAll = flattenVisibleTasks(sampleTasks, 'today', 'priority', new Set());
  assert.deepEqual(visibleAll.map((t) => t.id), ['t4', 't3', 't1', 't2']);

  const visibleCollapsed = flattenVisibleTasks(sampleTasks, 'today', 'priority', new Set(['今日安排']));
  assert.deepEqual(visibleCollapsed.map((t) => t.id), ['t2']);
});

test('sortTasks uses the display time zone for timed startAt instants', () => {
  const tasks = [
    { id: 'late-utc', priority: 'normal', startAt: '2026-12-01T18:00:00Z', allDay: false }, // 2026-12-02 in Asia/Shanghai
    { id: 'dec-1', priority: 'normal', startAt: '2026-12-01', allDay: true },
  ];
  assert.deepEqual(sortTasks(tasks, 'date', 'Asia/Shanghai').map((t) => t.id), ['dec-1', 'late-utc']);
});

test('task deletion notice auto-dismisses as a transient notice', () => {
  assert.equal(isTransientNotice('任务已删除'), true);
});
