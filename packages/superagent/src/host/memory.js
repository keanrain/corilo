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
    if (!lst.isFile() || lst.nlink !== 1) throw fail('记忆文件必须是独立的普通文件');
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

export function appendMemorySection(currentContent, { section = 'Notes', entry } = {}) {
  const cleanEntry = typeof entry === 'string' ? entry.trim() : '';
  if (!cleanEntry) throw fail('追加的记忆内容不能为空');
  const cleanSection = (typeof section === 'string' && section.trim()) ? section.trim().slice(0, 80) : 'Notes';
  const base = typeof currentContent === 'string' ? currentContent.replace(/\r\n/g, '\n') : '';
  const dateTag = new Date().toISOString().slice(0, 10);
  const bullet = cleanEntry.startsWith('- ') ? cleanEntry : `- [${dateTag}] ${cleanEntry}`;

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

export function memoryPromptExcerpt(content, maxChars = 2400) {
  if (!content || typeof content !== 'string') return '';
  const trimmed = content.trim();
  if (!trimmed) return '';
  if ([...trimmed].length <= maxChars) return trimmed;
  return `${[...trimmed].slice(0, maxChars).join('')}\n\n...(truncated; use superagent_memory_read for full memory)`;
}
