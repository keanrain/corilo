import { randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { lstatSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fail } from './store.js';

export const MAX_MEMORY_BYTES = 131_072; // 128 KB

function truncateUtf8Bytes(buf, maxBytes) {
  if (buf.length <= maxBytes) return buf.toString('utf8');
  let end = maxBytes;
  // Walk back past UTF-8 continuation bytes (0b10xxxxxx) so we never split a code point.
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString('utf8');
}

function assertSafeTargetPath(filePath) {
  if (!filePath || typeof filePath !== 'string') throw fail('记忆文件路径无效');
  const trimmed = filePath.trim();
  if (!isAbsolute(trimmed)) throw fail('记忆文件路径必须是绝对路径');
  if (trimmed.split(/[/\\]/).includes('..')) {
    throw fail('记忆文件路径不允许包含父目录跳转（..）');
  }
  const resolved = resolve(trimmed);
  if (!/\.(md|markdown)$/i.test(resolved)) {
    throw fail('记忆文件必须是 Markdown（.md 或 .markdown）文件');
  }
  const lst = lstatSync(resolved, { throwIfNoEntry: false });
  if (lst) {
    if (lst.isSymbolicLink()) throw fail('安全限制：记忆文件不能是符号链接');
    if (lst.isDirectory()) throw fail('记忆文件路径不能指向目录');
    if (!lst.isFile() || lst.nlink > 1) throw fail('记忆文件必须是独立的普通文件');
  }
  return resolved;
}

export function resolveMemoryPath(dataRoot, configuredPath = '') {
  const custom = typeof configuredPath === 'string' ? configuredPath.trim() : '';
  if (custom) {
    return assertSafeTargetPath(custom);
  }
  if (!dataRoot || dataRoot === ':memory:') {
    return ':memory:';
  }
  return assertSafeTargetPath(join(dataRoot, 'memory.md'));
}

export function readMemoryFile(filePath, memoryBuffer = '') {
  if (filePath === ':memory:') {
    const content = typeof memoryBuffer === 'string' ? memoryBuffer : '';
    return {
      path: ':memory:',
      exists: Boolean(content),
      content,
      bytes: Buffer.byteLength(content, 'utf8'),
      updatedAt: null,
    };
  }

  const resolved = assertSafeTargetPath(filePath);
  const st = statSync(resolved, { throwIfNoEntry: false });
  if (!st) {
    return {
      path: resolved,
      exists: false,
      content: '',
      bytes: 0,
      updatedAt: null,
    };
  }

  if (st.size > MAX_MEMORY_BYTES * 2) {
    throw fail('记忆文件体积过大（超过 256 KB 上限）', 413);
  }
  const raw = readFileSync(resolved);
  if (!isUtf8(raw)) throw fail('记忆文件需要使用 UTF-8 编码');
  const content = truncateUtf8Bytes(raw, MAX_MEMORY_BYTES);
  return {
    path: resolved,
    exists: true,
    content,
    truncated: raw.length > MAX_MEMORY_BYTES,
    bytes: Buffer.byteLength(content, 'utf8'),
    updatedAt: st.mtime.toISOString(),
  };
}

export function writeMemoryFile(filePath, content) {
  if (typeof content !== 'string') throw fail('记忆内容必须是字符串');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_MEMORY_BYTES) {
    throw fail(`记忆内容超过 ${Math.floor(MAX_MEMORY_BYTES / 1024)} KB 上限`);
  }

  if (filePath === ':memory:') {
    return {
      path: ':memory:',
      exists: Boolean(content),
      content,
      bytes,
      updatedAt: new Date().toISOString(),
    };
  }

  const resolved = assertSafeTargetPath(filePath);
  const parent = dirname(resolved);
  mkdirSync(parent, { recursive: true });
  const tmpPath = join(parent, `.memory.${randomUUID().slice(0, 8)}.tmp`);
  writeFileSync(tmpPath, content, 'utf8');
  renameSync(tmpPath, resolved);
  const st = statSync(resolved);
  return {
    path: resolved,
    exists: true,
    content,
    bytes,
    updatedAt: st.mtime.toISOString(),
  };
}

export function formatSessionTag(sessionId) {
  if (typeof sessionId !== 'string') return '';
  const clean = sessionId
    .trim()
    .replace(/[\r\n<>]+/g, '')
    .replace(/--+/g, '-')
    .slice(0, 120);
  return clean ? ` <!-- dsh-session:${clean} -->` : '';
}

function isArchivedHeading(line) {
  return /^##\s+(?:Archived|已归档)\s*$/i.test(String(line || '').trim());
}

function findActiveBulletMatches(lines, needle) {
  const needleLower = needle.toLowerCase();
  const matches = [];
  let inArchived = false;
  let currentSection = 'Notes';
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^##\s+/.test(trimmed)) {
      if (isArchivedHeading(trimmed)) {
        inArchived = true;
      } else {
        inArchived = false;
        currentSection = trimmed.slice(3).trim() || 'Notes';
      }
      continue;
    }
    if (/^#\s+/.test(trimmed)) {
      inArchived = false;
      continue;
    }
    if (!inArchived && /^\s*-\s+/.test(lines[i]) && lines[i].toLowerCase().includes(needleLower)) {
      matches.push({ index: i, section: currentSection, line: trimmed });
    }
  }
  return matches;
}

function cleanMatchQuery(match) {
  const clean = typeof match === 'string' ? match.trim() : '';
  if ([...clean].length < 2 || [...clean].length > 200) {
    throw fail('match 关键词需为 2–200 字符的非空字符串', 400);
  }
  return clean;
}

function extractBulletBlock(lines, hitIndex) {
  const headerLine = lines[hitIndex];
  const hitIndent = headerLine.match(/^(\s*)/)[1].length;
  let endIndex = hitIndex + 1;
  const continuationLines = [];
  while (endIndex < lines.length) {
    const raw = lines[endIndex];
    const trimmed = raw.trim();
    if (trimmed === '' || /^#+\s+/.test(trimmed)) break;
    const lineIndent = raw.match(/^(\s*)/)[1].length;
    if (lineIndent <= hitIndent) break;
    const extraIndent = Math.max(2, lineIndent - hitIndent);
    continuationLines.push(`${' '.repeat(extraIndent)}${trimmed}`);
    endIndex += 1;
  }
  lines.splice(hitIndex, endIndex - hitIndex);
  return { headerLine: headerLine.trim(), continuationLines };
}

function sanitizeSectionName(raw, fallback = 'Notes') {
  const clean = typeof raw === 'string' ? raw.replace(/[\r\n]+/g, ' ').trim().slice(0, 80) : '';
  return clean || fallback;
}

export function appendMemorySection(currentContent, { section = 'Notes', entry, sessionId = '' } = {}) {
  const cleanEntry = typeof entry === 'string' ? entry.trim() : '';
  if (!cleanEntry) throw fail('追加的记忆内容不能为空');
  const cleanSection = sanitizeSectionName(section, 'Notes');
  const base = typeof currentContent === 'string' ? currentContent.replace(/\r\n/g, '\n') : '';
  const dateTag = new Date().toISOString().slice(0, 10);
  const suffix = cleanEntry.includes('dsh-session:') ? '' : formatSessionTag(sessionId);
  const bullet = `${cleanEntry.startsWith('- ') ? cleanEntry : `- [${dateTag}] ${cleanEntry}`}${suffix}`;

  const heading = `## ${cleanSection}`;
  const lines = base ? base.split('\n') : ['# SuperAgent Personal Memory'];
  const idx = lines.findIndex((line) => line.trim() === heading);

  if (idx === -1) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
    lines.push(heading, bullet, '');
    return lines.join('\n');
  }

  let insertAt = lines.length;
  for (let i = idx + 1; i < lines.length; i++) {
    if (/^##?\s+/.test(lines[i])) {
      insertAt = i;
      break;
    }
  }
  while (insertAt > idx + 1 && lines[insertAt - 1].trim() === '') {
    insertAt--;
  }
  lines.splice(insertAt, 0, bullet);
  return lines.join('\n').replace(/\n*$/, '\n');
}

export function correctMemoryEntry(currentContent, { match, entry, section, sessionId = '' } = {}) {
  const cleanMatch = cleanMatchQuery(match);
  const cleanEntry = typeof entry === 'string' ? entry.trim() : '';
  if (!cleanEntry) throw fail('更新后的记忆内容不能为空', 400);
  const base = typeof currentContent === 'string' ? currentContent.replace(/\r\n/g, '\n') : '';
  const lines = base ? base.split('\n') : [];
  const matches = findActiveBulletMatches(lines, cleanMatch);
  if (matches.length === 0) {
    throw fail('未在活跃记忆中找到匹配条目，未修改记忆文件', 404);
  }
  if (matches.length > 1) {
    throw fail(`匹配到 ${matches.length} 条活跃记忆，请提供更精确的 match 关键词`, 409);
  }
  const hit = matches[0];
  const targetSection = section !== undefined && typeof section === 'string' && section.trim()
    ? sanitizeSectionName(section, hit.section)
    : sanitizeSectionName(hit.section, 'Notes');
  if (isArchivedHeading(`## ${targetSection}`)) {
    throw fail('mode="correct" 的目标分区不能为 Archived / 已归档，如需归档请使用 mode="archive"', 400);
  }
  const block = extractBulletBlock(lines, hit.index);
  const oldBody = block.headerLine.replace(/^-\s+/, '').trim();
  const dateTag = new Date().toISOString().slice(0, 10);
  const archivedLine = `- ${oldBody} [superseded ${dateTag}]`;
  const archivedEntry = block.continuationLines.length > 0
    ? [archivedLine, ...block.continuationLines].join('\n')
    : archivedLine;

  let next = appendMemorySection(lines.join('\n'), { section: targetSection, entry: cleanEntry, sessionId });
  next = appendMemorySection(next, { section: 'Archived', entry: archivedEntry });
  return { content: next, replacedLine: block.headerLine, archivedLine };
}

export function archiveMemoryEntry(currentContent, { match } = {}) {
  const cleanMatch = cleanMatchQuery(match);
  const base = typeof currentContent === 'string' ? currentContent.replace(/\r\n/g, '\n') : '';
  const lines = base ? base.split('\n') : [];
  const matches = findActiveBulletMatches(lines, cleanMatch);
  if (matches.length === 0) {
    throw fail('未在活跃记忆中找到匹配条目，未修改记忆文件', 404);
  }
  if (matches.length > 1) {
    throw fail(`匹配到 ${matches.length} 条活跃记忆，请提供更精确的 match 关键词`, 409);
  }
  const hit = matches[0];
  const block = extractBulletBlock(lines, hit.index);
  const oldBody = block.headerLine.replace(/^-\s+/, '').trim();
  const dateTag = new Date().toISOString().slice(0, 10);
  const archivedLine = `- ${oldBody} [archived ${dateTag}]`;
  const archivedEntry = block.continuationLines.length > 0
    ? [archivedLine, ...block.continuationLines].join('\n')
    : archivedLine;

  const next = appendMemorySection(lines.join('\n'), { section: 'Archived', entry: archivedEntry });
  return { content: next, archivedLine };
}

export function memoryPromptExcerpt(content, maxChars = 2400) {
  if (!content || typeof content !== 'string') return '';
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const activeLines = [];
  let inArchived = false;
  let archivedCount = 0;
  let indentedArchivedCount = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^##\s+/.test(trimmed)) {
      inArchived = isArchivedHeading(trimmed);
      if (!inArchived) activeLines.push(line);
      continue;
    }
    if (/^#\s+/.test(trimmed)) {
      inArchived = false;
      activeLines.push(line);
      continue;
    }
    if (inArchived) {
      if (/^-\s+/.test(line)) archivedCount++;
      else if (/^\s+-\s+/.test(line)) indentedArchivedCount++;
    } else {
      activeLines.push(line);
    }
  }

  const totalArchived = archivedCount > 0 ? archivedCount : indentedArchivedCount;
  const activeText = activeLines.join('\n').trim();
  if (!activeText) {
    return totalArchived > 0
      ? `_(${totalArchived} archived memory item(s); use superagent_memory_read to view)_`
      : '';
  }
  const chars = [...activeText];
  let excerpt = chars.length <= maxChars
    ? activeText
    : `${chars.slice(0, maxChars).join('')}\n\n...(truncated; use superagent_memory_read for full memory)`;
  if (totalArchived > 0) {
    excerpt += `\n\n_(${totalArchived} archived item(s) omitted; use superagent_memory_read to view)_`;
  }
  return excerpt;
}

