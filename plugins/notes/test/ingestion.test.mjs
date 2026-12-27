import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Tools from '@deepseek-ai/dsh-tools';
import { SessionDataService } from '@deepseek-ai/dsh-session-data';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import { NativeToolRegistry, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline';
import { NotesStore } from '../storage.mjs';
import {
  parseFrontmatter,
  formatFrontmatter,
  stageDraft,
  checkCognitiveConflicts,
  promoteDraft,
} from '../ingestion.mjs';
import { assessCognitiveConflicts } from '../decision.mjs';
import * as notes from '../index.mjs';

test('parseFrontmatter and formatFrontmatter preserve body text and handle plain or malformed Markdown', () => {
  assert.deepEqual(parseFrontmatter('# Plain Heading\nBody'), { data: {}, body: '# Plain Heading\nBody', hasFrontmatter: false });
  const bad = '---\n: [unclosed\n---\nBody';
  assert.equal(parseFrontmatter(bad).hasFrontmatter, false);
  assert.equal(parseFrontmatter(bad).body, bad);

  const formatted = formatFrontmatter({ title: '测试标题', status: 'draft', tags: ['a', 'b'] }, '# 正文\n内容');
  const parsed = parseFrontmatter(formatted);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.data.title, '测试标题');
  assert.equal(parsed.data.status, 'draft');
  assert.deepEqual(parsed.data.tags, ['a', 'b']);
  assert.equal(parsed.body, '# 正文\n内容');
});

test('stageDraft creates draft under inbox/, avoids overwrites on collision, rejects invalid targetHint, and returns relatedDrafts', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-ingest-stage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await NotesStore.open(root);

  const d1 = await stageDraft(store, {
    title: '记忆衰减设计',
    body: '利用 Cordis 生命周期管理记忆衰减。',
    tags: ['cordis', 'memory'],
    domain: 'agent',
    source: 'chat:1',
    targetHint: 'concepts/记忆衰减设计.md',
  });
  assert.match(d1.path, /^inbox\/\d{4}-\d{2}-\d{2}-记忆衰减设计\.md$/);
  assert.equal(d1.status, 'draft');
  assert.equal(d1.targetHint, 'concepts/记忆衰减设计.md');
  assert.match(d1.version, /^[a-f0-9]{64}$/);
  assert.deepEqual(d1.relatedDrafts, []);

  // Second draft with same title must not overwrite d1
  const d2 = await stageDraft(store, {
    title: '记忆衰减设计',
    body: '补充衰减权重公式。',
    tags: ['memory'],
  });
  assert.notEqual(d2.path, d1.path);
  assert.match(d2.path, /^inbox\/\d{4}-\d{2}-\d{2}-记忆衰减设计-2\.md$/);
  assert.ok(d2.relatedDrafts.some(item => item.path === d1.path));

  // Verify d1 content intact and frontmatter is draft
  const readD1 = await store.read(d1.path);
  assert.equal(parseFrontmatter(readD1.text).data.status, 'draft');
  assert.equal(parseFrontmatter(readD1.text).data.target_hint, 'concepts/记忆衰减设计.md');

  // Reject unsafe/reserved targetHint
  await assert.rejects(() => stageDraft(store, { title: 'Bad', body: 'x', targetHint: 'inbox/sub.md' }), { status: 400 });
  await assert.rejects(() => stageDraft(store, { title: 'Bad', body: 'x', targetHint: 'Chat.md' }), { status: 400 });
  await assert.rejects(() => stageDraft(store, { title: 'Bad', body: 'x', targetHint: 'Later.md' }), { status: 400 });
  await assert.rejects(() => stageDraft(store, { title: 'Bad', body: 'x', targetHint: '../escape.md' }), { status: 400 });
});

test('checkCognitiveConflicts detects duplicate title, contrast cues, excludes inbox/Chat/Later, and supports opt-in decisions with sanitized fallback', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-ingest-radar-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await NotesStore.open(root);

  await store.save({
    path: 'concepts/缓存策略.md',
    text: formatFrontmatter({ title: '缓存策略', domain: 'arch', tags: ['cache'], status: 'canonical' }, '我们决定使用 Redis 作为唯一缓存。'),
    expected: null,
  });
  await store.save({
    path: 'concepts/本地存储.md',
    text: formatFrontmatter({ title: '本地存储', domain: 'arch', tags: ['cache', 'sqlite'], status: 'canonical' }, '补充本地存储方案与缓存命中率评估。'),
    expected: null,
  });
  await store.save({
    path: 'inbox/2026-12-24-缓存策略.md',
    text: formatFrontmatter({ title: '缓存策略', status: 'draft' }, 'draft should be ignored'),
    expected: null,
  });
  await store.save({ path: 'Chat.md', text: '# 缓存策略\nchat log ignored', expected: null });
  await store.save({ path: 'Later.md', text: '- [ ] 缓存策略 later ignored', expected: null });

  // Offline heuristic: exact title match -> high, excluded files absent
  const dup = await checkCognitiveConflicts(store, {
    title: '缓存策略',
    text: '我们改为不再使用 Redis，改用本地内存缓存。',
    domain: 'arch',
    tags: ['cache'],
  });
  assert.equal(dup.radarMode, 'heuristic');
  assert.equal(dup.hasHighRiskConflicts, true);
  assert.equal(dup.conflicts[0].path, 'concepts/缓存策略.md');
  assert.equal(dup.conflicts[0].relation, 'duplicate_title');
  assert.equal(dup.conflicts[0].severity, 'high');
  assert.ok(!dup.conflicts.some(c => c.path.startsWith('inbox/') || c.path === 'Chat.md' || c.path === 'Later.md'));

  // Contrast cue with related canonical note -> medium
  const contrast = await checkCognitiveConflicts(store, {
    title: '缓存架构演进',
    text: '我们决定不再依赖外部 Redis，改为本地 SQLite。',
    domain: 'arch',
    tags: ['cache'],
  });
  assert.equal(contrast.hasHighRiskConflicts, false);
  assert.ok(contrast.conflicts.some(c => c.severity === 'medium' && c.relation === 'related_review'));

  // Opt-in Gemini Decisions: high-probability conflict and supersedes
  const mockDecisions = {
    async decide(req) {
      const answers = {};
      const parsed = JSON.parse(req.input);
      parsed.candidates.forEach((cand, i) => {
        if (cand.path === 'concepts/缓存策略.md') {
          answers[`c_${i}_conflict`] = { noul: 0.91, confidence: 0.9 };
          answers[`c_${i}_supersedes`] = { noul: 0.4, confidence: 0.8 };
        } else {
          answers[`c_${i}_conflict`] = { noul: 0.2, confidence: 0.8 };
          answers[`c_${i}_supersedes`] = { noul: 0.83, confidence: 0.85 };
        }
      });
      return { answers };
    },
  };
  const semantic = await checkCognitiveConflicts(store, {
    title: '缓存架构演进',
    text: '改用本地内存替代 Redis 缓存。',
    domain: 'arch',
    tags: ['cache'],
    getDecisions: () => ({ config: { enabled: true, timeoutMs: 2000 }, service: mockDecisions }),
  });
  assert.equal(semantic.radarMode, 'decisions');
  assert.equal(semantic.hasHighRiskConflicts, true);
  assert.equal(semantic.conflicts[0].relation, 'conflict');
  assert.equal(semantic.conflicts[0].severity, 'high');
  assert.ok(semantic.conflicts.some(c => c.relation === 'supersedes' && c.severity === 'high'));

  // Fallback when decision service fails, with sanitized warning log
  const warns = [];
  const secretText = 'SECRET_DRAFT_CONTENT_XYZ';
  const fallback = await checkCognitiveConflicts(store, {
    title: '缓存架构演进',
    text: `决定改为本地存储 ${secretText}`,
    domain: 'arch',
    tags: ['cache'],
    getDecisions: () => ({
      config: { enabled: true, timeoutMs: 2000 },
      service: { decide: async () => { throw new Error(`leak ${secretText}`); } },
      logger: { warn: msg => warns.push(msg) },
    }),
  });
  assert.equal(fallback.radarMode, 'heuristic_fallback');
  assert.equal(warns.length, 1);
  assert.ok(!warns[0].includes(secretText));

  // Direct helper respects disabled flag & medium band
  assert.equal(await assessCognitiveConflicts({ proposed: { title: 'x' }, candidates: [{ path: 'a.md' }], config: { enabled: false }, service: mockDecisions }), null);
  const medium = await assessCognitiveConflicts({
    proposed: { title: 'x' },
    candidates: [{ path: 'a.md', title: 'A' }],
    config: { enabled: true },
    service: { decide: async () => ({ answers: { c_0_conflict: { noul: 0.62 }, c_0_supersedes: { noul: 0.2 } } }) },
  });
  assert.equal(medium.conflicts[0].severity, 'medium');
  assert.equal(medium.conflicts[0].relation, 'possible_conflict');
});

test('promoteDraft enforces preview default, conflict gate, OCC version checks, traversal protection, supersedes, and safe archival', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-ingest-promote-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await NotesStore.open(root);

  await store.save({
    path: 'concepts/旧架构决策.md',
    text: formatFrontmatter({ title: '架构决策', domain: 'system', status: 'canonical' }, '旧版本决定。'),
    expected: null,
  });

  const draft = await stageDraft(store, {
    title: '架构决策',
    body: '新版本决定：替代旧方案。',
    domain: 'system',
    tags: ['arch'],
  });

  // Preview performs zero writes and flags duplicate title conflict
  const preview = await promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'concepts/新架构决策.md',
  });
  assert.equal(preview.mode, 'preview');
  assert.equal(preview.applied, false);
  assert.equal(preview.canApply, false);
  assert.equal(preview.radar.hasHighRiskConflicts, true);
  assert.equal(parseFrontmatter(preview.proposedText).data.status, 'canonical');
  await assert.rejects(() => store.read('concepts/新架构决策.md'), { status: 404 });

  // Apply without acknowledgeConflicts is blocked silently with zero writes
  const blocked = await promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'concepts/新架构决策.md',
    mode: 'apply',
  });
  assert.equal(blocked.applied, false);
  assert.equal(blocked.blockedByConflicts, true);
  await assert.rejects(() => store.read('concepts/新架构决策.md'), { status: 404 });

  // Reject stale version, invalid source/target paths, and existing target
  await assert.rejects(() => promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: '0'.repeat(64),
    targetPath: 'concepts/新架构决策.md',
    mode: 'apply',
    acknowledgeConflicts: true,
  }), { status: 409 });
  await assert.rejects(() => promoteDraft(store, {
    draftPath: 'concepts/旧架构决策.md',
    draftVersion: draft.version,
    targetPath: 'concepts/其他.md',
  }), { status: 400 });
  await assert.rejects(() => promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'inbox/不能回流.md',
  }), { status: 400 });
  await assert.rejects(() => promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'Later.md',
  }), { status: 400 });
  await assert.rejects(() => promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'concepts/旧架构决策.md',
    mode: 'apply',
    acknowledgeConflicts: true,
  }), { status: 409 });

  // Successful apply with acknowledgeConflicts and supersedes archives draft to .corilo-trash/
  const applied = await promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'concepts/新架构决策.md',
    supersedes: ['concepts/旧架构决策.md'],
    mode: 'apply',
    acknowledgeConflicts: true,
  });
  assert.equal(applied.applied, true);
  assert.equal(applied.draftArchived, true);
  assert.ok(applied.trashPath);
  const canonical = await store.read('concepts/新架构决策.md');
  const meta = parseFrontmatter(canonical.text).data;
  assert.equal(meta.status, 'canonical');
  assert.equal(meta.promoted_from, draft.path);
  assert.deepEqual(meta.supersedes, ['concepts/旧架构决策.md']);
  await assert.rejects(() => store.read(draft.path), { status: 404 });
  assert.ok((await readFile(path.join(root, applied.trashPath), 'utf8')).includes('新版本决定'));

  // keepDraft: true keeps source draft in inbox/
  const draft2 = await stageDraft(store, { title: '独立笔记', body: '内容。' });
  const kept = await promoteDraft(store, {
    draftPath: draft2.path,
    draftVersion: draft2.version,
    targetPath: 'concepts/独立笔记.md',
    mode: 'apply',
    keepDraft: true,
  });
  assert.equal(kept.applied, true);
  assert.equal(kept.draftArchived, false);
  assert.equal((await store.read(draft2.path)).version, draft2.version);

  // Symlink traversal rejected via NotesStore
  const external = await mkdtemp(path.join(os.tmpdir(), 'corilo-ext-'));
  t.after(() => rm(external, { recursive: true, force: true }));
  await symlink(external, path.join(root, 'linked'));
  await assert.rejects(() => promoteDraft(store, {
    draftPath: draft2.path,
    draftVersion: draft2.version,
    targetPath: 'linked/escape.md',
    mode: 'apply',
  }), { status: 400 });
});

test('real Cordis pipeline loads and runs stage_draft, check_conflicts, and promote_draft end-to-end', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-ingest-cordis-'));
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  const fiber = await ctx.plugin(notes, { root });
  assert.equal(ctx.tools.getAll().length, 12);

  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  let id = 0;
  const call = async (name, args) => {
    const prepared = await pipeline.prepare({ callId: String(++id), name, arguments: args, signal: new AbortController().signal });
    const dispatched = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
    return pipeline.complete(prepared.exec, dispatched);
  };

  const staged = await call('corilo_notes_stage_draft', {
    title: '快慢双脑分工',
    body: '确定性代码守底线，快脑做低延迟判断。',
    tags: ['architecture'],
    domain: 'pa',
  });
  assert.equal(staged.isError, false, JSON.stringify(staged));
  assert.match(staged.value.path, /^inbox\//);

  const checked = await call('corilo_notes_check_conflicts', { draft_path: staged.value.path });
  assert.equal(checked.isError, false, JSON.stringify(checked));
  assert.equal(checked.value.radarMode, 'heuristic');

  const promoted = await call('corilo_notes_promote_draft', {
    draft_path: staged.value.path,
    draft_version: staged.value.version,
    target_path: 'concepts/快慢双脑分工.md',
    mode: 'apply',
  });
  assert.equal(promoted.isError, false, JSON.stringify(promoted));
  assert.equal(promoted.value.applied, true);
  assert.equal(promoted.value.path, 'concepts/快慢双脑分工.md');

  // Auto-attaches dsh-session provenance from exec.agent.id when source is omitted.
  const stageTool = ctx.tools.getAll().find(tool => tool.name === 'corilo_notes_stage_draft');
  const autoDraft = await stageTool.execute(
    { title: '自动溯源草稿', body: '验证会话来源标记。' },
    { agent: { id: 'sess-wave1-42' }, signal: new AbortController().signal },
  );
  const autoContent = await readFile(path.join(root, autoDraft.path), 'utf8');
  assert.equal(parseFrontmatter(autoContent).data.source, 'dsh-session:sess-wave1-42');

  const explicitDraft = await stageTool.execute(
    { title: '显式来源草稿', body: '保留用户指定的来源。', source: 'book:example' },
    { agent: { id: 'sess-wave1-42' }, signal: new AbortController().signal },
  );
  const explicitContent = await readFile(path.join(root, explicitDraft.path), 'utf8');
  assert.equal(parseFrontmatter(explicitContent).data.source, 'book:example');

  await fiber.dispose();
  assert.equal(ctx.tools.getAll().length, 0);
});

test('stageDraft merges embedded YAML frontmatter and rejects frontmatter-only empty body', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-ingest-fm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await NotesStore.open(root);

  await assert.rejects(() => stageDraft(store, {
    title: '空正文草稿',
    body: '---\ncustom: keep\n---\n   \n',
  }), { status: 400 });

  const staged = await stageDraft(store, {
    title: '合并元数据',
    body: '---\ncustom: preserved\nstatus: canonical\n---\n正文内容在这里。\n',
    tags: ['merged'],
  });
  const saved = await store.read(staged.path);
  assert.equal((saved.text.match(/^---\r?\n/gm) || []).length, 2, 'must produce exactly one frontmatter block (opening + closing delimiter)');
  const parsed = parseFrontmatter(saved.text);
  assert.equal(parsed.data.custom, 'preserved');
  assert.equal(parsed.data.status, 'draft');
  assert.equal(parsed.data.title, '合并元数据');
  assert.deepEqual(parsed.data.tags, ['merged']);
  assert.equal(parsed.body.trim(), '正文内容在这里。');
});

test('promoteDraft covers high-risk conflicts named in supersedes, validates missing targets, and optionally archives superseded notes', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-ingest-sup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await NotesStore.open(root);

  await store.save({
    path: 'concepts/policy.md',
    text: formatFrontmatter({ title: '缓存政策', domain: 'arch', status: 'canonical' }, '旧版本政策。'),
    expected: null,
  });
  const draft = await stageDraft(store, {
    title: '缓存政策',
    body: '新版本政策，替代旧版。',
    domain: 'arch',
  });

  // Missing supersedes target surfaced in preview and rejected on apply
  const missingPreview = await promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'concepts/policy-v2.md',
    supersedes: ['concepts/missing.md'],
  });
  assert.equal(missingPreview.canApply, false);
  assert.deepEqual(missingPreview.missingSupersedes, ['concepts/missing.md']);
  await assert.rejects(() => promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'concepts/policy-v2.md',
    supersedes: ['concepts/missing.md'],
    mode: 'apply',
  }), { status: 400 });

  // Self-supersede rejected
  await assert.rejects(() => promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'concepts/policy-v2.md',
    supersedes: ['concepts/policy-v2.md'],
  }), { status: 400 });

  // Covered conflict allows preview canApply=true and apply without extra acknowledgeConflicts
  const coveredPreview = await promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'concepts/policy-v2.md',
    supersedes: ['concepts/policy.md'],
  });
  assert.equal(coveredPreview.canApply, true);
  assert.equal(coveredPreview.radar.conflicts[0].coveredBySupersedes, true);

  // archiveSuperseded: false (default) leaves old note canonical
  const draftKeepOld = await stageDraft(store, {
    title: '缓存政策',
    body: '保持旧卡活跃。',
    domain: 'arch',
  });
  const notArchived = await promoteDraft(store, {
    draftPath: draftKeepOld.path,
    draftVersion: draftKeepOld.version,
    targetPath: 'concepts/policy-keep.md',
    supersedes: ['concepts/policy.md'],
    mode: 'apply',
  });
  assert.equal(notArchived.applied, true);
  assert.deepEqual(notArchived.archivedSuperseded, []);
  assert.equal(parseFrontmatter((await store.read('concepts/policy.md')).text).data.status, 'canonical');

  // archiveSuperseded: true marks old note archived with superseded_by and clears future conflicts
  const applied = await promoteDraft(store, {
    draftPath: draft.path,
    draftVersion: draft.version,
    targetPath: 'concepts/policy-v2.md',
    supersedes: ['concepts/policy.md'],
    mode: 'apply',
    acknowledgeConflicts: true,
    archiveSuperseded: true,
  });
  assert.equal(applied.applied, true);
  assert.equal(applied.archivedSuperseded.length, 1);
  assert.equal(applied.archivedSuperseded[0].path, 'concepts/policy.md');
  const oldMeta = parseFrontmatter((await store.read('concepts/policy.md')).text).data;
  assert.equal(oldMeta.status, 'archived');
  assert.equal(oldMeta.superseded_by, 'concepts/policy-v2.md');
  assert.match(oldMeta.archived_at, /^\d{4}-\d{2}-\d{2}$/);
});

test('trust_tier flows through stageDraft, conflict warnings, and promoteDraft', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-trust-tier-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await NotesStore.open(root);
  await store.save({
    path: 'concepts/db-choice.md',
    expected: null,
    text: '---\ntitle: DB Choice\nstatus: canonical\ntrust_tier: user\ndomain: arch\n---\nUse SQLite.',
  });

  // Default draft trust_tier is agent.
  const agentDraft = await stageDraft(store, {
    title: 'DB Choice',
    body: 'Consider changing storage.',
    domain: 'arch',
  });
  assert.equal(agentDraft.trustTier, 'agent');
  assert.equal(parseFrontmatter((await store.read(agentDraft.path)).text).data.trust_tier, 'agent');

  // Invalid trust_tier is rejected.
  await assert.rejects(
    () => stageDraft(store, { title: 'Bad Tier', body: 'Body', trustTier: 'trusted_root' }),
    error => error.status === 400,
  );

  // External draft touching user canonical note emits trustWarning.
  const extDraft = await stageDraft(store, {
    title: 'DB Choice',
    body: 'External blog suggests replacing SQLite.',
    domain: 'arch',
    trustTier: 'external',
  });
  assert.equal(extDraft.trustTier, 'external');
  const radar = await checkCognitiveConflicts(store, { draftPath: extDraft.path });
  assert.equal(radar.proposedTrustTier, 'external');
  const hit = radar.conflicts.find(c => c.path === 'concepts/db-choice.md');
  assert.ok(hit);
  assert.equal(hit.candidateTrustTier, 'user');
  assert.match(hit.trustWarning, /外部\/代理整理/);

  // promoteDraft preserves/overrides trust_tier explicitly.
  const preview = await promoteDraft(store, {
    draftPath: extDraft.path,
    draftVersion: extDraft.version,
    targetPath: 'concepts/db-choice-ext.md',
    trustTier: 'user',
    mode: 'preview',
  });
  assert.equal(preview.trustTier, 'user');
  assert.equal(parseFrontmatter(preview.proposedText).data.trust_tier, 'user');
  assert.ok(root);
});

test('formatTimelineEntry and appendTimelineEntry maintain append-only timeline sections', async () => {
  const { formatTimelineEntry, appendTimelineEntry, TIMELINE_MARKER } = await import('../ingestion.mjs');
  assert.equal(
    formatTimelineEntry({ date: '2026-12-26', source: 'Meeting', summary: 'Confirmed v3 plan' }),
    '- **2026-12-26** | Meeting — Confirmed v3 plan',
  );
  assert.throws(() => formatTimelineEntry({ date: '2026-02-30', source: 'A', summary: 'B' }), { status: 400 });
  assert.throws(() => formatTimelineEntry({ date: '2026-12-26', source: 'A\nB', summary: 'C' }), { status: 400 });
  assert.throws(() => formatTimelineEntry({ date: '2026-12-26', source: 'A', summary: 'line1\nline2' }), { status: 400 });

  const initial = '---\ntitle: Topic\n---\n\nCurrent compiled conclusion.\n';
  const withTimeline = appendTimelineEntry(initial, { date: '2026-12-25', source: 'Chat', summary: 'First event' });
  assert.ok(withTimeline.includes(TIMELINE_MARKER));
  assert.ok(withTimeline.startsWith('---\ntitle: Topic\n---\n\nCurrent compiled conclusion.\n\n<!-- timeline -->\n\n## Timeline\n\n- **2026-12-25** | Chat — First event\n'));

  const appended = appendTimelineEntry(withTimeline, { date: '2026-12-26', source: 'Review', summary: 'Second event' });
  assert.ok(appended.includes('- **2026-12-25** | Chat — First event\n- **2026-12-26** | Review — Second event\n'));
  assert.equal(appended.split(TIMELINE_MARKER).length - 1, 1, 'must not duplicate timeline marker');
  // Marker inside a fenced code block is ignored.
  const fenced = '```md\n<!-- timeline -->\n```\nBody.\n';
  const fencedOut = appendTimelineEntry(fenced, { date: '2026-12-26', source: 'Note', summary: 'After fence' });
  assert.equal(fencedOut.split(TIMELINE_MARKER).length - 1, 2);
});
