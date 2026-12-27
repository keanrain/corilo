import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Tools from '@deepseek-ai/dsh-tools';
import { SessionDataService } from '@deepseek-ai/dsh-session-data';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import { NativeToolRegistry, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline';
import { NotesStore } from '../storage.mjs';
import { verifyCitations, diagnoseLibrary } from '../audit.mjs';
import * as notes from '../index.mjs';

test('verifyCitations verifies exact, normalized, line window, mismatch, file_exists, missing, and invalid paths', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-audit-cite-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await NotesStore.open(root);

  await store.save({
    path: 'concepts/dual-brain.md',
    expected: null,
    text: [
      '---',
      'title: Dual Brain',
      '---',
      '',
      '> Fast brain scores options quickly.',
      '',
      'Slow brain synthesizes across documents.',
      'Line eight exact marker.',
    ].join('\n'),
  });

  const report = await verifyCitations(store, {
    claims: [
      { path: 'concepts/dual-brain.md', quote: 'Line eight exact marker.', line: 8 },
      { path: 'concepts/dual-brain.md', quote: 'fast   brain scores   options quickly.' },
      { path: 'concepts/dual-brain.md', quote: 'Line eight exact marker.', line: 1 },
      { path: 'concepts/dual-brain.md', quote: 'Line eight exact marker.', line: 99 },
      { path: 'concepts/dual-brain.md', quote: 'nonexistent claim text', line: 5 },
      { path: 'concepts/dual-brain.md' },
      { path: 'missing/note.md', quote: 'anything' },
      { path: '../secret.md', quote: 'leak?' },
      { path: 'concepts/dual-brain.md', line: 99 },
      { path: 'concepts/dual-brain.md', quote: 'Fast brain scores options quickly. Slow brain synthesizes across documents.' },
    ],
  });

  assert.equal(report.total, 10);
  assert.equal(report.verifiedCount, 6);
  assert.equal(report.failedCount, 4);
  assert.equal(report.allVerified, false);

  const [exact, norm, moved, oob, mismatch, exists, missing, invalid, oobNoQuote, multiLine] = report.results;
  assert.equal(exact.verified, true);
  assert.equal(exact.status, 'exact');
  assert.equal(exact.matchedLine, 8);
  assert.equal(exact.lineMismatch, undefined);

  assert.equal(norm.verified, true);
  assert.equal(norm.status, 'normalized_match');
  assert.equal(norm.matchedLine, 5);

  assert.equal(moved.verified, true);
  assert.equal(moved.status, 'exact');
  assert.equal(moved.lineMismatch, true);
  assert.equal(moved.matchedLine, 8);

  assert.equal(oob.verified, true);
  assert.equal(oob.status, 'exact');
  assert.equal(oob.lineMismatch, true);
  assert.equal(oob.lineOutOfRange, true);
  assert.equal(oob.matchedLine, 8);
  assert.equal(oob.totalLines, 8);

  assert.equal(oobNoQuote.verified, false);
  assert.equal(oobNoQuote.status, 'line_out_of_range');
  assert.equal(oobNoQuote.totalLines, 8);

  assert.equal(multiLine.verified, true);
  assert.equal(multiLine.status, 'normalized_match');
  assert.equal(multiLine.matchedLine, 5);

  assert.equal(mismatch.verified, false);
  assert.equal(mismatch.status, 'quote_mismatch');
  assert.ok(mismatch.actualSnippet.includes('Fast brain'));

  assert.equal(exists.verified, true);
  assert.equal(exists.status, 'file_exists');
  assert.ok(exists.version);

  assert.equal(missing.verified, false);
  assert.equal(missing.status, 'missing_file');

  assert.equal(invalid.verified, false);
  assert.equal(invalid.status, 'invalid_path');
  assert.ok(!JSON.stringify(invalid).includes(root), 'must not leak host root path');

  await assert.rejects(() => verifyCitations(store, { claims: [] }), { status: 400 });
  await assert.rejects(() => verifyCitations(store, { claims: Array.from({ length: 21 }, () => ({ path: 'a.md' })) }), { status: 400 });
  await assert.rejects(() => verifyCitations(store, { claims: [{ path: '' }] }), { status: 400 });
  await assert.rejects(() => verifyCitations(store, { claims: [{ path: 'concepts/dual-brain.md', line: 0 }] }), { status: 400 });
});

test('diagnoseLibrary detects stale drafts, duplicate canonical titles, broken supersedes, large notes, and untitled notes', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-audit-diag-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await NotesStore.open(root);

  const nowMs = Date.UTC(2026, 11, 24);

  // Stale vs fresh drafts in inbox/
  await store.save({
    path: 'inbox/2026-12-01-old-idea.md',
    expected: null,
    text: '---\ntitle: Shared Concept\nstatus: draft\ncreated_at: 2026-12-01\n---\nOld draft.\n',
  });
  await store.save({
    path: 'inbox/2026-12-20-fresh-idea.md',
    expected: null,
    text: '---\ntitle: Fresh Idea\nstatus: draft\n---\nFresh draft.\n',
  });

  // Duplicate canonical titles (must exclude inbox/, Chat.md, Later.md, status: archived)
  await store.save({
    path: 'concepts/shared-a.md',
    expected: null,
    text: '---\ntitle: Shared Concept\nstatus: canonical\n---\nVersion A.\n',
  });
  await store.save({
    path: 'concepts/shared-b.md',
    expected: null,
    text: '---\ntitle: shared-concept!\nstatus: canonical\n---\nVersion B.\n',
  });
  await store.save({
    path: 'concepts/shared-archived.md',
    expected: null,
    text: '---\ntitle: Shared Concept\nstatus: archived\n---\nOld archived.\n',
  });
  await store.save({
    path: 'Chat.md',
    expected: null,
    text: '---\ntitle: Shared Concept\n---\nChat log.\n',
  });
  await store.save({
    path: 'Later.md',
    expected: null,
    text: '---\ntitle: Shared Concept\n---\nLater queue.\n',
  });

  // Broken and valid supersedes links
  await store.save({
    path: 'decisions/v2.md',
    expected: null,
    text: '---\ntitle: Decision V2\nstatus: canonical\nsupersedes:\n  - concepts/shared-archived.md\n  - concepts/does-not-exist.md\n  - ../escape.md\n---\nUpdated decision.\n',
  });

  // Untitled note and large note (use threshold 2048 for fast deterministic test)
  await store.save({
    path: '未命名 2.md',
    expected: null,
    text: 'Quick untitled scratch.\n',
  });
  await mkdir(path.join(root, 'archive'), { recursive: true });
  await writeFile(path.join(root, 'archive/big.md'), 'x'.repeat(2500), 'utf8');

  const report = await diagnoseLibrary(store, {
    staleDraftDays: 14,
    largeNoteBytes: 2048,
    nowMs,
  });

  assert.equal(report.truncated, false);
  assert.equal(report.summary.totalInboxDrafts, 2);
  assert.equal(report.summary.staleDraftCount, 1);
  assert.deepEqual(report.staleInboxDrafts.map(d => d.path), ['inbox/2026-12-01-old-idea.md']);
  assert.equal(report.staleInboxDrafts[0].ageDays, 23);

  assert.equal(report.summary.duplicateTitleGroups, 1);
  assert.deepEqual(report.duplicateTitles[0].paths, ['concepts/shared-a.md', 'concepts/shared-b.md']);

  assert.equal(report.summary.brokenSupersedesCount, 2);
  assert.deepEqual(
    report.brokenSupersedes.map(item => item.missingTarget).sort(),
    ['../escape.md', 'concepts/does-not-exist.md'],
  );

  assert.equal(report.summary.largeNotesCount, 1);
  assert.equal(report.largeNotes[0].path, 'archive/big.md');

  assert.equal(report.summary.untitledCount, 1);
  assert.equal(report.untitledNotes[0].path, '未命名 2.md');
});

test('real Cordis pipeline enforces module switches, exposes identity toolModules, and runs audit tools', async (t) => {
  const boot = async (extraConfig = {}) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-audit-cordis-'));
    const ctx = new Context();
    const routes = new Map();
    ctx.provide('connection');
    ctx.set('connection', { fetch: { register(def) { routes.set(def.path, def); return () => routes.delete(def.path); } } });
    await ctx.plugin(SessionDataService);
    await ctx.plugin(SessionProjections);
    await ctx.plugin(SystemPrompt);
    await ctx.plugin(Tools);
    ctx.tools.setRoot(new NativeToolRegistry());
    const fiber = await ctx.plugin(notes, { root, ...extraConfig });
    const cleanup = async () => {
      await ctx.fiber.dispose();
      await rm(root, { recursive: true, force: true });
    };
    return { ctx, root, routes, fiber, cleanup };
  };

  const readIdentity = async (env) => {
    const res = await env.routes.get('/api/corilo-notes/identity').fetch(new Request('http://localhost/api/corilo-notes/identity', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }));
    assert.equal(res.status, 200);
    return res.json();
  };

  // 1. Default: core (9) + ingestion (3) = 12 tools, audit off
  {
    const env = await boot();
    t.after(env.cleanup);
    assert.equal(env.ctx.tools.getAll().length, 12);
    assert.ok(env.ctx.tools.getAll().some(tool => tool.name === 'corilo_notes_stage_draft'));
    assert.ok(!env.ctx.tools.getAll().some(tool => tool.name === 'corilo_notes_verify_citations'));
    assert.ok(!env.ctx.tools.getAll().some(tool => tool.name === 'corilo_notes_diagnose'));
    const identity = await readIdentity(env);
    assert.deepEqual(identity.value.toolModules, { core: true, ingestion: true, audit: false });
  }

  // 2. Minimal: core only (9 tools)
  {
    const env = await boot({ enableIngestionTools: false, enableAuditTools: false });
    t.after(env.cleanup);
    assert.equal(env.ctx.tools.getAll().length, 9);
    assert.ok(!env.ctx.tools.getAll().some(tool => tool.name === 'corilo_notes_stage_draft'));
    assert.ok(!env.ctx.tools.getAll().some(tool => tool.name === 'corilo_notes_diagnose'));
    const identity = await readIdentity(env);
    assert.deepEqual(identity.value.toolModules, { core: true, ingestion: false, audit: false });
  }

  // 3. Full: core (9) + ingestion (3) + audit (2) = 14 tools, end-to-end execution + clean unload
  {
    const env = await boot({ enableIngestionTools: true, enableAuditTools: true });
    t.after(env.cleanup);
    assert.equal(env.ctx.tools.getAll().length, 14);
    const identity = await readIdentity(env);
    assert.deepEqual(identity.value.toolModules, { core: true, ingestion: true, audit: true });

    const pipeline = new ToolExecutionPipeline(env.ctx, env.ctx.tools);
    let callId = 0;
    const call = async (name, args) => {
      const prepared = await pipeline.prepare({ callId: String(++callId), name, arguments: args, signal: new AbortController().signal });
      const dispatched = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
      return pipeline.complete(prepared.exec, dispatched);
    };

    const saved = await call('corilo_notes_save', { path: 'concepts/test.md', text: '---\ntitle: Test Note\n---\nCitation target phrase.\n', expected: null });
    assert.equal(saved.isError, false);

    const verified = await call('corilo_notes_verify_citations', {
      claims: [{ path: 'concepts/test.md', quote: 'Citation target phrase.', line: 4 }],
    });
    assert.equal(verified.isError, false, JSON.stringify(verified));
    assert.equal(verified.value.allVerified, true);
    assert.equal(verified.value.results[0].status, 'exact');

    const diagnosed = await call('corilo_notes_diagnose', { stale_draft_days: 7 });
    assert.equal(diagnosed.isError, false, JSON.stringify(diagnosed));
    assert.equal(diagnosed.value.scannedFiles, 1);
    assert.equal(diagnosed.value.summary.duplicateTitleGroups, 0);

    await env.fiber.dispose();
    assert.equal(env.ctx.tools.getAll().length, 0);
  }
});

test('diagnoseLibrary enforces maxTotalBytes budget and verifyCitations returns null matchedLine instead of fabricating line 1', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-audit-budget-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await NotesStore.open(root);

  const nowMs = Date.UTC(2026, 11, 24);
  await store.save({ path: 'a.md', expected: null, text: 'a'.repeat(800) });
  await store.save({ path: 'b.md', expected: null, text: 'b'.repeat(800) });
  await store.save({ path: 'inbox/2026-12-01-budget-old.md', expected: null, text: 'c'.repeat(800) });

  const budgeted = await diagnoseLibrary(store, {
    staleDraftDays: 14,
    maxTotalBytes: 1024,
    nowMs,
  });
  assert.equal(budgeted.byteBudgetExhausted, true);
  assert.equal(budgeted.truncated, true);
  assert.ok(budgeted.bytesRead <= 1024);
  assert.equal(budgeted.summary.totalInboxDrafts, 1);
  assert.deepEqual(budgeted.staleInboxDrafts.map(d => d.path), ['inbox/2026-12-01-budget-old.md']);
  await assert.rejects(() => diagnoseLibrary(store, { maxTotalBytes: 512 }), { status: 400 });

  // Quote split across >120 blank lines matches normalized sliceText, yet findNormalizedLine returns null rather than line 1.
  const sparse = ['---', 'title: Sparse', '---', 'start token', ...Array.from({ length: 130 }, () => ''), 'end token'].join('\n');
  await store.save({ path: 'sparse.md', expected: null, text: sparse });
  const cite = await verifyCitations(store, {
    claims: [{ path: 'sparse.md', quote: 'start token end token' }],
  });
  assert.equal(cite.results[0].verified, true);
  assert.equal(cite.results[0].status, 'normalized_match');
  assert.equal(cite.results[0].matchedLine, null);
});

test('diagnoseLibrary counts trust_tier distribution across notes and defaults raw/ to external', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-audit-trust-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await NotesStore.open(root);
  await store.save({ path: 'u.md', expected: null, text: '---\ntrust_tier: user\n---\nuser note' });
  await store.save({ path: 'a.md', expected: null, text: '---\ntrust_tier: agent\n---\nagent note' });
  await store.save({ path: 'raw/ext.md', expected: null, text: '# Raw Clip\nexternal content' });
  await store.save({ path: 'plain.md', expected: null, text: 'no frontmatter' });

  const report = await diagnoseLibrary(store);
  assert.deepEqual(report.summary.trustTierCounts, {
    user: 1,
    agent: 1,
    external: 1,
    unspecified: 1,
  });
});
