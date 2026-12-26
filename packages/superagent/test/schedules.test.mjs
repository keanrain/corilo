import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import {
  PLAYBOOKS,
  buildPlaybookScheduleRequest,
  formatTiming,
} from '../src/host/playbooks.js';
import { SuperagentStore } from '../src/host/store.js';
import { SuperagentRuntime } from '../src/host/runtime.js';
import { registerSuperagentApi } from '../src/host/api.js';

test('creating a playbook or custom schedule cannot put a new Main session in the scheduled project', async t => {
  for (const playbook of [true, false]) {
    const store = new SuperagentStore(':memory:', { defaultCwd: process.cwd() });
    t.after(() => store.close());
    if (!playbook) store.setMasterSessionId('archived');
    const created = [];
    const runtime = new SuperagentRuntime({
      workspaceRegistry: { archivedSessionIds: ['archived'] },
      schedule: { async create(req) { return req; } },
      sessionController: {
        async create({ cwd }) { created.push(cwd); return { sessionId: 'main' }; },
        async resolveAgent(id) { return { agent: { id } }; },
      },
    }, store);
    const result = playbook
      ? await runtime.createPlaybookSchedule({ playbookId: 'daily-briefing', cwd: tmpdir() })
      : await runtime.createSchedule({ title: 'Custom', prompt: 'Review', kind: 'daily', time: '09:00', cwd: tmpdir() });
    assert.deepEqual(created, [process.cwd()]);
    assert.deepEqual(result.target, { kind: 'session', sessionId: 'main' });
    assert.ok(result.prompt.includes('Project cwd: ' + JSON.stringify(tmpdir())));
    assert.match(result.prompt, /superagent_dispatch/);
    // After a deletion the stored ID can outlive the session, including across restart.
    store.setMasterSessionId('deleted');
    runtime.sessionController.resolveAgent = async id => id === 'deleted'
      ? { error: { code: 'session/not-found' } }
      : { agent: { id } };
    const implicit = playbook
      ? await runtime.createPlaybookSchedule({ playbookId: 'daily-briefing' })
      : await runtime.createSchedule({ title: 'Custom', prompt: 'Review', kind: 'daily', time: '09:00' });
    assert.equal(implicit.target.sessionId, 'main');
    assert.deepEqual(created, [process.cwd(), process.cwd()]);
    assert.doesNotMatch(implicit.prompt, /Project cwd:/);
    await assert.rejects(runtime.createPlaybookSchedule({ playbookId: 'daily-briefing', cwd: 'relative' }), /绝对路径/);
  }
});

test('playbooks fix topic-radar weekly schedule and upgrade daily-briefing with Todos & Tutor even with cwd', () => {
  const radar = PLAYBOOKS.find((p) => p.id === 'topic-radar');
  assert.ok(radar);
  assert.equal(radar.defaultKind, 'weekly');
  assert.deepEqual(radar.defaultWeekdays, [1, 4]);

  const radarReq = buildPlaybookScheduleRequest('topic-radar', {
    timeZone: 'Asia/Shanghai',
    topic: 'Rust async',
    masterSessionId: 'sess-master',
  });
  assert.equal(radarReq.timing.kind, 'weekly');
  assert.deepEqual(radarReq.timing.weekly.weekdays, [1, 4]);
  assert.equal(radarReq.timing.weekly.time, '20:00:00');
  assert.match(radarReq.prompt, /\[Playbook:topic-radar\]/);

  // daily-briefing must include Todos AND Tutor guidance regardless of cwd
  for (const cwd of ['', '/tmp/my-repo']) {
    const briefReq = buildPlaybookScheduleRequest('daily-briefing', {
      cwd,
      masterSessionId: 'sess-master',
    });
    assert.match(briefReq.prompt, /\[Playbook:daily-briefing\]/);
    assert.match(briefReq.prompt, /corilo_todos_list/);
    assert.match(briefReq.prompt, /learning_topics_list/);
    assert.match(briefReq.prompt, /learning_summary/);
    assert.match(briefReq.prompt, /主对话/);
  }
});

test('formatTiming formats daily, weekly, every, cron, at, after, and rrule entries', () => {
  assert.equal(formatTiming({ kind: 'daily', time: '09:00:00', timeZone: 'Asia/Shanghai' }), 'Daily 09:00 · Asia/Shanghai');
  assert.equal(
    formatTiming({ kind: 'weekly', time: '20:00:00', weekdays: [1, 4], timeZone: 'UTC' }),
    'Weekly Mon,Thu 20:00 · UTC',
  );
  assert.equal(formatTiming({ kind: 'every', everySeconds: 1800 }), 'Every 30m');
  assert.equal(formatTiming({ kind: 'every', everySeconds: 7200 }), 'Every 2h');
  assert.equal(formatTiming({ kind: 'cron', expression: '0 9 * * 1-5', timeZone: 'Asia/Shanghai' }), 'Cron 0 9 * * 1-5 · Asia/Shanghai');
  assert.equal(formatTiming({ kind: 'at', scheduledAt: '2026-12-20T09:00:00Z' }), 'At 2026-12-20T09:00:00Z');
  assert.equal(
    formatTiming({ kind: 'at', at: { date: '2026-12-20', time: '09:30:00', time_zone: 'Asia/Shanghai' } }),
    'At 2026-12-20 09:30 · Asia/Shanghai',
  );
  assert.equal(formatTiming({ kind: 'after', afterSeconds: 300 }), 'After 5m');
  assert.equal(
    formatTiming({ kind: 'rrule', rrule: 'DTSTART;TZID=UTC:20260101T090000\nRRULE:FREQ=MONTHLY;BYMONTHDAY=1' }),
    'RRULE DTSTART;TZID=UTC:20260101T090000; RRULE:FREQ=MONTHLY;BYMONTHDAY=1',
  );
});

test('full ctx.schedule lifecycle: playbook dedupe, create, update + conflict, history, delete-inactive, and schedule/changed listener', async (t) => {
  const store = new SuperagentStore(':memory:');
  store.setMasterSessionId('sess-master');

  const items = new Map();
  let seq = 0;
  const eventListeners = new Map();

  const fakeSchedule = {
    async create(req) {
      const id = `sched-${++seq}`;
      const entry = {
        id,
        kind: req.timing.kind,
        title: req.title,
        prompt: req.prompt,
        status: 'active',
        updatedAt: `2026-12-16T00:00:0${seq}Z`,
        scheduledAt: '2026-12-17T01:00:00Z',
        time: req.timing.daily?.time || req.timing.weekly?.time || null,
        timeZone: req.timing.daily?.time_zone || req.timing.weekly?.time_zone || req.timing.cron?.time_zone || null,
        weekdays: req.timing.weekly?.weekdays || null,
        expression: req.timing.cron?.expression || null,
        everySeconds: req.timing.every_seconds || null,
        target: req.target || { kind: 'session', sessionId: 'sess-master' },
      };
      items.set(id, entry);
      return entry;
    },
    async catalog() {
      return [...items.values()];
    },
    async edit(req) {
      const existing = items.get(req.id);
      if (!existing) return { id: req.id, code: 'schedule_not_found' };
      if (req.expectedUpdatedAt !== undefined && req.expectedUpdatedAt !== existing.updatedAt) {
        return { id: req.id, code: 'schedule_conflict' };
      }
      if (req.action === 'delete') {
        items.delete(req.id);
        return { id: req.id, deleted: true };
      }
      const next = {
        ...existing,
        ...(req.patch.title !== undefined ? { title: req.patch.title } : {}),
        ...(req.patch.prompt !== undefined ? { prompt: req.patch.prompt } : {}),
        ...(req.patch.active !== undefined ? { status: req.patch.active ? 'active' : 'paused' } : {}),
        updatedAt: `2026-12-16T01:00:0${++seq}Z`,
      };
      if (req.patch.timing) {
        next.kind = req.patch.timing.kind;
        next.time = req.patch.timing.daily?.time || req.patch.timing.weekly?.time || null;
        next.timeZone = req.patch.timing.daily?.time_zone || req.patch.timing.weekly?.time_zone || req.patch.timing.cron?.time_zone || null;
        next.weekdays = req.patch.timing.weekly?.weekdays || null;
        next.expression = req.patch.timing.cron?.expression || null;
        next.everySeconds = req.patch.timing.every_seconds || null;
      }
      items.set(req.id, next);
      return next;
    },
    async history({ id, limit }) {
      if (!items.has(id)) return { id, code: 'schedule_not_found' };
      return {
        id,
        records: [
          {
            messageId: 'msg-1',
            scheduledAt: '2026-12-16T01:00:00Z',
            deliveredAt: '2026-12-16T01:00:02Z',
            targetSessionId: 'sess-master',
            prompt: items.get(id).prompt,
          },
        ].slice(0, limit),
        earlierRecordsUnavailable: false,
        earlierRecordsPruned: false,
        retention: { days: 30, records: 200 },
      };
    },
    async deleteInactive() {
      let deleted = 0;
      for (const [id, entry] of [...items.entries()]) {
        if (entry.status === 'ended') {
          items.delete(id);
          deleted += 1;
        }
      }
      return { deleted };
    },
  };

  const fakeCtx = {
    get(key) {
      if (key === 'schedule') return fakeSchedule;
      return null;
    },
    on(event, fn) {
      if (!eventListeners.has(event)) eventListeners.set(event, new Set());
      eventListeners.get(event).add(fn);
      return () => eventListeners.get(event)?.delete(fn);
    },
    effect: (fn) => fn(),
    connection: {
      fetch: {
        routes: new Map(),
        register(def) {
          this.routes.set(def.path, def);
          return () => this.routes.delete(def.path);
        },
      },
    },
  };

  const runtime = new SuperagentRuntime(fakeCtx, store, { dataRoot: ':memory:', pollIntervalMs: 60_000 });
  runtime.start();
  registerSuperagentApi(fakeCtx, runtime);
  t.after(() => {
    runtime.stop();
    store.close();
  });

  // schedule/changed listener attached and fires
  assert.equal(eventListeners.get('schedule/changed')?.size, 1);
  for (const fn of eventListeners.get('schedule/changed')) fn();
  assert.equal(runtime.scheduleRevision, 1);

  const callRoute = async (name, body = {}) => {
    const route = fakeCtx.connection.fetch.routes.get(`/api/corilo-superagent/${name}`);
    assert.ok(route, `route ${name} must exist`);
    const res = await route.fetch(new Request(`http://localhost/api/corilo-superagent/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    return res.json();
  };

  // 1. Playbook create + dedupe update + enabledScheduleId in overview
  const firstPb = await callRoute('schedules/playbook', { playbookId: 'daily-briefing', time: '08:30', timeZone: 'Asia/Shanghai' });
  assert.equal(firstPb.ok, true);
  assert.equal(items.size, 1);

  const secondPb = await callRoute('schedules/playbook', { playbookId: 'daily-briefing', time: '09:15', timeZone: 'Asia/Shanghai' });
  assert.equal(secondPb.ok, true);
  assert.equal(secondPb.value.id, firstPb.value.id);
  assert.equal(secondPb.value.deduplicated, true);
  assert.equal(secondPb.value.time, '09:15:00');
  assert.equal(items.size, 1, 're-enabling active playbook must update instead of duplicating');

  const ov = await callRoute('overview', {});
  assert.equal(ov.ok, true);
  const dailyPb = ov.value.playbooks.find((p) => p.id === 'daily-briefing');
  assert.equal(dailyPb.enabledScheduleId, firstPb.value.id);
  const weeklyPb = ov.value.playbooks.find((p) => p.id === 'weekly-review');
  assert.equal(weeklyPb.enabledScheduleId, null);
  assert.equal(ov.value.schedules[0].targetKind, 'session');
  assert.ok(ov.value.schedules[0].updatedAt);

  // 2. Custom schedules/create (valid every >= 60s, cron; invalid every < 60s rejected)
  const badEvery = await callRoute('schedules/create', {
    title: 'Too Fast',
    prompt: 'Ping',
    timing: { kind: 'every', every_seconds: 30 },
  });
  assert.equal(badEvery.ok, false);

  const customCreated = await callRoute('schedules/create', {
    title: 'Hourly Ping',
    prompt: 'Check status',
    timing: { kind: 'every', every_seconds: 3600 },
  });
  assert.equal(customCreated.ok, true);
  assert.equal(customCreated.value.everySeconds, 3600);

  // 3. schedules/update with expectedUpdatedAt success + conflict
  const updated = await callRoute('schedules/update', {
    id: customCreated.value.id,
    patch: { title: 'Updated Ping', timing: { kind: 'cron', cron: { expression: '0 * * * *', time_zone: 'UTC' } } },
    expectedUpdatedAt: customCreated.value.updatedAt,
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.value.title, 'Updated Ping');
  assert.equal(updated.value.kind, 'cron');

  const conflict = await callRoute('schedules/update', {
    id: customCreated.value.id,
    patch: { title: 'Stale Write' },
    expectedUpdatedAt: '2020-01-01T00:00:00Z',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error.code, 'superagent/409');

  // 4. schedules/history
  const hist = await callRoute('schedules/history', { id: customCreated.value.id, limit: 5 });
  assert.equal(hist.ok, true);
  assert.equal(hist.value.records.length, 1);
  assert.equal(hist.value.records[0].messageId, 'msg-1');

  // 5. schedules/delete-inactive removes ended entries only
  items.set('sched-ended', {
    id: 'sched-ended',
    kind: 'at',
    title: 'Done Once',
    prompt: 'Old reminder',
    status: 'ended',
    scheduledAt: '2026-01-01T00:00:00Z',
    target: { kind: 'session', sessionId: 'sess-master' },
  });
  const cleaned = await callRoute('schedules/delete-inactive', {});
  assert.equal(cleaned.ok, true);
  assert.equal(cleaned.value.deleted, 1);
  assert.equal(items.has('sched-ended'), false);

  // Stopping runtime removes schedule/changed listener
  runtime.stop();
  assert.equal(eventListeners.get('schedule/changed')?.size, 0);
});

test('parameterized playbooks dedupe by exact (playbookId, title) + target session and propagate catalog/edit errors', async (t) => {
  const store = new SuperagentStore(':memory:');
  store.setMasterSessionId('sess-master');

  const items = new Map();
  let seq = 0;
  let createCalls = 0;
  let failCatalog = false;
  let failEdit = false;

  const fakeSchedule = {
    async create(req) {
      createCalls += 1;
      const id = `sched-${++seq}`;
      const entry = {
        id,
        kind: req.timing.kind,
        title: req.title,
        prompt: req.prompt,
        status: 'active',
        updatedAt: `2026-12-16T00:00:0${seq}Z`,
        time: req.timing.daily?.time || req.timing.weekly?.time || null,
        target: req.target || { kind: 'session', sessionId: 'sess-master' },
      };
      items.set(id, entry);
      return entry;
    },
    async catalog() {
      if (failCatalog) throw new Error('catalog offline');
      return [...items.values()];
    },
    async edit(req) {
      if (failEdit) throw new Error('edit failed');
      const existing = items.get(req.id);
      if (!existing) return { id: req.id, code: 'schedule_not_found' };
      const next = {
        ...existing,
        ...(req.patch.title !== undefined ? { title: req.patch.title } : {}),
        ...(req.patch.prompt !== undefined ? { prompt: req.patch.prompt } : {}),
        time: req.patch.timing?.weekly?.time || req.patch.timing?.daily?.time || existing.time,
        updatedAt: `2026-12-16T01:00:0${++seq}Z`,
      };
      items.set(req.id, next);
      return next;
    },
  };

  const fakeCtx = {
    get: (key) => (key === 'schedule' ? fakeSchedule : null),
  };
  const runtime = new SuperagentRuntime(fakeCtx, store, { dataRoot: ':memory:', pollIntervalMs: 60_000 });
  t.after(() => {
    runtime.stop();
    store.close();
  });

  // Two distinct topics create two distinct topic-radar schedules
  const rust1 = await runtime.createPlaybookSchedule({ playbookId: 'topic-radar', topic: 'Rust async', time: '20:00' });
  const sqlite1 = await runtime.createPlaybookSchedule({ playbookId: 'topic-radar', topic: 'SQLite WAL', time: '21:00' });
  assert.notEqual(rust1.id, sqlite1.id);
  assert.equal(items.size, 2);

  // Re-enabling same topic updates in place instead of creating a third schedule
  const rust2 = await runtime.createPlaybookSchedule({ playbookId: 'topic-radar', topic: 'Rust async', time: '19:30' });
  assert.equal(rust2.id, rust1.id);
  assert.equal(rust2.deduplicated, true);
  assert.equal(rust2.time, '19:30:00');
  assert.equal(items.size, 2);

  // Distinct topics create distinct topic-radar schedules
  const wasm1 = await runtime.createPlaybookSchedule({ playbookId: 'topic-radar', topic: 'WASM', time: '09:30' });
  const ai1 = await runtime.createPlaybookSchedule({ playbookId: 'topic-radar', topic: 'AI Memory', time: '10:00' });
  assert.notEqual(wasm1.id, ai1.id);
  assert.equal(items.size, 4);

  // Catalog failure propagates instead of falling through to duplicate create()
  const beforeCalls = createCalls;
  failCatalog = true;
  await assert.rejects(
    () => runtime.createPlaybookSchedule({ playbookId: 'topic-radar', topic: 'Rust async', time: '19:00' }),
    /读取定时任务目录失败/,
  );
  assert.equal(createCalls, beforeCalls);
  failCatalog = false;

  // Edit failure propagates instead of falling through to duplicate create()
  failEdit = true;
  await assert.rejects(
    () => runtime.createPlaybookSchedule({ playbookId: 'topic-radar', topic: 'Rust async', time: '18:00' }),
    /更新已有定时剧本失败/,
  );
  assert.equal(createCalls, beforeCalls);
});

test('locale: "en" playbook creation uses titleEn and English prompts via buildPlaybookScheduleRequest and schedules/playbook API', async (t) => {
  // 1. Direct buildPlaybookScheduleRequest check across all playbooks
  const briefEn = buildPlaybookScheduleRequest('daily-briefing', {
    locale: 'en',
    masterSessionId: 'sess-master',
  });
  assert.equal(briefEn.title, 'Daily Morning Briefing');
  assert.match(briefEn.prompt, /\[Playbook:daily-briefing\]/);
  assert.match(briefEn.prompt, /morning briefing/i);
  assert.match(briefEn.prompt, /corilo_todos_list/);
  assert.match(briefEn.prompt, /learning_topics_list/);
  assert.doesNotMatch(briefEn.prompt, /[\u4e00-\u9fff]/, 'English daily-briefing prompt must not contain Chinese characters');

  const radarEn = buildPlaybookScheduleRequest('topic-radar', {
    locale: 'en',
    topic: 'WebAssembly GC',
    masterSessionId: 'sess-master',
  });
  assert.equal(radarEn.title, 'Topic Research Radar · WebAssembly GC');
  assert.match(radarEn.prompt, /\[Playbook:topic-radar\]/);
  assert.match(radarEn.prompt, /WebAssembly GC/);
  assert.doesNotMatch(radarEn.prompt, /[\u4e00-\u9fff]/, 'English topic-radar prompt must not contain Chinese characters');

  const weeklyEn = buildPlaybookScheduleRequest('weekly-review', {
    locale: 'en',
    masterSessionId: 'sess-master',
  });
  assert.equal(weeklyEn.title, 'Weekly Review & Digest');
  assert.doesNotMatch(weeklyEn.prompt, /[\u4e00-\u9fff]/);

  // formatTiming supports zh locale while preserving default en output
  assert.equal(formatTiming({ kind: 'daily', time: '09:00:00', timeZone: 'Asia/Shanghai' }, 'zh'), '每天 09:00 · Asia/Shanghai');
  assert.equal(formatTiming({ kind: 'weekly', time: '20:00:00', weekdays: [1, 4], timeZone: 'UTC' }, 'zh'), '每周 周一、周四 20:00 · UTC');
  assert.equal(formatTiming({ kind: 'every', everySeconds: 1800 }, 'zh'), '每 30 分钟');

  // 2. End-to-end schedules/playbook API route accepts locale: "en"
  const store = new SuperagentStore(':memory:');
  store.setMasterSessionId('sess-master');
  const createdRequests = [];
  const fakeSchedule = {
    async catalog() { return []; },
    async create(req) {
      createdRequests.push(req);
      return {
        id: 'sched-en-1',
        kind: req.timing.kind,
        title: req.title,
        prompt: req.prompt,
        status: 'active',
        time: req.timing.daily?.time || req.timing.weekly?.time || null,
        target: req.target,
      };
    },
  };
  const fakeCtx = {
    get: (key) => (key === 'schedule' ? fakeSchedule : null),
    effect: (fn) => fn(),
    connection: {
      fetch: {
        routes: new Map(),
        register(def) {
          this.routes.set(def.path, def);
          return () => this.routes.delete(def.path);
        },
      },
    },
  };
  const runtime = new SuperagentRuntime(fakeCtx, store, { dataRoot: ':memory:', pollIntervalMs: 60_000 });
  registerSuperagentApi(fakeCtx, runtime);
  t.after(() => {
    runtime.stop();
    store.close();
  });

  const route = fakeCtx.connection.fetch.routes.get('/api/corilo-superagent/schedules/playbook');
  const res = await route.fetch(new Request('http://localhost/api/corilo-superagent/schedules/playbook', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      playbookId: 'daily-briefing',
      timeZone: 'America/New_York',
      time: '08:00',
      locale: 'en',
    }),
  }));
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.value.title, 'Daily Morning Briefing');
  assert.equal(createdRequests.length, 1);
  assert.equal(createdRequests[0].title, 'Daily Morning Briefing');
  assert.doesNotMatch(createdRequests[0].prompt, /[\u4e00-\u9fff]/);
});
