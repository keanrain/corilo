import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ScheduleService } from '../schedule-service.mjs';

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'corilo-todos-store-'));
  t.after(async () => { store.close(); await fs.rm(base, { recursive: true, force: true }); });
  const root = path.join(base, 'data');
  const store = await ScheduleService.open(root);
  return { base, root, store };
}
test('private database roots reject links, sidecar links, overlap and unknown formats without changing data', async t => {
  const { base, root, store } = await fixture(t);
  await store.createTask({ title: '个人待办' }); store.close();
  await assert.rejects(ScheduleService.open(root, { notesRoot: root }), { status: 400 });
  await assert.rejects(ScheduleService.open(path.join(root, 'nested'), { notesRoot: root }), { status: 400 });
  const alias = path.join(base, 'alias'); await fs.symlink(root, alias);
  await assert.rejects(ScheduleService.open(alias), { status: 400 });
  const victim = path.join(base, 'victim'); await fs.writeFile(victim, 'outside remains');
  await fs.symlink(victim, path.join(root, 'todos.sqlite-wal'));
  await assert.rejects(ScheduleService.open(root), { status: 400 });
  assert.equal(await fs.readFile(victim, 'utf8'), 'outside remains');
  await fs.unlink(path.join(root, 'todos.sqlite-wal'));
  await fs.link(path.join(root, 'todos.sqlite'), path.join(base, 'hard.sqlite'));
  await assert.rejects(ScheduleService.open(root), { status: 400 });
  await fs.unlink(path.join(base, 'hard.sqlite'));
  const db = new DatabaseSync(path.join(root, 'todos.sqlite')); db.exec('PRAGMA user_version=99'); db.close();
  const original = await fs.readFile(path.join(root, 'todos.sqlite'));
  await assert.rejects(ScheduleService.open(root), { status: 400 });
  assert.deepEqual(await fs.readFile(path.join(root, 'todos.sqlite')), original);
});

test('an in-place database identity switch blocks an old service before writing', async t => {
  const { root, store } = await fixture(t);
  const task = await store.createTask({ title: '个人待办' });
  const external = new DatabaseSync(path.join(root, 'todos.sqlite'));
  external.prepare('UPDATE metadata SET identity=? WHERE id=1').run(randomUUID()); external.close();
  await assert.rejects(store.updateTask(task.id, { title: 'cannot write switched database' }), { status: 503 });
});
