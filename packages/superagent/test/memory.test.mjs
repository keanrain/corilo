import test from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SuperagentRuntime, SuperagentStore, createMasterTools } from '../src/host/index.js';
import {
  MAX_MEMORY_BYTES,
  appendMemorySection,
  archiveMemoryEntry,
  correctMemoryEntry,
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
  const broken = join(dir, 'broken.md');
  symlinkSync(join(dir, 'missing.md'), broken);
  assert.throws(() => writeMemoryFile(broken, 'new file'), /符号链接/);
  const hardLink = join(dir, 'hard.md');
  linkSync(realTarget, hardLink);
  assert.throws(() => readMemoryFile(hardLink), /普通文件/);
  const invalid = join(dir, 'invalid.md');
  writeFileSync(invalid, Buffer.from([0xff]));
  assert.throws(() => readMemoryFile(invalid), /UTF-8/);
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

test('readMemoryFile truncates oversized Chinese/emoji memory files strictly on UTF-8 boundaries with zero U+FFFD', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-mem-utf8-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const filePath = resolveMemoryPath(dir, '');
  // Prefix with 1 ASCII byte so 131_072 lands in the middle of a 3-byte Chinese or 4-byte emoji sequence
  const payload = `a${'中文记忆🚀'.repeat(16_000)}`;
  const rawBytes = Buffer.byteLength(payload, 'utf8');
  assert.ok(rawBytes > MAX_MEMORY_BYTES && rawBytes < MAX_MEMORY_BYTES * 2);
  writeFileSync(filePath, payload, 'utf8');

  const result = readMemoryFile(filePath);
  assert.equal(result.exists, true);
  assert.ok(result.bytes <= MAX_MEMORY_BYTES);
  assert.equal(result.content.includes('\uFFFD'), false, 'readMemoryFile must never emit U+FFFD');
  assert.equal(result.content.isWellFormed(), true, 'readMemoryFile must not emit lone surrogates');
  assert.ok(payload.startsWith(result.content));
});

test('the memory update tool never writes a truncated snapshot, even when normalization would shrink it', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'corilo-sa-mem-tool-'));
  const store = new SuperagentStore(':memory:');
  const runtime = new SuperagentRuntime({}, store, { dataRoot });
  t.after(() => {
    runtime.stop();
    store.close();
    rmSync(dataRoot, { recursive: true, force: true });
  });
  const tool = createMasterTools(runtime).find(item => item.name === 'superagent_memory_update');
  const file = join(dataRoot, 'memory.md');
  const prefix = '## Notes\n';
  for (const text of [
    '012345678901234567\r\n'.repeat(6700),
    prefix + '\n'.repeat(MAX_MEMORY_BYTES),
    prefix + 'x'.repeat(MAX_MEMORY_BYTES - prefix.length - 1) + '🚀',
  ]) {
    const original = Buffer.from(text + '\nDO NOT LOSE THIS END\n');
    writeFileSync(file, original);
    assert.equal(runtime.readMemory().truncated, true);
    for (const args of [{}, { mode: 'append' }, { mode: 'replace' }, { mode: 'correct', match: 'Notes' }, { mode: 'archive', match: 'Notes' }]) {
      await assert.rejects(tool.execute({ content: 'New preference', ...args }, {}), { status: 413 });
      assert.deepEqual(readFileSync(file), original);
    }
  }
  writeFileSync(file, 'Full memory\n');
  await tool.execute({ content: 'New preference' }, {});
  assert.match(readFileSync(file, 'utf8'), /^Full memory\n[\s\S]*New preference/);
});

test('runtime.readMemoryMeta returns path and error safely when memory.md is unreadable or symlinked', (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'corilo-sa-mem-meta-'));
  const store = new SuperagentStore(':memory:');
  const runtime = new SuperagentRuntime({}, store, { dataRoot });
  t.after(() => {
    runtime.stop();
    store.close();
    rmSync(dataRoot, { recursive: true, force: true });
  });
  const realTarget = join(dataRoot, 'target.md');
  writeFileSync(realTarget, '# target\n');
  symlinkSync(realTarget, join(dataRoot, 'memory.md'));

  const meta = runtime.readMemoryMeta();
  assert.equal(meta.path, join(dataRoot, 'memory.md'));
  assert.equal(meta.exists, false);
  assert.equal(meta.bytes, 0);
  assert.match(meta.error, /符号链接/);
});

test('memory governance supports active/archived partitioning, correct/archive modes, and automatic dsh-session provenance', async (t) => {
  // 1. appendMemorySection attaches provenance tag once
  const withTag = appendMemorySection('', { section: 'Preferences', entry: 'Reply concisely', sessionId: 'sess-alpha' });
  assert.match(withTag, /Reply concisely <!-- dsh-session:sess-alpha -->/);
  const noDup = appendMemorySection(withTag, {
    section: 'Preferences',
    entry: 'Keep existing <!-- dsh-session:sess-origin -->',
    sessionId: 'sess-other',
  });
  assert.equal((noDup.match(/dsh-session:/g) || []).length, 2);

  // 2. correctMemoryEntry supersedes unique active bullet into ## Archived and rejects 0 / ambiguous matches
  assert.throws(() => correctMemoryEntry(noDup, { match: 'missing-entry', entry: 'x' }), { status: 404 });
  assert.throws(() => correctMemoryEntry(noDup, { match: 'dsh-session', entry: 'x' }), { status: 409 });
  const corrected = correctMemoryEntry(noDup, {
    match: 'Reply concisely',
    entry: 'Reply in concise bullets',
    sessionId: 'sess-beta',
  });
  assert.match(corrected.content, /## Preferences[\s\S]*Reply in concise bullets <!-- dsh-session:sess-beta -->/);
  assert.match(corrected.content, /## Archived[\s\S]*Reply concisely[\s\S]*\[superseded \d{4}-\d{2}-\d{2}\]/);

  // Bullets already inside ## Archived are ignored by active matching
  assert.throws(() => correctMemoryEntry(corrected.content, { match: 'Reply concisely', entry: 'x' }), { status: 404 });

  // 3. archiveMemoryEntry moves active bullet to ## Archived with [archived YYYY-MM-DD]
  const archived = archiveMemoryEntry(corrected.content, { match: 'Keep existing' });
  assert.match(archived.content, /## Archived[\s\S]*Keep existing[\s\S]*\[archived \d{4}-\d{2}-\d{2}\]/);
  assert.throws(() => archiveMemoryEntry(archived.content, { match: 'Keep existing' }), { status: 404 });

  // 4. memoryPromptExcerpt excludes both ## Archived and ## 已归档 sections
  const excerpt = memoryPromptExcerpt(archived.content);
  assert.ok(excerpt.includes('Reply in concise bullets'));
  assert.ok(!excerpt.includes('Reply concisely'));
  assert.ok(!excerpt.includes('Keep existing'));
  assert.match(excerpt, /2 archived item\(s\) omitted/);

  const zhArchived = '# Memory\n\n## Preferences\n- Active pref\n\n## 已归档\n- Old zh pref\n';
  const zhExcerpt = memoryPromptExcerpt(zhArchived);
  assert.ok(zhExcerpt.includes('Active pref'));
  assert.ok(!zhExcerpt.includes('Old zh pref'));
  assert.match(zhExcerpt, /1 archived item\(s\) omitted/);

  const onlyArchived = '## Archived\n- Only old\n';
  assert.match(memoryPromptExcerpt(onlyArchived), /1 archived memory item\(s\)/);
  const headerAndArchived = '# Memory\n\n## Archived\n- Only old\n';
  assert.match(memoryPromptExcerpt(headerAndArchived), /1 archived item\(s\) omitted/);

  // 5. superagent_memory_update tool wires append/correct/archive + exec.agent.id provenance
  const dataRoot = mkdtempSync(join(tmpdir(), 'corilo-sa-mem-gov-'));
  const store = new SuperagentStore(':memory:');
  const runtime = new SuperagentRuntime({}, store, { dataRoot });
  t.after(() => {
    runtime.stop();
    store.close();
    rmSync(dataRoot, { recursive: true, force: true });
  });
  const tool = createMasterTools(runtime).find(item => item.name === 'superagent_memory_update');
  await tool.execute({ mode: 'append', section: 'Preferences', content: 'Prefer morning briefings' }, { agent: { id: 'sess-main-1' } });
  assert.match(runtime.readMemory().content, /Prefer morning briefings <!-- dsh-session:sess-main-1 -->/);

  await tool.execute({ mode: 'correct', match: 'morning briefings', content: 'Prefer evening digests' }, { agent: { id: 'sess-main-2' } });
  const afterCorrect = runtime.readMemory().content;
  assert.match(afterCorrect, /Prefer evening digests <!-- dsh-session:sess-main-2 -->/);
  assert.match(afterCorrect, /## Archived[\s\S]*Prefer morning briefings[\s\S]*\[superseded/);

  await tool.execute({ mode: 'archive', match: 'evening digests' }, { agent: { id: 'sess-main-3' } });
  const afterArchive = runtime.readMemory().content;
  assert.match(afterArchive, /## Archived[\s\S]*Prefer evening digests[\s\S]*\[archived/);

  // 6. Multi-line bullets carry continuation lines into ## Archived and reject targeting Archived on correct
  const multi = [
    '# SuperAgent Personal Memory',
    '',
    '## Preferences',
    '- [2026-12-01] Morning routine',
    '  - detail line one',
    '  - detail line two',
    '- [2026-12-02] Keep untouched',
    '',
  ].join('\n');
  assert.throws(
    () => correctMemoryEntry(multi, { match: 'Morning routine', entry: 'Evening routine', section: 'Archived' }),
    { status: 400 },
  );
  assert.throws(
    () => correctMemoryEntry(multi, { match: 'Morning routine', entry: 'Evening routine', section: '已归档' }),
    { status: 400 },
  );
  const correctedMulti = correctMemoryEntry(multi, { match: 'Morning routine', entry: 'Evening routine' });
  assert.ok(!correctedMulti.content.split('## Archived')[0].includes('detail line one'));
  assert.ok(correctedMulti.content.split('## Archived')[1].includes('  - detail line one'));
  assert.ok(correctedMulti.content.split('## Archived')[1].includes('  - detail line two'));
  const multiExcerpt = memoryPromptExcerpt(correctedMulti.content);
  assert.ok(multiExcerpt.includes('Evening routine'));
  assert.ok(!multiExcerpt.includes('detail line one'));
  assert.match(multiExcerpt, /1 archived item\(s\) omitted/);

  const archivedMulti = archiveMemoryEntry(correctedMulti.content, { match: 'Keep untouched' });
  assert.match(memoryPromptExcerpt(archivedMulti.content), /2 archived item\(s\) omitted/);
});


