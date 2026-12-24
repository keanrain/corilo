import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { NotesStore } from '../storage.mjs';
import { listPage, searchNotes, libraryLimits, diversifySearchItems, orderEdgeWeighted } from '../library.mjs';
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'corilo-library-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, store: await NotesStore.open(root) };
}
const status = code => error => error.status === code;

test('metadata keyset browsing covers >2000 notes and >8MiB without reading bodies', async t => {
  const { root, store } = await fixture(t);
  await Promise.all(Array.from({ length: 2105 }, (_, i) => fs.writeFile(path.join(root, `${String(i).padStart(4, '0')}.md`), 'x'.repeat(4096))));
  store.readFile = () => { throw new Error('metadata must not read a body'); };
  const collected = []; let cursor = null, page;
  do {
    page = await listPage(store, { cursor });
    assert.ok(page.items.length <= 100);
    collected.push(...page.items.map(item => item.path)); cursor = page.nextCursor;
  } while (page.hasMore);
  assert.equal(collected.length, 2105); assert.equal(new Set(collected).size, 2105);
  assert.deepEqual(collected, [...collected].sort());
  assert.equal(page.nextCursor, null);
  const filtered = await listPage(store, { query: '210' });
  assert.deepEqual(filtered.items.map(x => x.path), ['0210.md', '1210.md', '2100.md', '2101.md', '2102.md', '2103.md', '2104.md']);
});

test('packaged ripgrep finds captured Chinese and English bodies with accurate lines and safe literal queries', async t => {
  const { root, store } = await fixture(t);
  const capture = await store.create({ text: '第一行\r\n今天见到蓝鲸 Alpha. [literal]\r\n末行' });
  await fs.writeFile(path.join(root, 'Alpha.md'), 'other\nALPHA again\n');
  const chinese = await searchNotes(store, { query: '蓝鲸' });
  assert.equal(chinese.truncated, false);
  assert.deepEqual(chinese.items, [{ path: capture.path, line: 2, text: '今天见到蓝鲸 Alpha. [literal]', kind: 'content' }]);
  const english = await searchNotes(store, { query: 'alpha' });
  assert.ok(english.items.some(x => x.path === 'Alpha.md' && x.kind === 'filename'));
  assert.ok(english.items.some(x => x.path === 'Alpha.md' && x.line === 2));
  assert.ok(english.items.some(x => x.path === capture.path && x.line === 2));
  assert.equal((await searchNotes(store, { query: '[literal]' })).items.length, 1);
  assert.equal((await searchNotes(store, { query: '--glob' })).items.length, 0);
  assert.deepEqual(await searchNotes(store, { query: 'absent' }), { items: [], truncated: false });
});

test('search results have explicit truncation and snippets around matches on long lines', async t => {
  const { root, store } = await fixture(t);
  await fs.writeFile(path.join(root, 'many.md'), Array.from({ length: 103 }, () => 'x'.repeat(500) + '蓝鲸' + 'z'.repeat(500)).join('\n'));
  const result = await searchNotes(store, { query: '蓝鲸' });
  assert.equal(result.items.length, 100); assert.equal(result.truncated, true);
  assert.ok(result.items.every(x => x.text.includes('蓝鲸') && x.text.length <= 242));
  assert.equal(result.items[99].line, 100);
});

test('common literal characters produce bounded positions instead of repeated match payloads', async t => {
  const { root, store } = await fixture(t);
  await fs.writeFile(path.join(root, 'lines.md'), Array.from({ length: 103 }, () => 'a'.repeat(4096)).join('\n'));
  const result = await store.search({ query: 'a' });
  assert.equal(result.items.length, 100);
  assert.equal(result.truncated, true);
  assert.equal(result.items[99].line, 100);
  assert.ok(result.items.every(item => item.text.length <= 242));
  await fs.writeFile(path.join(root, 'literal.md'), 'prefix [a].* suffix');
  const literal = await store.search({ query: '[a].*' });
  assert.deepEqual(literal.items, [{ path: 'literal.md', line: 1, text: 'prefix [a].* suffix', kind: 'content' }]);
});

test('browsing and search reject links, invalid cursors and cancellation without partial success', async t => {
  const { root, store } = await fixture(t);
  await fs.writeFile(path.join(root, 'safe.md'), 'safe');
  await fs.symlink(path.join(root, 'safe.md'), path.join(root, 'link.md'));
  for (const operation of [listPage, (s, o) => searchNotes(s, { ...o, query: 'safe' })]) await assert.rejects(operation(store), status(400));
  await fs.rm(path.join(root, 'link.md'));
  await fs.link(path.join(root, 'safe.md'), path.join(root, 'hard.md'));
  await assert.rejects(listPage(store), status(400)); await fs.rm(path.join(root, 'hard.md'));
  await assert.rejects(listPage(store, { cursor: '../bad.md' }), status(400));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(listPage(store, { signal: controller.signal }), status(409));
  await assert.rejects(searchNotes(store, { query: 'safe', signal: controller.signal }), status(409));
  await assert.rejects(searchNotes(store, { query: '' }), status(400));
  await fs.writeFile(path.join(root, 'large.md'), Buffer.alloc(store.limits.maxBytes + 1));
  assert.equal((await listPage(store)).items.length, 2);
  await assert.rejects(searchNotes(store, { query: 'safe' }), status(413));
});

test('scan ceilings are explicit and hidden files are excluded', async t => {
  const { root, store } = await fixture(t);
  await fs.mkdir(path.join(root, '.private'));
  await fs.writeFile(path.join(root, '.private', 'secret.md'), 'secret');
  assert.deepEqual((await listPage(store)).items, []);
  for (let offset = 0; offset < libraryLimits.maxEntries; offset += 100)
    await Promise.all(Array.from({ length: 100 }, (_, i) => fs.writeFile(path.join(root, `${offset + i}.txt`), '')));
  await assert.rejects(listPage(store), status(413));
});

test('body search passes the old 8MiB cliff and fails explicitly at its own 64MiB ceiling', async t => {
  const { root, store } = await fixture(t);
  const body = 'x'.repeat(900 * 1024);
  await Promise.all(Array.from({ length: 10 }, (_, i) => fs.writeFile(path.join(root, `${i}.md`), body)));
  const capture = await store.create({ text: '蓝鲸' });
  assert.equal((await searchNotes(store, { query: '蓝鲸' })).items[0].path, capture.path);
  await Promise.all(Array.from({ length: 64 }, (_, i) => fs.writeFile(path.join(root, `large-${i}.md`), body)));
  await assert.rejects(searchNotes(store, { query: '蓝鲸' }), status(413));
});

test('streaming search supports multi-word and CJK queries, reads only matched files for snippets, and rejects links', async t => {
  const { root, store } = await fixture(t);
  await fs.mkdir(path.join(root, '项目'), { recursive: true });
  await fs.writeFile(path.join(root, '项目', '蓝鲸架构计划.md'), '第一行\n第二行包含 蓝鲸引擎 设计\n第三行\n');
  for (let i = 0; i < 8; i++) {
    await fs.writeFile(path.join(root, `other-${i}.md`), `unrelated line ${i}\n`.repeat(50));
  }
  await fs.writeFile(path.join(root, 'z-match.md'), 'alpha\n这里是蓝鲸引擎的另一处\nomega\n');

  // Track per-file readFile calls: unmatched files are read once (for streaming), matched files twice (stream + snippet).
  const readCounts = new Map();
  const origReadFile = store.readFile.bind(store);
  store.readFile = async filename => {
    const rel = path.relative(root, filename).split(path.sep).join('/');
    readCounts.set(rel, (readCounts.get(rel) || 0) + 1);
    return origReadFile(filename);
  };

  const cjkContent = await searchNotes(store, { query: '蓝鲸引擎' });
  assert.equal(cjkContent.truncated, false);
  assert.deepEqual(cjkContent.items, [
    { path: 'z-match.md', line: 2, text: '这里是蓝鲸引擎的另一处', kind: 'content' },
    { path: '项目/蓝鲸架构计划.md', line: 2, text: '第二行包含 蓝鲸引擎 设计', kind: 'content' },
  ]);
  for (let i = 0; i < 8; i++) {
    assert.equal(readCounts.get(`other-${i}.md`), 1, `unmatched file other-${i}.md must not be re-read for snippets`);
  }
  assert.equal(readCounts.get('z-match.md'), 2);
  assert.equal(readCounts.get('项目/蓝鲸架构计划.md'), 2);

  // Multi-word and CJK filename matching across folder + basename.
  const multiWord = await searchNotes(store, { query: '项目 蓝鲸' });
  assert.ok(multiWord.items.some(item => item.kind === 'filename' && item.path === '项目/蓝鲸架构计划.md'));

  // Hardlink safety remains enforced during streaming search.
  await fs.link(path.join(root, 'z-match.md'), path.join(root, 'hard-copy.md'));
  await assert.rejects(searchNotes(store, { query: '蓝鲸引擎' }), status(400));
});

test('early-exit truncation handles >101 matches across many streamed files without EPIPE/ECONNRESET or unhandled rejection', async t => {
  const { root, store } = await fixture(t);
  const line = `${'padding-'.repeat(40)}early-exit-needle\n`;
  const chunk = line.repeat(40);
  await Promise.all(
    Array.from({ length: 40 }, (_, i) => fs.writeFile(path.join(root, `batch-${String(i).padStart(3, '0')}.md`), chunk)),
  );
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  const result = await searchNotes(store, { query: 'early-exit-needle' });
  assert.equal(result.items.length, libraryLimits.results);
  assert.equal(result.truncated, true);
  assert.ok(result.items.every(item => item.kind === 'content' && item.text.includes('early-exit-needle')));
  assert.equal(unhandled.length, 0, 'must not trigger UnhandledPromiseRejection');
});

test('filename-saturation short-circuits before reading bodies or spawning ripgrep', async t => {
  const { root, store } = await fixture(t);
  const total = libraryLimits.results + 5;
  await Promise.all(
    Array.from({ length: total }, (_, i) => fs.writeFile(path.join(root, `sat-target-${String(i).padStart(3, '0')}.md`), 'body text')),
  );
  let reads = 0;
  store.readFile = async () => {
    reads++;
    throw new Error('filename saturation must short-circuit before reading bodies');
  };

  const result = await searchNotes(store, { query: 'sat-target' });
  assert.equal(reads, 0);
  assert.equal(result.items.length, libraryLimits.results);
  assert.equal(result.truncated, true);
  assert.ok(result.items.every(item => item.kind === 'filename' && item.line === null));
  assert.equal(result.items[0].path, 'sat-target-000.md');
  assert.equal(result.items[libraryLimits.results - 1].path, `sat-target-${String(libraryLimits.results - 1).padStart(3, '0')}.md`);
});

test('writeChunk returns false immediately if stdin closes synchronously during write() without hanging', async () => {
  const { EventEmitter } = await import('node:events');
  const { startRipgrep } = await import('../library.mjs');

  for (const mode of ['close-event', 'destroyed-flag', 'ended-flag', 'epipe-event']) {
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.pid = 0;
    child.kill = () => {};
    child.stdout = Object.assign(new EventEmitter(), { setEncoding() {}, destroy() {} });
    child.stderr = Object.assign(new EventEmitter(), { resume() {}, destroy() {} });
    child.stdin = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
      destroy() { this.destroyed = true; },
      end() { this.writableEnded = true; },
      write() {
        if (mode === 'close-event') {
          this.emit('close');
        } else if (mode === 'destroyed-flag') {
          this.destroyed = true;
        } else if (mode === 'ended-flag') {
          this.writableEnded = true;
        } else if (mode === 'epipe-event') {
          this.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
        }
        return false;
      },
    });

    const rg = startRipgrep('needle', undefined, () => 10_000, () => child);
    const started = Date.now();
    const ok = await rg.writeChunk('chunk data');
    const elapsed = Date.now() - started;

    assert.equal(ok, false, `${mode}: writeChunk must return false`);
    assert.ok(elapsed < 500, `${mode}: writeChunk must return immediately, took ${elapsed}ms`);

    child.emit('close', 0);
    assert.deepEqual(await rg.done, []);
  }
});

test('diversifySearchItems caps prioritized hits per file and orderEdgeWeighted arranges top ranks at edges', () => {
  const noisy = Array.from({ length: 10 }, (_, i) => ({ path: 'a.md', line: i + 1, kind: 'content', text: `hit ${i}` }));
  const others = ['b.md', 'c.md', 'd.md', 'e.md'].map(file => ({ path: file, line: 1, kind: 'content', text: file }));
  const diversified = diversifySearchItems([...noisy, ...others], { maxPerFile: 2 });
  assert.equal(diversified.length, 14);
  assert.deepEqual(
    diversified.slice(0, 6).map(x => `${x.path}:${x.line}`),
    ['a.md:1', 'a.md:2', 'b.md:1', 'c.md:1', 'd.md:1', 'e.md:1'],
  );
  assert.deepEqual(diversified.slice(6).map(x => x.line), [3, 4, 5, 6, 7, 8, 9, 10]);

  const ranked = [0, 1, 2, 3, 4, 5];
  assert.deepEqual(orderEdgeWeighted(ranked, { windowSize: 12 }), [0, 2, 4, 5, 3, 1]);
  assert.deepEqual(orderEdgeWeighted([0, 1, 2]), [0, 1, 2]);
  assert.deepEqual(orderEdgeWeighted([0, 1, 2, 3, 4, 5], { windowSize: 4 }), [0, 2, 3, 1, 4, 5]);
});



