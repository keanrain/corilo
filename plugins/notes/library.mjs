import * as fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { rgPath } from '@vscode/ripgrep';

export const libraryLimits = Object.freeze({ pageSize: 100, maxEntries: 20_000, maxDepth: 20, searchBytes: 64 * 1024 * 1024, timeoutMs: 10_000, results: 100 });
const fail = (status, message) => Object.assign(new Error(message), { status });
const compare = (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
const queryValue = value => {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 256 || /[\0\n\r]/.test(value)) throw fail(400, '搜索词需为单行文字，最多 256 字节');
  return value;
};
function budget(signal) {
  const deadline = Date.now() + libraryLimits.timeoutMs;
  return () => {
    if (signal?.aborted) throw fail(409, '操作已取消');
    if (Date.now() >= deadline) throw fail(413, '笔记扫描超时，请缩小知识库或直接打开路径');
    return Math.max(1, deadline - Date.now());
  };
}

// Call through the store queue. No body reads, hashes, persistent index or cache.
async function metadata(store, check) {
  const items = []; let entries = 0;
  if (await fs.realpath(store.root) !== store.root || !(await fs.lstat(store.root)).isDirectory()) throw fail(400, '笔记目录不支持链接');
  const walk = async (directory, relative = '', depth = 0) => {
    check();
    if (depth > libraryLimits.maxDepth) throw fail(413, '笔记目录超过深度限制');
    // Confirm every parent before traversal, just as the regular file service does.
    if (await fs.realpath(directory) !== directory || !(await fs.lstat(directory)).isDirectory()) throw fail(400, '笔记目录不支持链接');
    for await (const entry of await fs.opendir(directory)) {
      check();
      if (++entries > libraryLimits.maxEntries) throw fail(413, '笔记目录超过 20000 条扫描限制，请直接打开路径');
      if (entry.name.startsWith('.')) continue;
      const input = relative ? `${relative}/${entry.name}` : entry.name;
      const filename = path.join(directory, entry.name), stat = await fs.lstat(filename);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()) || (stat.isFile() && stat.nlink !== 1)) throw fail(400, '笔记目录不支持链接或特殊文件');
      if (stat.isDirectory()) await walk(filename, input, depth + 1);
      else if (/\.(md|markdown)$/i.test(entry.name)) { store.parts(input); items.push({ path: input, size: stat.size }); }
    }
  };
  await walk(store.root);
  return items.sort(compare);
}

export async function listPage(store, { cursor = null, query = '', signal } = {}) {
  query = queryValue(query).toLowerCase();
  if (cursor !== null) store.parts(cursor);
  const items = (await metadata(store, budget(signal))).filter(item => (cursor === null || item.path > cursor) && item.path.toLowerCase().includes(query));
  const page = items.slice(0, libraryLimits.pageSize), hasMore = items.length > page.length;
  return { items: page, hasMore, nextCursor: hasMore ? page.at(-1).path : null };
}

function matchesFilename(filePath, query) {
  const normalizedPath = filePath.normalize('NFC').toLowerCase();
  const normalizedQuery = query.normalize('NFC').toLowerCase();
  if (normalizedPath.includes(normalizedQuery)) return true;
  const tokens = normalizedQuery.trim().split(/\s+/).filter(Boolean);
  return tokens.length > 1 && tokens.every(token => normalizedPath.includes(token));
}

function countLines(text) {
  let count = 1;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) count++;
  }
  return count;
}

function extractLines(text, neededSet) {
  const result = new Map();
  let lineIndex = 0, start = 0;
  let maxNeeded = -1;
  for (const line of neededSet) if (line > maxNeeded) maxNeeded = line;
  while (start <= text.length && lineIndex <= maxNeeded) {
    const nextNl = text.indexOf('\n', start);
    const end = nextNl === -1 ? text.length : nextNl;
    if (neededSet.has(lineIndex)) result.set(lineIndex, text.slice(start, end));
    if (nextNl === -1) break;
    start = nextNl + 1;
    lineIndex++;
  }
  return result;
}

const isBenignEarlyClose = error =>
  error?.code === 'EPIPE' ||
  error?.code === 'ECONNRESET' ||
  error?.code === 'ERR_STREAM_DESTROYED' ||
  error?.code === 'ERR_STREAM_WRITE_AFTER_END';

export function startRipgrep(query, signal, check, spawnProcess = spawn) {
  const remaining = check();
  // Only stdin is searched. ripgrep never opens paths from the knowledge base.
  // Consume the rest of each matching line, and replace the match with an
  // empty string. rg then emits only line:column:, once per matching line.
  // Escaping preserves literal queries without expanding a common character
  // into thousands of JSON submatches or copying whole paragraphs back.
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const child = spawnProcess(rgPath, ['--no-config', '--line-number', '--column', '--only-matching', '--replace', '', '--no-filename', '--color', 'never', '--ignore-case', '--text', '--max-count', String(libraryLimits.results + 1), '-e', `${literal}.*`, '--', '-'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let bytes = 0, output = '', settled = false, stdinClosed = false, killTimer = null;
  let resolvePromise, rejectPromise;
  const done = new Promise((resolve, reject) => { resolvePromise = resolve; rejectPromise = reject; });
  // Prevent Node 24 UnhandledPromiseRejection if done rejects before `await rg.done`;
  // awaiting `rg.done` still rethrows the rejection.
  done.catch(() => {});
  const clearKillTimer = () => {
    if (killTimer !== null) {
      clearTimeout(killTimer);
      killTimer = null;
    }
  };
  const finish = (error, value) => {
    if (settled) return;
    settled = true;
    stdinClosed = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    if (error) {
      try { child.stdin?.destroy(); } catch {}
      try { child.stdout?.destroy(); } catch {}
      try { child.stderr?.destroy(); } catch {}
      try { child.kill('SIGTERM'); } catch {}
      if (child.exitCode === null && child.signalCode === null && child.pid) {
        killTimer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
        }, 1500);
        killTimer.unref?.();
      }
      rejectPromise(error);
    } else {
      clearKillTimer();
      resolvePromise(value);
    }
  };
  const abort = () => finish(fail(409, '操作已取消'));
  const timer = setTimeout(() => finish(fail(413, '全文搜索超时，请缩小知识库')), remaining);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  child.on('error', () => {
    clearKillTimer();
    finish(fail(503, '全文搜索暂不可用，请检查 ripgrep 平台依赖'));
  });
  child.on('exit', clearKillTimer);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', data => {
    bytes += Buffer.byteLength(data);
    if (bytes > 64 * 1024) return finish(fail(413, '搜索位置结果超过读取限制'));
    output += data;
  });
  child.stderr.resume();
  child.stdin.on('close', () => { stdinClosed = true; });
  child.stdin.on('error', error => {
    stdinClosed = true;
    if (!isBenignEarlyClose(error)) finish(fail(503, '全文搜索暂不可用'));
  });
  child.on('close', code => {
    clearKillTimer();
    stdinClosed = true;
    if (code !== 0 && code !== 1) return finish(fail(503, '全文搜索暂不可用'));
    try {
      const matches = output.split('\n').filter(Boolean).map(line => {
        const match = /^([1-9][0-9]*):([1-9][0-9]*):$/.exec(line);
        if (!match) throw new Error('Invalid search position');
        const line_number = Number(match[1]), column = Number(match[2]);
        if (!Number.isSafeInteger(line_number) || !Number.isSafeInteger(column)) throw new Error('Invalid search position');
        return { line_number, column };
      });
      if (matches.length > libraryLimits.results + 1) throw new Error('Too many search positions');
      finish(null, matches);
    } catch {
      finish(fail(503, '全文搜索结果无效'));
    }
  });
  const writeChunk = async chunk => {
    check();
    if (settled || stdinClosed || child.stdin.destroyed || child.stdin.writableEnded) return false;
    let ok;
    try {
      ok = child.stdin.write(chunk);
    } catch (error) {
      stdinClosed = true;
      if (isBenignEarlyClose(error)) return false;
      throw error;
    }
    if (ok) return true;
    if (settled || stdinClosed || child.stdin.destroyed || child.stdin.writableEnded) return false;
    return new Promise((resolve, reject) => {
      const waitRemaining = check();
      let waited = false;
      const cleanup = () => {
        clearTimeout(waitTimer);
        child.stdin.off('drain', onDrain);
        child.stdin.off('close', onClose);
        child.stdin.off('error', onError);
        signal?.removeEventListener('abort', onAbort);
      };
      const settleWait = (error, value) => {
        if (waited) return;
        waited = true;
        cleanup();
        if (error) reject(error); else resolve(value);
      };
      const onDrain = () => settleWait(null, !settled && !stdinClosed);
      const onClose = () => settleWait(null, false);
      const onError = error => settleWait(isBenignEarlyClose(error) ? null : error, false);
      const onAbort = () => settleWait(fail(409, '操作已取消'));
      const waitTimer = setTimeout(() => settleWait(fail(413, '全文搜索超时，请缩小知识库')), waitRemaining);
      child.stdin.once('drain', onDrain);
      child.stdin.once('close', onClose);
      child.stdin.once('error', onError);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  };
  return {
    done,
    writeChunk,
    end() {
      if (settled || stdinClosed || child.stdin.destroyed || child.stdin.writableEnded) return;
      try {
        child.stdin.end();
      } catch (error) {
        stdinClosed = true;
        if (!isBenignEarlyClose(error)) finish(fail(503, '全文搜索暂不可用'));
      }
    },
    cancel(error) { finish(error); },
    isStopped: () => settled || stdinClosed,
  };
}

export async function searchNotes(store, { query, signal } = {}) {
  query = queryValue(query);
  if (!query.trim()) throw fail(400, '请输入搜索词');
  const check = budget(signal), files = await metadata(store, check);
  let total = 0;
  for (const file of files) {
    if (file.size > store.limits.maxBytes) throw fail(413, '笔记超过大小限制，请直接打开路径检查');
    total += file.size + 1;
    if (total > libraryLimits.searchBytes) throw fail(413, '全文搜索超过 64 MiB 扫描限制，请缩小知识库');
  }
  const items = files
    .filter(file => matchesFilename(file.path, query))
    .map(file => ({ path: file.path, line: null, text: file.path, kind: 'filename' }));
  if (files.length === 0) {
    return { items: [], truncated: false };
  }
  if (items.length > libraryLimits.results) {
    return { items: items.slice(0, libraryLimits.results), truncated: true };
  }
  // Stream safety-reviewed files sequentially into ripgrep without holding all
  // file contents in memory at once; retain only lightweight line offsets.
  const ranges = [];
  let startLine = 1, actualBytes = 0;
  const rg = startRipgrep(query, signal, check);
  try {
    for (const file of files) {
      check();
      if (rg.isStopped()) break;
      const { text } = await store.readFile(await store.location(file.path));
      actualBytes += Buffer.byteLength(text) + 1;
      if (actualBytes > libraryLimits.searchBytes) throw fail(413, '全文搜索超过 64 MiB 扫描限制，请缩小知识库');
      const lines = countLines(text);
      ranges.push({ path: file.path, start: startLine, lines });
      startLine += lines;
      if (!(await rg.writeChunk(text))) break;
      if (!(await rg.writeChunk('\n'))) break;
    }
    rg.end();
  } catch (error) {
    rg.cancel(error);
    throw error;
  }
  const matches = await rg.done;
  // Map matches to their owning files and read only matched files on demand.
  const matchedByFile = [];
  let rangeIndex = 0;
  for (const match of matches) {
    while (ranges[rangeIndex] && match.line_number >= ranges[rangeIndex].start + ranges[rangeIndex].lines) rangeIndex++;
    const range = ranges[rangeIndex];
    if (!range) throw fail(503, '全文搜索结果无效');
    const localLine = match.line_number - range.start;
    const last = matchedByFile.at(-1);
    if (last && last.path === range.path) {
      last.hits.push({ localLine, column: match.column });
    } else {
      matchedByFile.push({ path: range.path, hits: [{ localLine, column: match.column }] });
    }
  }
  for (const group of matchedByFile) {
    if (items.length > libraryLimits.results) break;
    check();
    const needed = new Set(group.hits.map(hit => hit.localLine));
    const { text } = await store.readFile(await store.location(group.path));
    const lineMap = extractLines(text, needed);
    for (const hit of group.hits) {
      const lineText = lineMap.get(hit.localLine) || '';
      const line = Buffer.from(lineText, 'utf8');
      const offset = Math.min(Math.max(0, hit.column - 1), line.length);
      const prefix = line.subarray(0, offset).toString('utf8');
      const source = lineText.replace(/[\r\n]+$/, '');
      const start = Math.max(0, prefix.length - 70);
      items.push({
        path: group.path,
        line: hit.localLine + 1,
        text: `${start ? '…' : ''}${source.slice(start, start + 240)}${source.length > start + 240 ? '…' : ''}`,
        kind: 'content',
      });
      if (items.length > libraryLimits.results) break;
    }
  }
  return { items: items.slice(0, libraryLimits.results), truncated: items.length > libraryLimits.results };
}

export function diversifySearchItems(items, { maxPerFile = 2 } = {}) {
  if (!Array.isArray(items) || items.length <= 1) return items;
  const cap = Number.isInteger(maxPerFile) && maxPerFile >= 1 ? maxPerFile : 2;
  const counts = new Map();
  const primary = [];
  const overflow = [];
  for (const item of items) {
    const key = item?.path ?? '';
    const seen = counts.get(key) ?? 0;
    if (seen < cap) {
      counts.set(key, seen + 1);
      primary.push(item);
    } else {
      overflow.push(item);
    }
  }
  return [...primary, ...overflow];
}

export function orderEdgeWeighted(items, { windowSize = 12 } = {}) {
  if (!Array.isArray(items) || items.length <= 3) return items;
  const size = Math.min(items.length, Number.isInteger(windowSize) && windowSize >= 4 ? windowSize : 12);
  const head = items.slice(0, size);
  const tail = items.slice(size);
  const left = [];
  const right = [];
  for (let i = 0; i < head.length; i++) {
    if (i % 2 === 0) left.push(head[i]);
    else right.unshift(head[i]);
  }
  return [...left, ...right, ...tail];
}

