import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendMemorySection,
  memoryPromptExcerpt,
  readMemoryFile,
  resolveMemoryPath,
  writeMemoryFile,
} from '../src/host/memory.js';

test('memory resolves default/custom paths and rejects relative paths, non-markdown, traversal, and symlinks', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-mem-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.equal(resolveMemoryPath(dir, ''), join(dir, 'memory.md'));
  assert.equal(resolveMemoryPath(':memory:', ''), ':memory:');
  assert.equal(resolveMemoryPath(dir, join(dir, 'notes', 'custom.md')), join(dir, 'notes', 'custom.md'));

  assert.throws(() => resolveMemoryPath(dir, 'relative/memory.md'), { status: 400 });
  assert.throws(() => resolveMemoryPath(dir, join(dir, 'secret.txt')), { status: 400 });
  assert.throws(() => resolveMemoryPath(dir, `${dir}/../escape.md`), { status: 400 });

  const realTarget = join(dir, 'real.md');
  const linkTarget = join(dir, 'link.md');
  writeFileSync(realTarget, '# real\n');
  symlinkSync(realTarget, linkTarget);
  assert.throws(() => resolveMemoryPath(dir, linkTarget), /符号链接/);
});

test('memory reads, atomically writes, appends sections cleanly, and truncates prompt excerpts', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-mem2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const filePath = resolveMemoryPath(dir, '');
  const empty = readMemoryFile(filePath);
  assert.equal(empty.exists, false);
  assert.equal(empty.content, '');

  let next = appendMemorySection('', { section: 'Preferences', entry: 'Run unit tests after code changes' });
  next = appendMemorySection(next, { section: 'Preferences', entry: 'Use Forest tokens in UI' });
  next = appendMemorySection(next, { section: 'Projects', entry: 'corilo -> /repo/corilo' });

  const written = writeMemoryFile(filePath, next);
  assert.equal(written.exists, true);
  assert.ok(written.bytes > 0);
  assert.match(written.content, /## Preferences/);
  assert.match(written.content, /Run unit tests/);
  assert.match(written.content, /## Projects/);

  const reread = readMemoryFile(filePath);
  assert.equal(reread.content, written.content);

  const excerpt = memoryPromptExcerpt('a'.repeat(500), 100);
  assert.match(excerpt, /truncated/);
});
