import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_DIFF_BYTES,
  createGitWorktree,
  getWorktreeDiff,
  mergeWorktree,
  removeWorktree,
  truncateUtf8Bytes,
} from '../src/host/git-ops.js';

function initRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'corilo-sa-git-'));
  const repo = join(root, 'repo');
  const wtBase = join(root, 'worktrees');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
  writeFileSync(join(repo, 'app.txt'), 'line1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, 'commit', '-m', 'init'], { stdio: 'ignore' });

  return { root, repo, wtBase };
}

test('git-ops creates isolated worktree, computes diff, merges cleanly, and removes worktree + branch', async (t) => {
  const { repo, wtBase } = initRepo(t);
  const task = { id: 'sa-git01', cwd: repo };

  const created = await createGitWorktree(repo, task.id, wtBase);
  assert.equal(created.worktreeBranch, 'superagent/sa-git01');
  assert.ok(existsSync(created.worktreePath));

  task.worktreePath = created.worktreePath;
  task.worktreeBranch = created.worktreeBranch;

  // Uncommitted change appears in dirty diff
  writeFileSync(join(created.worktreePath, 'app.txt'), 'line1\nline2\n');
  const dirtyDiff = await getWorktreeDiff(task);
  assert.equal(dirtyDiff.dirty, true);
  assert.equal(dirtyDiff.aheadCount, 0);
  assert.match(dirtyDiff.diff, /\+line2/);

  // Merging with dirty worktree is rejected
  await assert.rejects(() => mergeWorktree(task), { status: 409 });

  // Commit in worktree -> clean diff + clean merge into main
  execFileSync('git', ['-C', created.worktreePath, 'add', 'app.txt']);
  execFileSync('git', ['-C', created.worktreePath, 'commit', '-m', 'add line2'], { stdio: 'ignore' });

  const cleanDiff = await getWorktreeDiff(task);
  assert.equal(cleanDiff.dirty, false);
  assert.equal(cleanDiff.aheadCount, 1);
  assert.equal(cleanDiff.baseBranch, 'main');
  assert.match(cleanDiff.stat, /app\.txt/);
  assert.match(cleanDiff.diff, /\+line2/);

  const merged = await mergeWorktree(task);
  assert.equal(merged.merged, true);
  assert.equal(merged.targetBranch, 'main');
  assert.equal(readFileSync(join(repo, 'app.txt'), 'utf8'), 'line1\nline2\n');

  const removed = await removeWorktree(task, { deleteBranch: true });
  assert.equal(removed.cleaned, true);
  assert.equal(removed.branchDeleted, true);
  assert.equal(existsSync(created.worktreePath), false);
});

test('git-ops aborts conflicting merge cleanly without leaving repo in merge state', async (t) => {
  const { repo, wtBase } = initRepo(t);
  const task = { id: 'sa-conflict', cwd: repo };
  const created = await createGitWorktree(repo, task.id, wtBase);
  task.worktreePath = created.worktreePath;
  task.worktreeBranch = created.worktreeBranch;

  // Conflicting edit on both main and worktree branch
  writeFileSync(join(repo, 'app.txt'), 'main-version\n');
  execFileSync('git', ['-C', repo, 'commit', '-am', 'main edit'], { stdio: 'ignore' });

  writeFileSync(join(created.worktreePath, 'app.txt'), 'worker-version\n');
  execFileSync('git', ['-C', created.worktreePath, 'commit', '-am', 'worker edit'], { stdio: 'ignore' });

  await assert.rejects(() => mergeWorktree(task), { status: 409 });

  // Verify main repo was aborted cleanly
  const statusAfter = execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' });
  assert.equal(statusAfter.trim(), '');
});

test('truncateUtf8Bytes slices strictly on valid UTF-8 and surrogate-pair boundaries', () => {
  const sample = 'aé中文🚀测试🎉end';
  const totalBytes = Buffer.byteLength(sample, 'utf8');
  for (let limit = 0; limit <= totalBytes + 2; limit += 1) {
    const out = truncateUtf8Bytes(sample, limit);
    assert.ok(Buffer.byteLength(out, 'utf8') <= limit, `byte length exceeded for limit=${limit}`);
    assert.equal(out.includes('\uFFFD'), false, `unexpected U+FFFD at limit=${limit}`);
    assert.equal(out.isWellFormed(), true, `lone surrogate at limit=${limit}`);
    assert.ok(sample.startsWith(out), `truncated output must be a strict prefix at limit=${limit}`);
  }
});

test('getWorktreeDiff includes untracked files (unicode/spaces, binary, >128KB) and truncates Chinese/emoji without U+FFFD', async (t) => {
  const { repo, wtBase } = initRepo(t);
  const task = { id: 'sa-untracked', cwd: repo };
  const created = await createGitWorktree(repo, task.id, wtBase);
  task.worktreePath = created.worktreePath;
  task.worktreeBranch = created.worktreeBranch;

  // Worktree with ONLY untracked files: unicode+spaces text, binary with NUL, and >128KB text
  const unicodeName = '笔记 space 🚀.md';
  writeFileSync(join(created.worktreePath, unicodeName), '# 标题\n内容行 🎉\n', 'utf8');
  writeFileSync(join(created.worktreePath, 'blob.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  writeFileSync(join(created.worktreePath, 'oversized.txt'), 'x'.repeat(140_000), 'utf8');

  const diffRes = await getWorktreeDiff(task);
  assert.equal(diffRes.dirty, true);
  assert.deepEqual([...diffRes.untrackedFiles].sort(), ['blob.bin', 'oversized.txt', unicodeName].sort());
  assert.match(diffRes.stat, /笔记 space 🚀\.md/);
  assert.match(diffRes.stat, /blob\.bin/);
  assert.match(diffRes.stat, /oversized\.txt/);
  assert.match(diffRes.diff, /diff --git a\/笔记 space 🚀\.md b\/笔记 space 🚀\.md/);
  assert.match(diffRes.diff, /\+# 标题/);
  assert.match(diffRes.diff, /\+内容行 🎉/);
  assert.match(diffRes.diff, /Binary files \/dev\/null and b\/blob\.bin differ/);
  assert.match(diffRes.diff, /Untracked file skipped/);
  assert.equal(diffRes.diff.includes('\uFFFD'), false);

  // Now create a >64KB Chinese + emoji tracked change to verify UTF-8 safe truncation at MAX_DIFF_BYTES
  const repeated = '中文测试内容🚀✨\n'.repeat(6000);
  assert.ok(Buffer.byteLength(repeated, 'utf8') > MAX_DIFF_BYTES);
  writeFileSync(join(created.worktreePath, 'app.txt'), repeated, 'utf8');

  const bigDiff = await getWorktreeDiff(task);
  assert.equal(bigDiff.truncated, true);
  assert.ok(Buffer.byteLength(bigDiff.diff, 'utf8') <= MAX_DIFF_BYTES);
  assert.equal(bigDiff.diff.includes('\uFFFD'), false, 'truncated diff must never contain U+FFFD');
  assert.equal(bigDiff.diff.isWellFormed(), true, 'truncated diff must not contain lone surrogates');
});

test('getWorktreeDiff returns structured files array for modified, added, deleted, untracked, binary, and CJK UTF-8 bounded content', async (t) => {
  const { repo, wtBase } = initRepo(t);
  writeFileSync(join(repo, 'remove-me.txt'), 'bye\n', 'utf8');
  execFileSync('git', ['-C', repo, 'add', 'remove-me.txt']);
  execFileSync('git', ['-C', repo, 'commit', '-m', 'add remove-me'], { stdio: 'ignore' });

  const task = { id: 'sa-files01', cwd: repo };
  const created = await createGitWorktree(repo, task.id, wtBase);
  task.worktreePath = created.worktreePath;
  task.worktreeBranch = created.worktreeBranch;

  // Modified tracked file
  writeFileSync(join(created.worktreePath, 'app.txt'), 'line1\n中文修改🚀\n', 'utf8');
  // Added tracked file (committed)
  writeFileSync(join(created.worktreePath, 'added.js'), 'export const x = 1;\n', 'utf8');
  // Deleted tracked file
  rmSync(join(created.worktreePath, 'remove-me.txt'));
  execFileSync('git', ['-C', created.worktreePath, 'add', '-A']);
  execFileSync('git', ['-C', created.worktreePath, 'commit', '-m', 'modify add delete'], { stdio: 'ignore' });

  // Untracked text & binary files
  writeFileSync(join(created.worktreePath, 'notes-中文.md'), '# 笔记\n内容\n', 'utf8');
  writeFileSync(join(created.worktreePath, 'pic.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

  const res = await getWorktreeDiff(task);
  assert.ok(Array.isArray(res.files), 'getWorktreeDiff must return files array');
  const byPath = new Map(res.files.map((f) => [f.path, f]));

  const mod = byPath.get('app.txt');
  assert.ok(mod);
  assert.equal(mod.status, 'modified');
  assert.equal(mod.binary, false);
  assert.equal(mod.oldText, 'line1\n');
  assert.equal(mod.newText, 'line1\n中文修改🚀\n');
  assert.ok(mod.additions >= 1);

  const added = byPath.get('added.js');
  assert.ok(added);
  assert.equal(added.status, 'added');
  assert.equal(added.oldText, null);
  assert.equal(added.newText, 'export const x = 1;\n');
  assert.equal(added.additions, 1);

  const deleted = byPath.get('remove-me.txt');
  assert.ok(deleted);
  assert.equal(deleted.status, 'deleted');
  assert.equal(deleted.oldText, 'bye\n');
  assert.equal(deleted.newText, '');
  assert.equal(deleted.deletions, 1);

  const untracked = byPath.get('notes-中文.md');
  assert.ok(untracked);
  assert.equal(untracked.status, 'untracked');
  assert.equal(untracked.binary, false);
  assert.equal(untracked.oldText, null);
  assert.equal(untracked.newText, '# 笔记\n内容\n');
  assert.equal(untracked.additions, 2);

  const bin = byPath.get('pic.bin');
  assert.ok(bin);
  assert.equal(bin.status, 'untracked');
  assert.equal(bin.binary, true);
  assert.equal(bin.oldText, null);
  assert.equal(bin.newText, '');
});

test('getWorktreeDiff reads bounded prefix (non-empty newText + truncated=true) for >128KB tracked files and blocks intermediate symlink escape', async (t) => {
  const { root, repo, wtBase } = initRepo(t);
  const { MAX_FILE_DIFF_BYTES } = await import('../src/host/git-ops.js');
  const { symlinkSync } = await import('node:fs');

  const bigBase = 'base-中文-line-0123456789\n'.repeat(6000); // > 128 KB
  assert.ok(Buffer.byteLength(bigBase, 'utf8') > 131_072);
  writeFileSync(join(repo, 'large-tracked.txt'), bigBase, 'utf8');
  execFileSync('git', ['-C', repo, 'add', 'large-tracked.txt']);
  execFileSync('git', ['-C', repo, 'commit', '-m', 'add large tracked file'], { stdio: 'ignore' });

  const task = { id: 'sa-large-tracked', cwd: repo };
  const created = await createGitWorktree(repo, task.id, wtBase);
  task.worktreePath = created.worktreePath;
  task.worktreeBranch = created.worktreeBranch;

  const bigUpdated = `UPDATED-HEADER-🚀\n${bigBase}`;
  writeFileSync(join(created.worktreePath, 'large-tracked.txt'), bigUpdated, 'utf8');

  // Create an outside directory with a secret file and symlink a subdirectory inside worktree to it
  const outsideDir = join(root, 'outside-secret');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(join(outsideDir, 'secret.txt'), 'TOP_SECRET_VALUE\n', 'utf8');
  symlinkSync(outsideDir, join(created.worktreePath, 'escaped-dir'));

  const res = await getWorktreeDiff(task);
  const large = res.files.find((f) => f.path === 'large-tracked.txt');
  assert.ok(large, 'large-tracked.txt must be present in structured files');
  assert.equal(large.status, 'modified');
  assert.equal(large.binary, false);
  assert.equal(large.truncated, true, 'oversized tracked file must set truncated: true');
  assert.ok(large.newText.length > 0, 'oversized tracked file MUST NOT return empty newText');
  assert.ok(large.newText.startsWith('UPDATED-HEADER-🚀\n'));
  assert.ok(Buffer.byteLength(large.newText, 'utf8') <= MAX_FILE_DIFF_BYTES);
  assert.equal(large.newText.includes('\uFFFD'), false);
  assert.ok(large.oldText && large.oldText.startsWith('base-中文-line-0123456789\n'));
  assert.ok(Buffer.byteLength(large.oldText, 'utf8') <= MAX_FILE_DIFF_BYTES);
  assert.equal(large.oldText.includes('\uFFFD'), false);

  // Ensure secret outside worktree was never leaked into diff or files
  assert.equal(res.diff.includes('TOP_SECRET_VALUE'), false);
  assert.equal(res.files.some((f) => (f.newText || '').includes('TOP_SECRET_VALUE')), false);
});
