import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Tools from '@deepseek-ai/dsh-tools';
import { SessionDataService } from '@deepseek-ai/dsh-session-data';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import { NativeToolRegistry, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline';
import * as todos from '../index.mjs';
import { startReminders } from '../reminders.mjs';
import { ScheduleService } from '../schedule-service.mjs';

test('published Cordis pipeline manages Planner v3 without a mode flag and unloads cleanly', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-todos-pipeline-'));
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.use(SessionDataService);
  await ctx.use(SessionProjections);
  await ctx.use(SystemPrompt); await ctx.use(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const fiber = await ctx.use(todos, { root });
  assert.equal(ctx.tools.getAll().length, 13);
  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  let callId = 0;
  const call = async (name, args, signal = new AbortController().signal) => {
    const prepared = await pipeline.prepare({ callId: String(++callId), name, arguments: args, signal });
    return pipeline.complete(prepared.exec, prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared);
  };
  const args = { title: '个人事项：读文章', body: '明天自己处理' };
  const created = await call('corilo_todos_create', args);
  assert.equal(created.isError, false, JSON.stringify(created));
  assert.equal(created.value.status, 'open');
  assert.ok(ctx.tools.get('corilo_calendar_list'));
  assert.equal((await call('corilo_todos_list', { view: 'all', timeZone: 'UTC' })).value.items.length, 1);
  const read = (await call('corilo_todos_read', { id: created.value.id })).value;
  assert.equal(Object.hasOwn(read, 'notePath'), false);
  const complete = { id: read.id, patch: { status: 'done' } };
  const done = await call('corilo_todos_update', complete);
  assert.equal(done.isError, false, JSON.stringify(done));
  assert.equal(done.value.status, 'done');
  assert.equal((await call('corilo_todos_read', { id: 123 })).isError, true);
  assert.equal((await call('corilo_todos_update', { ...complete, patch: { reminders: true } })).isError, true);
  const cancelled = await call('corilo_todos_update', { id: read.id, patch: { status: 'cancelled' } });
  assert.equal(cancelled.isError, true);
  const linked = await call('corilo_todos_update', { id: read.id, patch: { notePath: 'old.md' } });
  assert.equal(linked.isError, true);
  const exported = await call('corilo_todos_export', {});
  assert.equal(exported.value.format, 3);
  assert.equal(exported.value.tasks[0].status, 'done');
  const abort = new AbortController(); abort.abort();
  assert.equal((await call('corilo_todos_create', { title: '已取消调用' }, abort.signal)).isError, true);
  await fiber.dispose();
  assert.equal(ctx.tools.getAll().length, 0);
  assert.equal((await call('corilo_todos_list', {})).isError, true);
  // Unload releases SQLite; a fresh service can read the committed records.
  const reopened = await ScheduleService.open(root);
  try { assert.equal((await reopened.readTask(read.id)).status, 'done'); }
  finally { await reopened.close(); }
});

test('Cordis unload waits for a reminder scan before closing the store', async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const check = Promise.withResolvers();
  const events = [];
  let capturedSignal;
  const store = {
    check: () => check.promise,
    transaction() { events.push('scan'); },
  };
  const plugin = await ctx.use(scope => {
    scope.effect(() => {
      capturedSignal = scope.fiber.signal;
      const stop = startReminders(store, scope.fiber);
      return () => { stop(); events.push('close'); };
    });
  });
  const unloading = plugin.dispose();
  assert.equal(capturedSignal.aborted, true, 'fiber.signal aborts synchronously when unloading starts');
  assert.equal(plugin.isLive, false, 'fiber.isLive becomes false when unloading starts');
  await Promise.resolve();
  assert.deepEqual(events, []);
  check.resolve();
  await unloading;
  assert.deepEqual(events, ['scan', 'close']);
});
