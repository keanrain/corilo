import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { access, link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize, inspect } from '../corilo.mjs';
import { configured, environment } from '../instance.mjs';
import { dataCommand } from '../data.mjs';
import { exclusive, tree } from '../snapshot.mjs';
import { SQLiteStore } from '../../plugins/todos/sqlite-store.mjs';
import { SuperagentStore } from '../../packages/superagent/src/host/store.js';
import { topicSchema } from '../../packages/learn-anything/src/host/topic-schema.js';
import * as store from '../../packages/learn-anything/src/host/store.js';

async function fixture(t, legacy = false) {
  const base = await mkdtemp(join(tmpdir(), 'corilo-data-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'instance');
  const { config } = await initialize(root);
  if (legacy) {
    const patch = JSON.parse(await readFile(config));
    patch[0].insert[1].config.root = join(root, 'todos');
    await writeFile(config, JSON.stringify(patch));
  }
  const paths = await configured(root);
  const run = (cmd, ...args) => dataCommand([cmd, '--directory', root, ...args]);
  return { run, paths, base, root, backup: join(base, 'backup') };
}

test('new instances isolate the stores and an offline snapshot verifies every byte before restore', async t => {
  const { paths, run, base, root, backup } = await fixture(t);
  assert.equal(environment(paths).CORILO_INSTANCE_ROOT, root);
  assert.equal((await run('status')).layout, 'unified');
  await mkdir(paths.notes);
  await writeFile(join(paths.notes, 'test.md'), 'example');
  const todo = await SQLiteStore.openDatabase(paths.todos, { notesRoot: paths.notes });
  todo.close();
  const checked = await run('check');
  assert.equal(checked.stores.todos.path, join(root, 'data/todos/todos.sqlite'));
  const original = await tree(root);
  await exclusive(root, () => assert.rejects(run('backup', '--output', backup), /busy/));
  await assert.rejects(run('backup', '--output', join(root, 'copy')), /overlap/);
  await run('backup', '--output', backup);
  assert.deepEqual(await tree(root), original);
  await assert.rejects(run('backup', '--output', backup), /exists/);
  const target = join(base, 'recovered');
  const restore = (...args) => dataCommand(['restore', '--from', backup, '--directory', target, ...args]);
  assert.equal((await restore()).preview, true);
  await assert.rejects(access(target));
  await restore('--plugin', 'notes', '--apply');
  assert.equal(await readFile(join(target, 'notes/test.md'), 'utf8'), 'example');
  await assert.rejects(access(join(target, 'data/todos')));
  await assert.rejects(restore('--apply'), /exists/);
  await rename(target, join(base, 'partial'));
  await restore('--apply');
  assert.deepEqual(await tree(target), original);
  await rename(target, join(base, 'full'));
  await writeFile(join(backup, 'instance/notes/test.md'), 'tampered');
  await assert.rejects(restore('--apply'), /mismatch/);
  await assert.rejects(access(target));
});

test('SuperAgent extraction includes task files, rejects links and leaves main documents out', async t => {
  const { paths, run, base, backup } = await fixture(t);
  const db = new SuperagentStore(join(paths.superagent, 'superagent.sqlite'));
  const task = db.createTask({ title: 'Test', brief: 'Verify snapshot' }, { tasksDir: join(paths.assistant, 'tasks') });
  db.close();
  await mkdir(task.cwd, { recursive: true });
  await mkdir(paths.workspace);
  const file = join(task.cwd, 'report.md');
  const linkPath = join(task.cwd, 'link');
  await writeFile(file, 'worker');
  await writeFile(join(paths.workspace, 'report.md'), 'main');
  for (const make of [symlink, link]) {
    await make(file, linkPath);
    await assert.rejects(run('backup', '--output', backup), /link/);
    await assert.rejects(access(backup));
    await rm(linkPath);
  }
  await run('backup', '--output', backup);
  const target = join(base, 'extracted');
  await dataCommand(['restore', '--from', backup, '--directory', target, '--plugin', 'superagent', '--apply']);
  assert.equal(await readFile(join(target, 'assistant/tasks', task.id, 'report.md'), 'utf8'), 'worker');
  await assert.rejects(access(join(target, 'workspace')));
  const copy = new DatabaseSync(join(target, 'data/superagent/superagent.sqlite'), { readOnly: true });
  try {
    assert.equal(copy.prepare('SELECT cwd FROM tasks WHERE id = ?').get(task.id).cwd, task.cwd);
  } finally { copy.close(); }
});

test('explicit migration preserves workspace paths, sessions, plugin identity and an exact rollback copy', async t => {
  const { paths, run, root, base, backup } = await fixture(t, true);
  assert.equal(environment(paths).CORILO_INSTANCE_ROOT, undefined);
  const external = join(base, 'old-superagent');
  const sa = new SuperagentStore(join(external, 'superagent.db'));
  sa.setMasterSessionId('main-1');
  sa.close();
  await writeFile(join(external, 'memory.md'), 'keep');
  const saBefore = await tree(external);
  const todo = await SQLiteStore.openDatabase(paths.todos, { notesRoot: paths.notes });
  const identity = todo.identity;
  todo.close();
  const id = randomUUID(), cwd = join(paths.learning, id);
  await mkdir(join(cwd, '.learn/materials'), { recursive: true });
  await writeFile(join(cwd, '.learn/materials/fixture'), 'material');
  await store.writeJson(store.paths(cwd).course, { goal: 'SQL' });
  const registry = new DatabaseSync(join(paths.learning, 'topics.sqlite'));
  registry.exec(topicSchema);
  registry.prepare("INSERT INTO topics VALUES (?, 'SQL', 'sql', ?, 'tutor')").run(id, cwd);
  registry.close();
  await mkdir(paths.harness, { recursive: true });
  await writeFile(join(paths.harness, 'test'), 'synthetic session');
  const before = await tree(root);
  const migrate = (...args) => run('migrate', '--superagent-root', external, ...args);
  assert.equal((await migrate('--preview')).preview, true);
  await assert.rejects(migrate('--preview', '--apply'), /either/);
  await assert.rejects(migrate('--apply'), /backup/);
  assert.deepEqual(await tree(root), before);
  assert.equal((await migrate('--output', backup, '--apply')).topics, 1);
  assert.deepEqual(await tree(join(backup, 'instance')), before);
  assert.deepEqual(await tree(external), saBefore);
  const next = await inspect(root);
  assert.equal(next.unified, true);
  assert.equal((await run('check')).initialized, 1);
  const restored = await SQLiteStore.openDatabase(next.todos, { notesRoot: paths.notes });
  assert.equal(restored.identity, identity);
  restored.close();
  const reopened = new SuperagentStore(join(next.superagent, 'superagent.sqlite'));
  assert.equal(reopened.getMasterSessionId(), 'main-1');
  reopened.close();
  assert.equal(await readFile(join(next.assistant, 'memory.md'), 'utf8'), 'keep');
  assert.equal(await readFile(join(next.harness, 'test'), 'utf8'), 'synthetic session');
  assert.equal(await readFile(join(cwd, '.learn/materials/fixture'), 'utf8'), 'material');
  await assert.rejects(access(join(cwd, '.learn/learner.sqlite')));
  assert.throws(() => store.paths(cwd), /original Corilo/);
  const previous = process.env.CORILO_INSTANCE_ROOT;
  try {
    process.env.CORILO_INSTANCE_ROOT = root;
    assert.equal((await store.requireCourse(cwd)).goal, 'SQL');
    await store.writeJson(store.paths(cwd).course, { goal: 'New' });
    assert.equal((await store.requireCourse(cwd)).goal, 'New');
  } finally {
    if (previous === undefined) delete process.env.CORILO_INSTANCE_ROOT;
    else process.env.CORILO_INSTANCE_ROOT = previous;
  }
  await assert.rejects(run('migrate'), /already/);
  await rename(root, join(base, 'new'));
  await run('restore', '--from', backup, '--apply');
  assert.deepEqual(await tree(root), before);
  assert.equal((await run('check')).layout, 'legacy');
});

test('invalid databases and links fail closed without publishing a copy', async t => {
  const { paths, run, root, base, backup } = await fixture(t, true);
  await mkdir(paths.todos);
  const file = join(paths.todos, 'todos.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA user_version=2');
  db.close();
  await assert.rejects(run('migrate', '--apply', '--output', backup), /Planner v3/);
  await assert.rejects(access(backup));
  await rename(file, join(base, 'old-db'));
  await symlink(base, join(root, 'link'));
  await assert.rejects(run('backup', '--output', backup), /link/);
  await rm(join(root, 'link'));
  await link(join(base, 'old-db'), file);
  await assert.rejects(run('check'), /Unsafe/);
  await assert.rejects(access(backup));
});

test('offline inspection includes uncheckpointed WAL data and never creates a second store', async t => {
  const { paths, run, root, base, backup } = await fixture(t);
  const file = join(paths.superagent, 'superagent.sqlite');
  const live = new SuperagentStore(file);
  t.after(() => live.close());
  live.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  live.updateSettings({ memoryPath: join(base, 'external.md') });
  const before = await tree(root);
  await assert.rejects(run('check'), /External SuperAgent memory/);
  await assert.rejects(run('backup', '--output', backup), /External SuperAgent memory/);
  assert.deepEqual(await tree(root), before);
  await assert.rejects(access(backup));
  await mkdir(paths.legacyTodos);
  await writeFile(join(paths.legacyTodos, 'todos.sqlite'), '');
  await assert.rejects(inspect(root), /Conflicting Todos/);
  await assert.rejects(access(paths.todos));
});

test('migration preview rejects orphaned stores and external worktrees without modifying source files', async t => {
  const { paths, run, base, root, backup } = await fixture(t, true);
  const external = join(base, 'old');
  new SuperagentStore(join(external, 'superagent.db')).close();
  await mkdir(join(external, 'worktrees'));
  const before = await tree(root);
  await assert.rejects(run('migrate', '--superagent-root', external, '--preview'), /worktrees/);
  assert.deepEqual(await tree(root), before);
  await mkdir(paths.learning);
  await writeFile(join(paths.learning, 'topics.sqlite-wal'), 'lost database');
  await assert.rejects(run('migrate', '--apply', '--output', backup), /orphan/);
  await assert.rejects(access(backup));
  await assert.rejects(access(paths.data));
});
