import { execFile, spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { fail } from './store.js';

const execFileAsync = promisify(execFile);
export const MAX_DIFF_BYTES = 65_536;
export const MAX_UNTRACKED_FILE_BYTES = 131_072; // 128 KB
export const MAX_FILE_DIFF_BYTES = 32_768; // 32 KiB per file for structured DiffBlock view
export const MAX_DIFF_FILES = 25;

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

function decodeUtf8Prefix(buf, wasTruncated) {
  if (!buf || buf.length === 0) return '';
  let end = buf.length;
  if (wasTruncated) {
    // Strip any incomplete trailing multi-byte UTF-8 sequence at the cut boundary.
    let start = end - 1;
    while (start >= 0 && end - start <= 4 && (buf[start] & 0xc0) === 0x80) {
      start -= 1;
    }
    if (start >= 0) {
      const lead = buf[start];
      let expected = 1;
      if ((lead & 0x80) === 0) expected = 1;
      else if ((lead & 0xe0) === 0xc0) expected = 2;
      else if ((lead & 0xf0) === 0xe0) expected = 3;
      else if ((lead & 0xf8) === 0xf0) expected = 4;
      else expected = 0;
      if (expected === 0 || end - start < expected) {
        end = start;
      }
    } else {
      end = 0;
    }
  }
  return buf.subarray(0, end).toString('utf8');
}

function isParentInsideWorktree(worktreeReal, fullPath) {
  if (!worktreeReal) return false;
  try {
    const parentReal = realpathSync(dirname(fullPath));
    return parentReal === worktreeReal || parentReal.startsWith(worktreeReal + sep);
  } catch {
    return false;
  }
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
  await git(repoRoot, ['worktree', 'add', '-b', branch, '--', worktreePath]);
  return { repoRoot, worktreePath, worktreeBranch: branch };
}

function buildUntrackedDiffs(worktreePath, worktreeReal, untrackedFiles) {
  const statLines = [];
  const diffSections = [];

  for (const relPath of untrackedFiles) {
    const fullPath = join(worktreePath, relPath);
    if (!isParentInsideWorktree(worktreeReal, fullPath)) continue;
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

function parseNameStatusZ(raw) {
  if (!raw) return [];
  const tokens = raw.split('\0');
  const entries = [];
  let i = 0;
  while (i < tokens.length) {
    const code = tokens[i++];
    if (!code) break;
    if (code.startsWith('R') || code.startsWith('C')) {
      const oldPath = tokens[i++];
      const newPath = tokens[i++];
      if (!newPath) break;
      entries.push({
        status: code.startsWith('R') ? 'renamed' : 'added',
        oldPath,
        path: newPath,
      });
    } else {
      const filePath = tokens[i++];
      if (!filePath) break;
      const status = code === 'A'
        ? 'added'
        : code === 'D'
          ? 'deleted'
          : 'modified';
      entries.push({ status, oldPath: filePath, path: filePath });
    }
  }
  return entries;
}

function parseNumstatZ(raw) {
  const stats = new Map();
  if (!raw) return stats;
  const tokens = raw.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const line = tokens[i++];
    if (!line) break;
    const firstTab = line.indexOf('\t');
    const secondTab = firstTab >= 0 ? line.indexOf('\t', firstTab + 1) : -1;
    if (firstTab < 0 || secondTab < 0) continue;
    const addStr = line.slice(0, firstTab);
    const delStr = line.slice(firstTab + 1, secondTab);
    let filePath = line.slice(secondTab + 1);
    if (filePath === '') {
      // Rename/copy format in git diff --numstat -z: <add>\t<del>\t\0<old>\0<new>\0
      i += 1; // skip oldPath
      filePath = tokens[i++] || '';
    }
    if (!filePath) continue;
    const binary = addStr === '-' || delStr === '-';
    stats.set(filePath, {
      binary,
      additions: binary ? 0 : (Number.parseInt(addStr, 10) || 0),
      deletions: binary ? 0 : (Number.parseInt(delStr, 10) || 0),
    });
  }
  return stats;
}

function readBoundedWorkingText(worktreeReal, fullPath) {
  if (!isParentInsideWorktree(worktreeReal, fullPath)) {
    return { binary: false, text: '', truncated: false };
  }
  let st;
  try {
    st = lstatSync(fullPath);
  } catch {
    return { binary: false, text: '', truncated: false };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { binary: false, text: '', truncated: false };
  }
  const truncated = st.size > MAX_FILE_DIFF_BYTES;
  const toRead = Math.min(st.size, MAX_FILE_DIFF_BYTES);
  if (toRead <= 0) {
    return { binary: false, text: '', truncated: false };
  }
  const buf = Buffer.allocUnsafe(toRead);
  let fd;
  let offset = 0;
  try {
    fd = openSync(fullPath, 'r');
    while (offset < toRead) {
      const n = readSync(fd, buf, offset, toRead - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
  } catch {
    return { binary: false, text: '', truncated: false };
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
  const slice = buf.subarray(0, offset);
  if (slice.includes(0)) return { binary: true, text: '', truncated: false };
  return {
    binary: false,
    text: decodeUtf8Prefix(slice, truncated),
    truncated,
  };
}

function readBoundedGitBlobsBatch(worktreePath, ref, relPaths) {
  const uniquePaths = [...new Set(relPaths)].filter((p) => typeof p === 'string' && p && !/[\r\n\0]/.test(p));
  const results = new Map();
  if (uniquePaths.length === 0) return Promise.resolve(results);

  return new Promise((resolvePromise) => {
    const child = spawn('git', ['cat-file', '--batch', '--end-of-options'], {
      cwd: worktreePath,
      stdio: ['pipe', 'pipe', 'ignore'],
    });

    let idx = 0;
    let mode = 'header'; // 'header' | 'body' | 'trailer'
    let headerBuf = Buffer.alloc(0);
    let remaining = 0;
    let totalSize = 0;
    let currentIsBlob = false;
    let keptChunks = [];
    let keptBytes = 0;
    let isBinary = false;

    const finalizeBlob = () => {
      const relPath = uniquePaths[idx];
      if (relPath !== undefined) {
        if (!currentIsBlob) {
          results.set(relPath, { binary: false, text: null, truncated: false });
        } else if (isBinary) {
          results.set(relPath, { binary: true, text: null, truncated: false });
        } else {
          const combined = keptChunks.length === 0
            ? Buffer.alloc(0)
            : keptChunks.length === 1
              ? keptChunks[0]
              : Buffer.concat(keptChunks);
          const wasTruncated = totalSize > MAX_FILE_DIFF_BYTES;
          results.set(relPath, {
            binary: false,
            text: decodeUtf8Prefix(combined, wasTruncated),
            truncated: wasTruncated,
          });
        }
      }
      idx += 1;
      keptChunks = [];
      keptBytes = 0;
      isBinary = false;
      currentIsBlob = false;
      totalSize = 0;
      remaining = 0;
      mode = 'header';
    };

    child.stdout.on('data', (chunk) => {
      let pos = 0;
      while (pos < chunk.length && idx < uniquePaths.length) {
        if (mode === 'header') {
          const nl = chunk.indexOf(0x0a, pos);
          if (nl === -1) {
            headerBuf = headerBuf.length ? Buffer.concat([headerBuf, chunk.subarray(pos)]) : Buffer.from(chunk.subarray(pos));
            pos = chunk.length;
            break;
          }
          const lineBuf = headerBuf.length ? Buffer.concat([headerBuf, chunk.subarray(pos, nl)]) : chunk.subarray(pos, nl);
          headerBuf = Buffer.alloc(0);
          pos = nl + 1;
          const line = lineBuf.toString('utf8').trim();
          const match = /^[0-9a-f]+\s+(\S+)\s+(\d+)$/.exec(line);
          if (!match) {
            const relPath = uniquePaths[idx];
            if (relPath !== undefined) {
              results.set(relPath, { binary: false, text: null, truncated: false });
            }
            idx += 1;
            continue;
          }
          currentIsBlob = match[1] === 'blob';
          totalSize = Number.parseInt(match[2], 10) || 0;
          remaining = totalSize;
          keptChunks = [];
          keptBytes = 0;
          isBinary = false;
          mode = remaining > 0 ? 'body' : 'trailer';
        } else if (mode === 'body') {
          const take = Math.min(remaining, chunk.length - pos);
          if (currentIsBlob && !isBinary && keptBytes < MAX_FILE_DIFF_BYTES) {
            const keep = Math.min(take, MAX_FILE_DIFF_BYTES - keptBytes);
            const slice = chunk.subarray(pos, pos + keep);
            if (slice.includes(0)) {
              isBinary = true;
              keptChunks = [];
            } else {
              keptChunks.push(Buffer.from(slice));
              keptBytes += keep;
            }
          }
          pos += take;
          remaining -= take;
          if (remaining === 0) mode = 'trailer';
        } else {
          // Consume the single trailing LF emitted after each object body by git cat-file --batch.
          pos += 1;
          finalizeBlob();
        }
      }
    });

    child.on('error', () => resolvePromise(results));
    child.on('close', () => resolvePromise(results));
    child.stdin.on('error', () => {});

    const payload = uniquePaths.map((p) => `${ref}:${p}\n`).join('');
    child.stdin.end(payload);
  });
}

async function collectStructuredFiles(worktreePath, worktreeReal, baseBranch, untrackedFiles) {
  let diffBase = baseBranch;
  try {
    const { stdout } = await git(worktreePath, ['merge-base', baseBranch, 'HEAD']);
    if (stdout.trim()) diffBase = stdout.trim();
  } catch {}

  let trackedEntries = [];
  let numstatMap = new Map();
  try {
    const { stdout: nsOut } = await git(worktreePath, ['diff', '--name-status', '-z', '--end-of-options', diffBase, '--']);
    trackedEntries = parseNameStatusZ(nsOut);
  } catch {}
  try {
    const { stdout: numOut } = await git(worktreePath, ['diff', '--numstat', '-z', '--end-of-options', diffBase, '--']);
    numstatMap = parseNumstatZ(numOut);
  } catch {}

  const cappedTracked = trackedEntries.slice(0, MAX_DIFF_FILES);
  const baseBlobPaths = [];
  for (const entry of cappedTracked) {
    const ns = numstatMap.get(entry.path) || { binary: false, additions: 0, deletions: 0 };
    if (!ns.binary && entry.status !== 'added') {
      baseBlobPaths.push(entry.oldPath);
    }
  }
  const baseBlobs = await readBoundedGitBlobsBatch(worktreePath, diffBase, baseBlobPaths);

  const files = [];
  const seenPaths = new Set();

  for (const entry of cappedTracked) {
    if (files.length >= MAX_DIFF_FILES) break;
    seenPaths.add(entry.path);
    const ns = numstatMap.get(entry.path) || { binary: false, additions: 0, deletions: 0 };
    if (ns.binary) {
      files.push({
        path: entry.path,
        status: entry.status,
        additions: 0,
        deletions: 0,
        binary: true,
        truncated: false,
        oldText: null,
        newText: '',
      });
      continue;
    }

    let isBinary = false;
    let isTruncated = false;
    let oldText = null;
    let newText = '';

    if (entry.status !== 'added') {
      const oldBlob = baseBlobs.get(entry.oldPath) || { binary: false, text: null, truncated: false };
      if (oldBlob.binary) {
        isBinary = true;
      } else {
        oldText = oldBlob.text;
        if (oldBlob.truncated) isTruncated = true;
      }
    }

    if (!isBinary && entry.status !== 'deleted') {
      const working = readBoundedWorkingText(worktreeReal, join(worktreePath, entry.path));
      if (working.binary) {
        isBinary = true;
      } else {
        newText = working.text;
        if (working.truncated) isTruncated = true;
      }
    }

    files.push({
      path: entry.path,
      status: entry.status,
      additions: isBinary ? 0 : ns.additions,
      deletions: isBinary ? 0 : ns.deletions,
      binary: isBinary,
      truncated: isBinary ? false : isTruncated,
      oldText: isBinary ? null : oldText,
      newText: isBinary ? '' : newText,
    });
  }

  for (const relPath of untrackedFiles) {
    if (files.length >= MAX_DIFF_FILES) break;
    if (seenPaths.has(relPath)) continue;
    seenPaths.add(relPath);
    const fullPath = join(worktreePath, relPath);
    if (!isParentInsideWorktree(worktreeReal, fullPath)) continue;
    let st;
    try {
      st = lstatSync(fullPath);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      files.push({
        path: relPath,
        status: 'untracked',
        additions: 0,
        deletions: 0,
        binary: false,
        truncated: false,
        oldText: null,
        newText: '',
      });
      continue;
    }
    if (st.size > MAX_UNTRACKED_FILE_BYTES) {
      files.push({
        path: relPath,
        status: 'untracked',
        additions: 0,
        deletions: 0,
        binary: false,
        truncated: true,
        oldText: null,
        newText: '',
      });
      continue;
    }
    let rawBuf;
    try {
      rawBuf = readFileSync(fullPath);
    } catch {
      continue;
    }
    if (rawBuf.includes(0)) {
      files.push({
        path: relPath,
        status: 'untracked',
        additions: 0,
        deletions: 0,
        binary: true,
        truncated: false,
        oldText: null,
        newText: '',
      });
      continue;
    }
    const fullText = rawBuf.toString('utf8');
    const lineCount = fullText.length === 0
      ? 0
      : (fullText.endsWith('\n') ? fullText.slice(0, -1) : fullText).split('\n').length;
    const isTruncated = rawBuf.length > MAX_FILE_DIFF_BYTES;
    files.push({
      path: relPath,
      status: 'untracked',
      additions: lineCount,
      deletions: 0,
      binary: false,
      truncated: isTruncated,
      oldText: null,
      newText: isTruncated ? truncateUtf8Bytes(fullText, MAX_FILE_DIFF_BYTES) : fullText,
    });
  }

  return files;
}

export async function getWorktreeDiff(task) {
  if (!task?.worktreePath) throw fail('该任务未使用隔离 Git Worktree');
  if (!existsSync(task.worktreePath)) {
    throw fail('Worktree 目录已不存在或已被清理', 404);
  }
  const worktreeReal = realpathSync(task.worktreePath);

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
    const { stdout: countOut } = await git(task.worktreePath, ['rev-list', '--count', '--end-of-options', `${baseBranch}..HEAD`, '--']);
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
      committedStat = (await git(task.worktreePath, ['diff', '--stat', '--end-of-options', `${baseBranch}...HEAD`, '--'])).stdout.trimEnd();
      committedDiff = (await git(task.worktreePath, ['diff', '--end-of-options', `${baseBranch}...HEAD`, '--'])).stdout;
    } catch {}
  }

  let workingStat = '';
  let workingDiff = '';
  if (dirty) {
    try {
      workingStat = (await git(task.worktreePath, ['diff', '--stat', '--end-of-options', 'HEAD', '--'])).stdout.trimEnd();
      workingDiff = (await git(task.worktreePath, ['diff', '--end-of-options', 'HEAD', '--'])).stdout;
    } catch {}
  }

  const { statLines: untrackedStatLines, diffSections: untrackedDiffSections } = untrackedFiles.length
    ? buildUntrackedDiffs(task.worktreePath, worktreeReal, untrackedFiles)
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

  const files = await collectStructuredFiles(task.worktreePath, worktreeReal, baseBranch, untrackedFiles);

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
    files,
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
    await git(repoRoot, ['rev-parse', '--verify', '--end-of-options', task.worktreeBranch]);
  } catch {
    throw fail(`未找到分支 ${task.worktreeBranch}`, 404);
  }

  const targetBranch = await resolveHeadRef(repoRoot);
  try {
    const { stdout } = await git(repoRoot, ['merge', '--no-edit', '--end-of-options', task.worktreeBranch]);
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
    await git(repoRoot, ['worktree', 'remove', '--force', '--', task.worktreePath]);
  }
  try {
    await git(repoRoot, ['worktree', 'prune']);
  } catch {}

  let branchDeleted = false;
  if (deleteBranch && task.worktreeBranch) {
    let branchExists = false;
    try {
      await git(repoRoot, ['rev-parse', '--verify', '--end-of-options', task.worktreeBranch]);
      branchExists = true;
    } catch {}
    if (branchExists) {
      try {
        await git(repoRoot, ['branch', forceDeleteBranch ? '-D' : '-d', '--', task.worktreeBranch]);
        branchDeleted = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw fail(`无法删除分支 ${task.worktreeBranch}（可能尚未合并）：${msg}`, 409);
      }
    }
  }

  return { cleaned: true, branchDeleted };
}
