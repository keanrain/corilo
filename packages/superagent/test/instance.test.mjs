import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, mkdir, writeFile, symlink, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { storagePaths } from '../src/host/index.js';
import { SuperagentRuntime } from '../src/host/runtime.js';
import { SuperagentStore } from '../src/host/store.js';

test('explicit standalone roots remain independent and managed roots cannot reopen as legacy stores', async t => {
  const root = await mkdtemp(join(tmpdir(), 'superagent-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(storagePaths({}, null).dbPath, join(homedir(), '.dsh/corilo-superagent/superagent.db'));
  assert.equal(storagePaths({ root: ':memory:' }, root).dbPath, ':memory:');
  assert.equal(storagePaths({ root: join(root, 'custom') }, root).dbPath, join(root, 'custom/superagent.db'));
  const { dataRoot, dbPath } = storagePaths({}, root);
  assert.equal(dataRoot, join(root, 'assistant'));
  assert.equal(dbPath, join(root, 'data/superagent/superagent.sqlite'));
  const store = new SuperagentStore(dbPath);
  store.setMasterSessionId('previous');
  store.close();
  assert.throws(() => storagePaths({ root: join(root, 'data/superagent') }, root), /original/);
  const opened = new SuperagentStore(storagePaths({}, root).dbPath);
  assert.equal(opened.getMasterSessionId(), 'previous');
  opened.close();
  await writeFile(join(root, 'data/superagent/superagent.db'), '');
  assert.throws(() => storagePaths({}, root), /migration/);
});

test('managed database paths reject unsafe directories and unpaired SQLite sidecars', async t => {
  const base = await mkdtemp(join(tmpdir(), 'superagent-layout-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const instance = join(base, 'instance');
  await mkdir(instance);
  assert.throws(() => storagePaths({}, 'relative'), /Invalid/);
  await symlink(base, join(instance, 'data'));
  assert.throws(() => storagePaths({}, instance), /Unsafe/);
  const db = join(base, 'orphan.sqlite');
  await writeFile(db + '-wal', '');
  assert.throws(() => new SuperagentStore(db), /orphan/);
});

test('managed Main creates its workspace on first use, preserving existing bindings', async t => {
  const root = await mkdtemp(join(tmpdir(), 'superagent-main-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths({}, root);
  assert.equal(paths.workspaceRoot, join(root, 'workspace'));
  const store = new SuperagentStore(paths.dbPath);
  t.after(() => store.close());
  const created = [];
  const runtime = new SuperagentRuntime({
    sessionController: {
      async create({ cwd }) { created.push(cwd); return { sessionId: 'main' }; },
      async resolveAgent(id) { return { agent: { id } }; },
    },
  }, store, paths);
  assert.equal((await runtime.getOverview()).mainCwdFallback, paths.workspaceRoot);
  await assert.rejects(stat(paths.workspaceRoot), { code: 'ENOENT' });
  await Promise.all([runtime.ensureMasterSession(), runtime.ensureMasterSession()]);
  assert.equal((await stat(paths.workspaceRoot)).isDirectory(), true);
  await runtime.ensureMasterSession({ cwd: tmpdir() });
  assert.deepEqual(created, [paths.workspaceRoot]);
  assert.equal(store.getSettings().defaultCwd, '');
});

test('Main validates workspaces at startup and again before first use', async t => {
  const root = await mkdtemp(join(tmpdir(), 'superagent-main-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths({}, root);
  const store = new SuperagentStore(':memory:');
  t.after(() => store.close());
  const runtime = new SuperagentRuntime({}, store, paths);
  await symlink(root, paths.workspaceRoot);
  assert.throws(() => storagePaths({}, root), /Unsafe/);
  assert.throws(() => runtime.prepareMainCwd(), { status: 400 });
  const missing = join(root, 'missing');
  assert.throws(() => runtime.prepareMainCwd(missing), { status: 400 });
  await assert.rejects(stat(missing), { code: 'ENOENT' });
  assert.throws(() => runtime.prepareMainCwd('relative'), { status: 400 });
  const standalone = new SuperagentRuntime({}, store, storagePaths({ root: ':memory:' }, root));
  assert.equal(standalone.prepareMainCwd(), process.cwd());
});

test('only user overrides survive config changes, and clearing them restores the live default', async t => {
  const root = await mkdtemp(join(tmpdir(), 'superagent-main-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths({}, root);
  const project = join(root, 'project');
  await mkdir(project);
  const initial = new SuperagentStore(paths.dbPath, { defaultCwd: project });
  assert.equal(initial.getDefaultCwd(), project);
  assert.equal(initial.updateSettings({ maxConcurrent: 2 }).defaultCwd, '');
  initial.close();
  const changed = new SuperagentStore(paths.dbPath, { defaultCwd: tmpdir() });
  assert.equal(changed.getDefaultCwd(), tmpdir());
  changed.updateSettings({ defaultCwd: project });
  changed.close();
  const reopened = new SuperagentStore(paths.dbPath);
  t.after(() => reopened.close());
  const runtime = new SuperagentRuntime({}, reopened, paths);
  assert.equal(runtime.prepareMainCwd(tmpdir()), tmpdir());
  assert.equal(runtime.prepareMainCwd(), project);
  reopened.updateSettings({ defaultCwd: '' });
  assert.equal(runtime.prepareMainCwd(), paths.workspaceRoot);
});
