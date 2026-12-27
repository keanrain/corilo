import path from 'node:path';
import { parseFrontmatter, normalizeTrustTier } from './ingestion.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const UNTITLED_RE = /^(?:未命名|untitled)(?:\s+\d+)?\.(?:md|markdown)$/i;
const RESERVED_ROOT_NAMES = new Set(['chat.md', 'later.md']);
const DATE_PREFIX_RE = /^inbox\/(\d{4}-\d{2}-\d{2})-/i;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function checkSignal(signal) {
  if (signal?.aborted) throw fail(409, '操作已取消');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isInboxPath(notePath) {
  return typeof notePath === 'string' && /^inbox\//i.test(notePath);
}

function isReservedRootPath(notePath) {
  return typeof notePath === 'string' && !notePath.includes('/') && RESERVED_ROOT_NAMES.has(notePath.toLowerCase());
}

function normalizeText(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.replace(/^\s*(?:>\s*)+/, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeTitleKey(value) {
  return String(value ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s\-_.,:;!?，。：；！？"'`()[\]{}]+/g, '');
}

function deriveTitle(frontmatter, body, filePath) {
  if (typeof frontmatter?.title === 'string' && frontmatter.title.trim()) return frontmatter.title.trim();
  const heading = /^#{1,3}\s+(.+)$/m.exec(body || '');
  if (heading?.[1]?.trim()) return heading[1].trim().slice(0, 160);
  return path.posix.basename(filePath).replace(/\.(md|markdown)$/i, '');
}

function parseYmdUtcMs(ymd) {
  const m = YMD_RE.exec(String(ymd || '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  return Number.isFinite(ms) ? ms : null;
}

function lineNumberAtOffset(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function findNormalizedLine(lines, normalizedQuote) {
  for (let i = 0; i < lines.length; i++) {
    if (normalizeText(lines[i]).includes(normalizedQuote)) return i + 1;
  }
  // Multi-line quote fallback: find smallest starting line where a sliding span matches
  const qLen = normalizedQuote.length;
  for (let start = 0; start < lines.length; start++) {
    if (!normalizeText(lines[start])) continue;
    let combined = '';
    let nonEmptyLines = 0;
    for (let end = start; end < lines.length && end < start + 120 && nonEmptyLines < 60; end++) {
      const part = normalizeText(lines[end]);
      if (!part) continue;
      nonEmptyLines++;
      combined = combined ? `${combined} ${part}` : part;
      if (combined.includes(normalizedQuote)) {
        let tightStart = start;
        for (let candidate = start + 1; candidate <= end; candidate++) {
          const tail = lines.slice(candidate, end + 1).map(normalizeText).filter(Boolean).join(' ');
          if (tail.includes(normalizedQuote)) tightStart = candidate;
          else break;
        }
        return tightStart + 1;
      }
      if (combined.length > qLen + 1200) break;
    }
  }
  return null;
}

function excerptAroundLine(lines, lineNum) {
  const idx = Math.max(0, Math.min(lines.length - 1, lineNum - 1));
  return String(lines[idx] ?? '').slice(0, 200);
}

export async function verifyCitations(store, { claims, signal } = {}) {
  checkSignal(signal);
  if (!Array.isArray(claims) || claims.length < 1 || claims.length > 20) {
    throw fail(400, 'claims 需为包含 1–20 条引用的数组');
  }
  const cache = new Map();
  const readCached = async notePath => {
    if (cache.has(notePath)) return cache.get(notePath);
    const note = await store.read(notePath);
    cache.set(notePath, note);
    return note;
  };

  const results = [];
  for (const claim of claims) {
    checkSignal(signal);
    if (!isPlainObject(claim) || typeof claim.path !== 'string' || !claim.path.trim()) {
      throw fail(400, '每条引用必须包含非空 path 字符串');
    }
    const notePath = claim.path.trim();
    if (claim.quote !== undefined) {
      if (typeof claim.quote !== 'string' || [...claim.quote].length > 2000) {
        throw fail(400, 'quote 需为不超过 2000 字符的字符串');
      }
    }
    if (claim.line !== undefined) {
      if (!Number.isInteger(claim.line) || claim.line < 1) {
        throw fail(400, 'line 需为正整数');
      }
    }

    try {
      store.parts(notePath);
    } catch {
      results.push({ path: notePath, verified: false, status: 'invalid_path' });
      continue;
    }

    let note;
    try {
      note = await readCached(notePath);
    } catch (error) {
      if (error?.status === 404) {
        results.push({ path: notePath, verified: false, status: 'missing_file' });
        continue;
      }
      if (error?.status === 400) {
        results.push({ path: notePath, verified: false, status: 'invalid_path' });
        continue;
      }
      throw error;
    }

    const text = note.text.replace(/\r\n/g, '\n');
    const lines = text.split('\n');
    const rawQuote = typeof claim.quote === 'string' ? claim.quote.replace(/\r\n/g, '\n').trim() : '';
    const lineOutOfRange = claim.line !== undefined && claim.line > lines.length;

    if (lineOutOfRange && !rawQuote) {
      results.push({
        path: notePath,
        line: claim.line,
        verified: false,
        status: 'line_out_of_range',
        totalLines: lines.length,
      });
      continue;
    }

    if (!rawQuote) {
      results.push({
        path: notePath,
        verified: true,
        status: 'file_exists',
        ...(claim.line !== undefined ? { line: claim.line, excerpt: excerptAroundLine(lines, claim.line) } : {}),
        version: note.version,
      });
      continue;
    }

    const normalizedQuote = normalizeText(rawQuote);
    const checkSlice = (sliceLines, offsetLine) => {
      const sliceText = sliceLines.join('\n');
      const exactIdx = sliceText.indexOf(rawQuote);
      if (exactIdx !== -1) {
        const matchedLine = offsetLine + lineNumberAtOffset(sliceText, exactIdx);
        return {
          status: 'exact',
          matchedLine,
          excerpt: excerptAroundLine(lines, matchedLine),
        };
      }
      if (normalizedQuote && normalizeText(sliceText).includes(normalizedQuote)) {
        const localLine = findNormalizedLine(sliceLines, normalizedQuote);
        if (localLine !== null) {
          const matchedLine = offsetLine + localLine;
          return {
            status: 'normalized_match',
            matchedLine,
            excerpt: excerptAroundLine(lines, matchedLine),
          };
        }
        return {
          status: 'normalized_match',
          matchedLine: null,
        };
      }
      return null;
    };

    if (lineOutOfRange) {
      const fullMatch = checkSlice(lines, 0);
      if (fullMatch) {
        results.push({
          path: notePath,
          line: claim.line,
          verified: true,
          lineMismatch: true,
          lineOutOfRange: true,
          totalLines: lines.length,
          ...fullMatch,
        });
      } else {
        results.push({
          path: notePath,
          line: claim.line,
          verified: false,
          status: 'line_out_of_range',
          totalLines: lines.length,
        });
      }
      continue;
    }

    if (claim.line !== undefined) {
      const startIdx = Math.max(0, claim.line - 3);
      const endIdx = Math.min(lines.length, claim.line + 2);
      const windowMatch = checkSlice(lines.slice(startIdx, endIdx), startIdx);
      if (windowMatch) {
        results.push({ path: notePath, line: claim.line, verified: true, ...windowMatch });
        continue;
      }
      const fullMatch = checkSlice(lines, 0);
      if (fullMatch) {
        results.push({ path: notePath, line: claim.line, verified: true, lineMismatch: true, ...fullMatch });
        continue;
      }
      results.push({
        path: notePath,
        line: claim.line,
        verified: false,
        status: 'quote_mismatch',
        actualSnippet: excerptAroundLine(lines, claim.line),
      });
      continue;
    }

    const fullMatch = checkSlice(lines, 0);
    if (fullMatch) {
      results.push({ path: notePath, verified: true, ...fullMatch });
    } else {
      results.push({ path: notePath, verified: false, status: 'quote_mismatch' });
    }
  }

  const verifiedCount = results.filter(r => r.verified).length;
  const failedCount = results.length - verifiedCount;
  return {
    total: results.length,
    verifiedCount,
    failedCount,
    allVerified: failedCount === 0,
    results,
  };
}

export async function diagnoseLibrary(store, {
  staleDraftDays = 14,
  largeNoteBytes = 512 * 1024,
  maxFiles = 300,
  maxTotalBytes = 16 * 1024 * 1024,
  signal,
  nowMs = Date.now(),
} = {}) {
  checkSignal(signal);
  if (!Number.isInteger(staleDraftDays) || staleDraftDays < 1 || staleDraftDays > 3650) {
    throw fail(400, 'staleDraftDays 需为 1–3650 之间的整数');
  }
  if (!Number.isInteger(largeNoteBytes) || largeNoteBytes < 1024 || largeNoteBytes > store.limits.maxBytes) {
    throw fail(400, `largeNoteBytes 需为 1024–${store.limits.maxBytes} 之间的整数`);
  }
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 500) {
    throw fail(400, 'maxFiles 需为 1–500 之间的整数');
  }
  if (!Number.isInteger(maxTotalBytes) || maxTotalBytes < 1024 || maxTotalBytes > 64 * 1024 * 1024) {
    throw fail(400, 'maxTotalBytes 需为 1024–67108864 之间的整数');
  }

  const entries = [];
  let cursor = null;
  let browseTruncated = false;
  while (entries.length < maxFiles) {
    checkSignal(signal);
    const page = await store.browse({ ...(cursor ? { cursor } : {}), signal });
    const items = Array.isArray(page?.items) ? page.items : [];
    for (const item of items) {
      if (entries.length >= maxFiles) {
        browseTruncated = true;
        break;
      }
      entries.push(item);
    }
    if (!page?.hasMore || !page.nextCursor) break;
    if (entries.length >= maxFiles) {
      browseTruncated = true;
      break;
    }
    cursor = page.nextCursor;
  }

  const allPaths = new Set(entries.map(e => e.path));
  const largeNotes = [];
  const untitledNotes = [];
  const staleInboxDrafts = [];
  const brokenSupersedes = [];
  const titleGroups = new Map();
  const trustTierCounts = { user: 0, agent: 0, external: 0, unspecified: 0 };
  let totalInboxDrafts = 0;
  let totalBytesRead = 0;
  let byteBudgetExhausted = false;

  const checkInboxDateFallback = (filePath) => {
    const dateStr = DATE_PREFIX_RE.exec(filePath)?.[1] || '';
    const dateMs = parseYmdUtcMs(dateStr);
    if (dateMs !== null) {
      const ageDays = Math.floor((nowMs - dateMs) / 86_400_000);
      if (ageDays >= staleDraftDays) {
        staleInboxDrafts.push({ path: filePath, createdAt: dateStr, ageDays });
      }
    }
  };

  for (const entry of entries) {
    checkSignal(signal);
    if (entry.size >= largeNoteBytes) {
      largeNotes.push({ path: entry.path, size: entry.size });
    }
    const baseName = path.posix.basename(entry.path);
    if (UNTITLED_RE.test(baseName)) {
      untitledNotes.push({ path: entry.path, size: entry.size });
    }

    const inInbox = isInboxPath(entry.path);
    if (inInbox) totalInboxDrafts++;

    if (entry.size > store.limits.maxBytes) {
      if (inInbox) checkInboxDateFallback(entry.path);
      continue;
    }
    if (totalBytesRead + entry.size > maxTotalBytes) {
      byteBudgetExhausted = true;
      if (inInbox) checkInboxDateFallback(entry.path);
      continue;
    }

    let note;
    try {
      note = await store.read(entry.path);
    } catch (error) {
      if (error?.status === 404 || error?.status === 413) continue;
      throw error;
    }
    totalBytesRead += Buffer.byteLength(note.text, 'utf8');

    const parsed = parseFrontmatter(note.text);
    const tier = normalizeTrustTier(parsed.data?.trust_tier, { filePath: entry.path, strict: false });
    if (tier && Object.hasOwn(trustTierCounts, tier)) {
      trustTierCounts[tier]++;
    } else {
      trustTierCounts.unspecified++;
    }
    if (inInbox) {
      const fmDate = typeof parsed.data?.created_at === 'string'
        ? parsed.data.created_at.trim()
        : (parsed.data?.created_at instanceof Date ? parsed.data.created_at.toISOString().slice(0, 10) : '');
      const dateStr = YMD_RE.test(fmDate) ? fmDate : (DATE_PREFIX_RE.exec(entry.path)?.[1] || '');
      const dateMs = parseYmdUtcMs(dateStr);
      if (dateMs !== null) {
        const ageDays = Math.floor((nowMs - dateMs) / 86_400_000);
        if (ageDays >= staleDraftDays) {
          staleInboxDrafts.push({ path: entry.path, createdAt: dateStr, ageDays });
        }
      }
    } else if (!isReservedRootPath(entry.path) && parsed.data?.status !== 'archived') {
      const title = deriveTitle(parsed.data, parsed.body, entry.path);
      const key = normalizeTitleKey(title);
      if (key) {
        const existing = titleGroups.get(key);
        if (existing) {
          existing.paths.push(entry.path);
        } else {
          titleGroups.set(key, { title, paths: [entry.path] });
        }
      }
    }

    if (Array.isArray(parsed.data?.supersedes)) {
      for (const rawTarget of parsed.data.supersedes) {
        if (typeof rawTarget !== 'string' || !rawTarget.trim()) continue;
        const target = rawTarget.trim();
        let valid = true;
        try {
          store.parts(target);
        } catch {
          valid = false;
        }
        if (!valid) {
          brokenSupersedes.push({ path: entry.path, missingTarget: target });
          continue;
        }
        if (allPaths.has(target)) continue;
        if (!browseTruncated) {
          brokenSupersedes.push({ path: entry.path, missingTarget: target });
          continue;
        }
        try {
          await store.read(target);
        } catch (error) {
          if (error?.status === 404 || error?.status === 400) {
            brokenSupersedes.push({ path: entry.path, missingTarget: target });
          } else {
            throw error;
          }
        }
      }
    }
  }

  largeNotes.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path));
  staleInboxDrafts.sort((a, b) => b.ageDays - a.ageDays || a.path.localeCompare(b.path));
  const duplicateTitles = [...titleGroups.values()]
    .filter(group => group.paths.length >= 2)
    .map(group => ({ title: group.title, paths: group.paths.sort((a, b) => a.localeCompare(b)) }));

  return {
    scannedFiles: entries.length,
    truncated: browseTruncated || byteBudgetExhausted,
    bytesRead: totalBytesRead,
    byteBudgetExhausted,
    summary: {
      totalInboxDrafts,
      staleDraftCount: staleInboxDrafts.length,
      duplicateTitleGroups: duplicateTitles.length,
      brokenSupersedesCount: brokenSupersedes.length,
      largeNotesCount: largeNotes.length,
      untitledCount: untitledNotes.length,
      trustTierCounts,
    },
    staleInboxDrafts,
    duplicateTitles,
    brokenSupersedes,
    largeNotes,
    untitledNotes,
  };
}
