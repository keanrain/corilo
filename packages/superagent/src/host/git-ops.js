import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fail } from './store.js';

const execFileAsync = promisify(execFile);
export const MAX_DIFF_BYTES = 65_536;
export const MAX_UNTRACKED_FILE_BYTES = 131_072; // 128 KB

export function truncateUtf8Bytes(text, maxBytes) {
  if (typeof text !== 'string' || !text) return '';
  const limit = Math.max(0, Math.floor(Number(maxBytes) || 0));
  if (limit <= 0) return '';
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= limit) return text;
  let end = limit;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString('utf8');
}

async function git(cwd, args) {
  return execFileAsync('git', args, { cwd, maxBuffer: 4 * 1024 * 1024 });
}

async function resolveRepoRoot(cwd) {
  if (!cwd) throw fail('未指定 git 仓库工作目录');
  try {
    const { stdout } = await git(cwd, ['rev-parse', '--show-toplevel']);
    const root = stdout.trim();
    if (!root) throw new Error('empty');
    return root;
  } catch {
    throw fail(`目录不是有效的 Git 仓库：${cwd}`);
  }
}

async function resolveHeadRef(cwd) {
  const { stdout } = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const name = stdout.trim();
  if (name && name !== 'HEAD') return name;
  const { stdout: shaOut } = await git(cwd, ['rev-parse', 'HEAD']);
  return shaOut.trim();
}

export async function createGitWorktree(cwd, taskId, worktreeBaseDir) {
  const repoRoot = await resolveRepoRoot(cwd);
  const branch = `superagent/${taskId}`;
  const worktreePath = join(worktreeBaseDir, taskId);
  mkdirSync(dirname(worktreePath), { recursive: true });
  await git(repoRoot, ['worktree', 'add', '-b', branch, worktreePath]);
  return { repoRoot, worktreePath, worktreeBranch: branch };
}

function buildUntrackedDiffs(worktreePath, untrackedFiles) {
  const statLines = [];
  const diffSections = [];

  for (const relPath of untrackedFiles) {
    const fullPath = join(worktreePath, relPath);
    let st;
    try {
      st = lstatSync(fullPath);
    } catch {
      continue;
    }

    if (st.isSymbolicLink()) {
      statLines.push(`${relPath} | (untracked symlink)`);
      diffSections.push(
        `diff --git a/${relPath} b/${relPath}\nnew file mode 120000\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +0,0 @@\n+# Untracked symbolic link skipped`,
      );
      continue;
    }
    if (!st.isFile()) continue;

    if (st.size > MAX_UNTRACKED_FILE_BYTES) {
      const kb = Math.ceil(st.size / 1024);
      statLines.push(`${relPath} | (untracked, ${kb} KB, skipped)`);
      diffSections.push(
        `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +0,0 @@\n+# Untracked file skipped (${kb} KB > 128 KB limit)`,
      );
      continue;
    }

    let rawBuf;
    try {
      rawBuf = readFileSync(fullPath);
    } catch {
      continue;
    }

    if (rawBuf.includes(0)) {
      statLines.push(`${relPath} | Bin 0 -> ${rawBuf.length} bytes (untracked)`);
      diffSections.push(
        `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\nBinary files /dev/null and b/${relPath} differ`,
      );
      continue;
    }

    const text = rawBuf.toString('utf8');
    if (text.length === 0) {
      statLines.push(`${relPath} | 0 (untracked)`);
      diffSections.push(
        `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}`,
      );
      continue;
    }

    const hasTrailingNewline = text.endsWith('\n');
    const lines = (hasTrailingNewline ? text.slice(0, -1) : text).split('\n');
    const count = lines.length;
    statLines.push(`${relPath} | ${count} ${'+'.repeat(Math.min(count, 20))} (untracked)`);
    const body = lines.map((line) => `+${line}`).join('\n');
    const eofNote = hasTrailingNewline ? '' : '\n\\ No newline at end of file';
    diffSections.push(
      `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${count} @@\n${body}${eofNote}`,
    );
  }

  return { statLines, diffSections };
}

export async function getWorktreeDiff(task) {
  if (!task?.worktreePath) throw fail('该任务未使用隔离 Git Worktree');
  if (!existsSync(task.worktreePath)) {
    throw fail('Worktree 目录已不存在或已被清理', 404);
  }

  let baseBranch = 'HEAD';
  if (task.cwd && existsSync(task.cwd)) {
    try {
      baseBranch = await resolveHeadRef(task.cwd);
    } catch {}
  } else {
    try {
      const { stdout } = await git(task.worktreePath, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
      if (stdout.trim()) baseBranch = stdout.trim();
    } catch {}
  }

  let aheadCount = 0;
  try {
    const { stdout: countOut } = await git(task.worktreePath, ['rev-list', '--count', `${baseBranch}..HEAD`]);
    aheadCount = Number.parseInt(countOut.trim(), 10) || 0;
  } catch {}

  const { stdout: statusOut } = await git(task.worktreePath, ['status', '--short']);
  const status = statusOut.trimEnd();

  let untrackedFiles = [];
  try {
    const { stdout: untrackedOut } = await git(task.worktreePath, ['ls-files', '--others', '--exclude-standard', '-z']);
    if (untrackedOut) {
      untrackedFiles = untrackedOut.split('\0').filter(Boolean);
    }
  } catch {}

  const dirty = Boolean(status.trim()) || untrackedFiles.length > 0;

  let committedStat = '';
  let committedDiff = '';
  if (aheadCount > 0) {
    try {
      committedStat = (await git(task.worktreePath, ['diff', '--stat', `${baseBranch}...HEAD`])).stdout.trimEnd();
      committedDiff = (await git(task.worktreePath, ['diff', `${baseBranch}...HEAD`])).stdout;
    } catch {}
  }

  let workingStat = '';
  let workingDiff = '';
  if (dirty) {
    try {
      workingStat = (await git(task.worktreePath, ['diff', '--stat', 'HEAD'])).stdout.trimEnd();
      workingDiff = (await git(task.worktreePath, ['diff', 'HEAD'])).stdout;
    } catch {}
  }

  const { statLines: untrackedStatLines, diffSections: untrackedDiffSections } = untrackedFiles.length
    ? buildUntrackedDiffs(task.worktreePath, untrackedFiles)
    : { statLines: [], diffSections: [] };

  const statParts = [];
  if (committedStat) statParts.push(committedStat);
  if (workingStat) statParts.push(committedStat ? `# Uncommitted changes\n${workingStat}` : workingStat);
  if (untrackedStatLines.length) {
    const untrackedStatBlock = untrackedStatLines.join('\n');
    statParts.push(statParts.length ? `# Untracked files\n${untrackedStatBlock}` : untrackedStatBlock);
  }
  const stat = statParts.join('\n\n');

  const diffParts = [];
  if (committedDiff) diffParts.push(committedDiff.trimEnd());
  if (workingDiff) diffParts.push(committedDiff ? `# Uncommitted changes\n${workingDiff.trimEnd()}` : workingDiff.trimEnd());
  if (untrackedDiffSections.length) {
    diffParts.push(untrackedDiffSections.join('\n'));
  }
  let diff = diffParts.join('\n\n');

  let truncated = false;
  if (Buffer.byteLength(diff, 'utf8') > MAX_DIFF_BYTES) {
    truncated = true;
    diff = truncateUtf8Bytes(diff, MAX_DIFF_BYTES);
  }

  return {
    taskId: task.id,
    worktreePath: task.worktreePath,
    worktreeBranch: task.worktreeBranch || '',
    baseBranch,
    aheadCount,
    dirty,
    status,
    untrackedFiles,
    stat,
    diff,
    truncated,
  };
}

export async function mergeWorktree(task) {
  if (!task?.worktreeBranch || !task?.worktreePath) {
    throw fail('该任务没有可合并的隔离 Git 分支');
  }
  const repoRoot = await resolveRepoRoot(task.cwd);

  if (existsSync(task.worktreePath)) {
    const { stdout: wtStatus } = await git(task.worktreePath, ['status', '--porcelain']);
    if (wtStatus.trim()) {
      throw fail('Worktree 中仍有未提交的改动，请先提交或清理后再合并', 409);
    }
  }

  const { stdout: mainStatus } = await git(repoRoot, ['status', '--porcelain', '--untracked-files=no']);
  if (mainStatus.trim()) {
    throw fail('主工作区存在未提交的已跟踪改动，请先提交或暂存后再合并', 409);
  }

  try {
    await git(repoRoot, ['rev-parse', '--verify', task.worktreeBranch]);
  } catch {
    throw fail(`未找到分支 ${task.worktreeBranch}`, 404);
  }

  const targetBranch = await resolveHeadRef(repoRoot);
  try {
    const { stdout } = await git(repoRoot, ['merge', '--no-edit', task.worktreeBranch]);
    return {
      merged: true,
      branch: task.worktreeBranch,
      targetBranch,
      summary: stdout.trim() || 'Merged cleanly',
    };
  } catch (error) {
    try {
      await git(repoRoot, ['merge', '--abort']);
    } catch {}
    const detail = error instanceof Error ? error.message : String(error);
    throw fail(`合并分支 ${task.worktreeBranch} 失败（已自动中止冲突合并）：${detail}`, 409);
  }
}

export async function removeWorktree(task, { deleteBranch = false, forceDeleteBranch = false } = {}) {
  if (!task?.worktreePath && !task?.worktreeBranch) {
    throw fail('该任务没有关联的隔离 Worktree');
  }

  let repoRoot = null;
  if (task.cwd && existsSync(task.cwd)) {
    repoRoot = await resolveRepoRoot(task.cwd);
  } else if (task.worktreePath && existsSync(task.worktreePath)) {
    const { stdout } = await git(task.worktreePath, ['rev-parse', '--git-common-dir']);
    const common = stdout.trim();
    if (common) repoRoot = dirname(common);
  }
  if (!repoRoot) throw fail('无法定位原 Git 仓库以清理 Worktree', 404);

  if (task.worktreePath && existsSync(task.worktreePath)) {
    await git(repoRoot, ['worktree', 'remove', '--force', task.worktreePath]);
  }
  try {
    await git(repoRoot, ['worktree', 'prune']);
  } catch {}

  let branchDeleted = false;
  if (deleteBranch && task.worktreeBranch) {
    let branchExists = false;
    try {
      await git(repoRoot, ['rev-parse', '--verify', task.worktreeBranch]);
      branchExists = true;
    } catch {}
    if (branchExists) {
      try {
        await git(repoRoot, ['branch', forceDeleteBranch ? '-D' : '-d', task.worktreeBranch]);
        branchDeleted = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw fail(`无法删除分支 ${task.worktreeBranch}（可能尚未合并）：${msg}`, 409);
      }
    }
  }

  return { cleaned: true, branchDeleted };
}
