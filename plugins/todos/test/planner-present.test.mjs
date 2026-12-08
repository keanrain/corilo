import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  plannerDraftChanged,
  plannerDateLabel,
  plannerRelativeDateLabel,
  plannerFutureGroupHeading,
  isTaskOverdue,
} from '../client/planner-present.mjs';

test('draft checks allow clean close after opening/saving and retain meaningful unsaved changes', () => {
  const item = { id: 'id', version: 1, createdAt: 'then', title: '任务', body: '', priority: 'normal', due: null };
  const value = { title: '任务', body: '', priority: 'normal', due: null };
  assert.equal(plannerDraftChanged(null), false);
  assert.equal(plannerDraftChanged({ item, value }), false);
  assert.equal(plannerDraftChanged({ item: null, initial: value, value: { ...value } }), false);
  assert.equal(plannerDraftChanged({ item: null, initial: value, value: { ...value, priority: 'high' } }), true);
  assert.equal(plannerDraftChanged({ item, value: { ...value, body: '未保存' } }), true);
  assert.equal(plannerDraftChanged({ item: { ...item, body: '已保存', version: 2 }, value: { ...value, body: '已保存' } }), false);
});

test('calendar dates stay on their original day while exact instants follow the display zone', () => {
  const now = new Date('2026-06-01T12:00:00Z');
  for (const zone of ['Pacific/Honolulu', 'Pacific/Kiritimati', 'America/New_York']) {
    assert.equal(plannerDateLabel('2026-01-01', 'en-US', zone, now), 'Jan 1');
  }
  assert.match(plannerDateLabel('2026-01-01T01:00:00Z', 'en-US', 'America/Los_Angeles', now), /Dec 31/);
  assert.match(plannerDateLabel('2026-01-01T01:00:00Z', 'en-US', 'Asia/Taipei', now), /Jan 1/);
  assert.match(plannerDateLabel('2027-01-01', 'en-US', 'UTC', now), /2027/);
  assert.match(plannerDateLabel('2026-01-01', 'en-US', 'Pacific/Honolulu', new Date('2026-01-01T01:00:00Z')), /2026/);
  assert.equal(plannerDateLabel('bad', 'en-US'), 'bad');
  assert.equal(plannerDateLabel(null, 'en-US'), '');
  assert.equal(plannerDateLabel('2026-01-01', 'invalid locale'), '2026-01-01');
});

test('relative date labels prefer 今天/昨天/明天/上周/下周 before falling back to calendar dates', () => {
  // 2026-11-30 is Monday
  const now = new Date('2026-11-30T12:00:00Z');
  assert.equal(plannerRelativeDateLabel('2026-11-30', 'zh-CN', 'UTC', now), '今天');
  assert.equal(plannerRelativeDateLabel('2026-11-29', 'zh-CN', 'UTC', now), '昨天');
  assert.equal(plannerRelativeDateLabel('2026-12-01', 'zh-CN', 'UTC', now), '明天');
  assert.equal(plannerRelativeDateLabel('2026-11-27', 'zh-CN', 'UTC', now), '上周五');
  assert.equal(plannerRelativeDateLabel('2026-12-08', 'zh-CN', 'UTC', now), '下周二');
  assert.equal(plannerRelativeDateLabel('2026-11-30', 'en-US', 'UTC', now), 'Today');
  assert.equal(plannerRelativeDateLabel('2026-11-29', 'en-US', 'UTC', now), 'Yesterday');
  assert.equal(plannerRelativeDateLabel('2026-11-27', 'en-US', 'UTC', now), 'Last Fri');
  assert.equal(plannerRelativeDateLabel('2026-12-08', 'en-US', 'UTC', now), 'Next Tue');
});

test('plannerFutureGroupHeading formats human-friendly bilingual group headings', () => {
  const now = new Date('2026-11-30T12:00:00Z'); // Monday
  assert.equal(plannerFutureGroupHeading('2026-12-01', 'zh-CN', 'UTC', now), '明天 · 12月1日 周二');
  assert.equal(plannerFutureGroupHeading('2026-12-02', 'zh-CN', 'UTC', now), '后天 · 12月2日 周三');
  assert.equal(plannerFutureGroupHeading('2026-12-05', 'zh-CN', 'UTC', now), '12月5日 周六');
  assert.equal(plannerFutureGroupHeading('2027-01-05', 'zh-CN', 'UTC', now), '2027年1月5日 周二');
  assert.equal(plannerFutureGroupHeading('2026-12-01', 'en-US', 'UTC', now), 'Tomorrow · Tue, Dec 1');
  assert.equal(plannerFutureGroupHeading('2026-12-05', 'en-US', 'UTC', now), 'Sat, Dec 5');
});

test('isTaskOverdue matches backend multi-day and timed semantics without flagging ongoing spans', () => {
  const now = new Date('2026-11-20T04:00:00Z'); // 2026-11-20 12:00 Asia/Shanghai
  const zone = 'Asia/Shanghai';
  assert.equal(isTaskOverdue({ status: 'open', allDay: true, startAt: '2026-11-18', endAt: '2026-11-22' }, zone, now), false);
  assert.equal(isTaskOverdue({ status: 'open', allDay: true, startAt: '2026-11-18', endAt: '2026-11-20' }, zone, now), true);
  assert.equal(isTaskOverdue({ status: 'open', allDay: true, startAt: '2026-11-19', endAt: null }, zone, now), true);
  assert.equal(isTaskOverdue({ status: 'done', allDay: true, startAt: '2026-11-19', endAt: null }, zone, now), false);
  assert.equal(isTaskOverdue({ status: 'open', allDay: false, startAt: '2026-11-20T01:00:00Z', endAt: '2026-11-20T02:00:00Z' }, zone, now), false);
  assert.equal(isTaskOverdue({ status: 'open', allDay: false, startAt: '2026-11-19T01:00:00Z', endAt: '2026-11-19T02:00:00Z' }, zone, now), true);
});
