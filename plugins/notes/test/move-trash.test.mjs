import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NotesStore } from '../storage.mjs';
import { WorkspaceStore } from '../workspace-store.mjs';

const status = value => error => error.status === value;

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'corilo-move-trash-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'notes');
  const store = await NotesStore.open(root);
  const workspace = await WorkspaceStore.open(store);
  return { base, root, store, workspace };
}

test('move relocates notes across directories, creates target folders, preserves exact bytes, and blocks overwrites/traversal/links', async t => {
  const { base, root, store } = await fixture(t);
  const body = '\uFEFF收件箱内容\r\n  保持原样  \n';
  const saved = await store.save({ path: 'inbox/idea.md', text: body, expected: null });
  const existing = await store.save({ path: 'archive/taken.md', text: '不可覆盖', expected: null });

  await assert.rejects(store.move({ path: saved.path, to: existing.path, expected: saved.version }), status(409));
  await assert.rejects(store.move({ path: saved.path, to: 'archive/new.md', expected: '0'.repeat(64) }), status(409));
  await assert.rejects(store.move({ path: saved.path, to: saved.path, expected: saved.version }), status(400));
  await assert.rejects(store.move({ path: saved.path, to: '../escape.md', expected: saved.version }), status(400));

  const outside = path.join(base, 'outside');
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(root, 'linked-dir'));
  await assert.rejects(store.move({ path: saved.path, to: 'linked-dir/escape.md', expected: saved.version }), status(400));

  const hardLink = path.join(root, 'inbox/hardlink.md');
  await fs.link(path.join(root, saved.path), hardLink);
  await assert.rejects(store.move({ path: 'inbox/hardlink.md', to: 'archive/nope.md', expected: saved.version }), status(400));
  await fs.unlink(hardLink);

  const moved = await store.move({ path: saved.path, to: 'wiki/2026/idea.md', expected: saved.version });
  assert.equal(moved.path, 'wiki/2026/idea.md');
  assert.equal(moved.previousPath, saved.path);
  assert.equal(moved.version, saved.version);
  assert.equal(await fs.readFile(path.join(root, moved.path), 'utf8'), body);
  await assert.rejects(fs.access(path.join(root, saved.path)), error => error.code === 'ENOENT');
  assert.equal((await store.read(existing.path)).text, '不可覆盖');
});

test('softTrash saves a recoverable copy under .corilo-trash/, hides it from listings/search, and enforces version and symlink checks', async t => {
  const { root, store, workspace } = await fixture(t);
  const body = '待清理收件箱条目\n独特关键词TrashMarker\n';
  const saved = await store.save({ path: 'inbox/processed.md', text: body, expected: null });

  await assert.rejects(store.softTrash({ path: saved.path, expected: '0'.repeat(64) }), status(409));
  assert.equal((await store.read(saved.path)).text, body);

  const trashed = await store.softTrash({ path: saved.path, expected: saved.version });
  assert.equal(trashed.path, saved.path);
  assert.equal(trashed.version, saved.version);
  assert.ok(trashed.trashPath.startsWith('.corilo-trash/'));
  await assert.rejects(store.read(saved.path), status(404));

  assert.equal(await fs.readFile(path.join(root, trashed.trashPath), 'utf8'), body);
  const meta = JSON.parse(await fs.readFile(path.join(root, '.corilo-trash', trashed.id, 'meta.json'), 'utf8'));
  assert.equal(meta.path, saved.path);
  assert.equal(meta.version, saved.version);

  // Hidden from NotesStore list/browse/search and WorkspaceStore list
  assert.deepEqual((await store.list()).items, []);
  assert.deepEqual((await store.browse()).items, []);
  assert.deepEqual((await store.search({ query: 'TrashMarker' })).items, []);
  assert.deepEqual((await workspace.list('')).map(entry => entry.name), ['inbox']);
  assert.deepEqual(await workspace.list('inbox'), []);

  // Reject symlinked .corilo-trash directory
  const second = await store.save({ path: 'inbox/other.md', text: 'x', expected: null });
  await fs.rm(path.join(root, '.corilo-trash'), { recursive: true, force: true });
  const target = path.join(path.dirname(root), 'trash-target');
  await fs.mkdir(target);
  await fs.symlink(target, path.join(root, '.corilo-trash'));
  await assert.rejects(store.softTrash({ path: second.path, expected: second.version }), status(400));
  assert.equal((await store.read(second.path)).text, 'x');
});
