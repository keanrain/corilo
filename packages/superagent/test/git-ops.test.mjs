import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitWorktree, getWorktreeDiff, mergeWorktree, removeWorktree } from '../src/host/git-ops.js';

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
