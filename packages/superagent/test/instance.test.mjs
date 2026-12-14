import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, mkdir, writeFile, symlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { storagePaths } from '../src/host/index.js';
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
