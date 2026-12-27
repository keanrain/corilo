import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { NotesStore } from './storage.mjs';
import { registerNotesApi } from './api.mjs';
import { WorkspaceStore } from './workspace-store.mjs';
import { registerWorkspaceApi } from './workspace-api.mjs';
import {
  DEFAULT_DECISION_TIMEOUT_MS,
  bindNotesAuxiliarySlot,
  createAuxiliaryDecisionService,
  isDecisionSlotEnabled,
  rerankNoteSearchItems,
} from './decision.mjs';
import { stageDraft, checkCognitiveConflicts, promoteDraft, TRUST_TIERS } from './ingestion.mjs';
import { diversifySearchItems, orderEdgeWeighted, buildNoteOutline, sliceNoteWindow } from './library.mjs';
import { verifyCitations, diagnoseLibrary } from './audit.mjs';

export const name = 'corilo-notes';
export const inject = ['tools'];
export const Config = z.object({
  root: z.string().required().description('Absolute directory containing the personal Markdown knowledge base.'),
  interface: z.union(['filesmd']).description('Files.md is the only supported workspace.'),
  useDecisions: z.boolean().default(false).description('启用宿主 Gemini Decisions（优先）或 DSH 原生辅助模型对笔记搜索结果语义重排及晋升前认知冲突雷达检测。查询词与命中片段可能含私密笔记，默认关闭。'),
  decisionSlots: z.object({
    rerank: z.boolean().default(true).description('启用笔记搜索结果语义重排槽位（仅在 useDecisions 为 true 时生效）。'),
    conflict: z.boolean().default(true).description('启用晋升前认知冲突雷达语义评估槽位（仅在 useDecisions 为 true 时生效）。'),
  }).description('按槽位细分辅助决策开关（仅在 useDecisions 为 true 时生效；未指定时默认跟随总开关）。'),
  decisionTimeoutMs: z.natural().min(1).default(DEFAULT_DECISION_TIMEOUT_MS).description('决策请求超时时间（毫秒）。'),
  enableIngestionTools: z.boolean().default(true).description('启用双阶段入库与认知冲突雷达工具（stage_draft / check_conflicts / promote_draft）。默认开启。'),
  enableAuditTools: z.boolean().default(false).description('启用只读引用核验与知识库体检工具（verify_citations / diagnose）。默认关闭以减少默认工具数量。'),
});

const string = { type: 'string', required: true };
const versioned = {
  type: 'object', additionalProperties: false,
  properties: { path: string, version: string },
};
const render = (_args, value) => [{ type: 'text', text: JSON.stringify(value) }];
const output = schema => ({ schema, render });
const check = signal => signal?.throwIfAborted();

// These tools use the same storage service as the notes UI. They do not
// replace Harness filesystem tools or introduce a new permission/approval layer.
export function noteTools(store, options = {}) {
  const enableIngestion = options.enableIngestionTools !== false;
  const enableAudit = options.enableAuditTools === true;
  const tools = [
    defineTool({
      name: 'corilo_notes_list', description: 'List all Markdown files with content versions, bounded to 2000 entries and 8 MiB. Prefer corilo_notes_browse for large libraries; read a note before editing.',
      parameters: {},
      output: output({ type: 'object', additionalProperties: false, properties: {
        items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
          path: string, version: string, size: { type: 'integer', required: true },
        } } },
      } }),
      async execute(_args, exec) { check(exec.signal); return store.list(); },
    }),
    defineTool({
      name: 'corilo_notes_browse', description: 'Browse Markdown paths and sizes without reading every body. Results are paginated; pass nextCursor as cursor to continue. Optional query filters filenames.',
      parameters: { cursor: { type: 'string' }, query: { type: 'string' } },
      output: output({ type: 'object', additionalProperties: true }),
      async execute(args, exec) { check(exec.signal); return store.browse({ ...args, signal: exec.signal }); },
    }),
    defineTool({
      name: 'corilo_notes_search', description: 'Search literal words in Markdown filenames and content using ripgrep. By default applies per-file diversity (max 2 prioritized hits per file; ordering="diversified"), and when optional semantic reranking runs also attaches 1-based rank and applies edge-weighted U-shaped ordering (top ranks at start and end; ordering="edge_weighted"); pass raw=true for raw file order. Results include snippets and line numbers; truncated=true means there are additional matches. Never changes notes.',
      parameters: {
        query: string,
        raw: { type: 'boolean', description: 'Set true to return raw file-order matches without per-file diversity, semantic reranking, or edge-weighted ordering.' },
      },
      output: output({ type: 'object', additionalProperties: true }),
      async execute(args, exec) {
        check(exec.signal);
        const result = await store.search({ query: args.query, signal: exec.signal });
        if (args.raw === true) {
          return { ...result, ordering: 'raw' };
        }
        const diversified = diversifySearchItems(result?.items ?? [], { maxPerFile: 2 });
        let reranked = false;
        let items = diversified;
        if (diversified.length > 1 && typeof options.getDecisions === 'function') {
          const decisionOpts = options.getDecisions('rerank');
          if (isDecisionSlotEnabled(decisionOpts?.config, 'rerank')) {
            const next = await rerankNoteSearchItems({
              query: args.query,
              items: diversified,
              ...decisionOpts,
              signal: exec.signal,
            });
            if (next !== diversified) {
              reranked = true;
              items = next.map((item, idx) => ({ ...item, rank: idx + 1 }));
            }
          }
        }
        if (reranked) {
          items = orderEdgeWeighted(items, { windowSize: 12 });
          return { ...result, items, ordering: 'edge_weighted' };
        }
        return { ...result, items, ordering: 'diversified' };
      },
    }),
    defineTool({
      name: 'corilo_notes_read', description: 'Read a Markdown note and its full-file SHA-256 content version. Supports mode="full" (default, returns full text), mode="outline" (headings with line ranges, timeline marker and trustTier), and mode="window" (line-bounded slice with nextStartLine). Always read mode="full" before passing text to corilo_notes_save; never save a partial window directly.',
      parameters: {
        path: { ...string, description: 'Relative Markdown path inside the configured knowledge base.' },
        mode: { type: 'string', enum: ['full', 'outline', 'window'], description: 'full (default unless window params are given), outline, or window.' },
        start_line: { type: 'integer', description: '1-based start line for mode="window" (default 1).' },
        line_count: { type: 'integer', description: 'Number of lines to read for mode="window" (1-1000, default 200).' },
        max_bytes: { type: 'integer', description: 'UTF-8 byte cap for mode="window" (256-262144, default 32768).' },
      },
      output: output({ type: 'object', additionalProperties: true }),
      async execute(args, exec) {
        check(exec.signal);
        const hasWindowParam = args.start_line !== undefined || args.line_count !== undefined || args.max_bytes !== undefined;
        const mode = args.mode ?? (hasWindowParam ? 'window' : 'full');
        if (mode !== 'full' && mode !== 'outline' && mode !== 'window') {
          throw Object.assign(new Error('mode 仅支持 full、outline 或 window'), { status: 400 });
        }
        if ((mode === 'full' || mode === 'outline') && hasWindowParam) {
          throw Object.assign(new Error('start_line、line_count、max_bytes 仅适用于 mode="window"'), { status: 400 });
        }
        const loaded = await store.read(args.path);
        if (mode === 'outline') {
          return { path: loaded.path, version: loaded.version, ...buildNoteOutline(loaded.text, loaded.path) };
        }
        if (mode === 'window') {
          return {
            path: loaded.path,
            version: loaded.version,
            ...sliceNoteWindow(loaded.text, {
              startLine: args.start_line ?? 1,
              lineCount: args.line_count ?? 200,
              maxBytes: args.max_bytes ?? 32768,
            }),
          };
        }
        return loaded;
      },
    }),
    defineTool({
      name: 'corilo_notes_create', description: 'Create a Markdown note with an available human-readable untitled name and optional exact initial text (empty by default). Use only when the user asks to create a note, never for ordinary discussion. Returns the new path, text and version for subsequent edits. A lost reply may follow creation: inspect the library before any retry.',
      parameters: { text: { type: 'string', description: 'Optional initial Markdown, preserved without rewriting.' } },
      output: output({ type: 'object', additionalProperties: false, properties: { path: string, text: string, version: string } }),
      async execute(args, exec) { check(exec.signal); return store.create({ ...args, signal: exec.signal }); },
    }),
    defineTool({
      name: 'corilo_notes_save', description: 'Create or save a Markdown note. Pass the version returned by read; null creates only when the path is absent. A stale version is a conflict: read again rather than blindly overwrite. In the Files.md workspace, personal tasks are Markdown checklist items (- [ ] / - [x]) in Later.md; journals use journal/YYYY.MM Month.md. Read first and preserve unrelated text, timestamps and completion states. These are personal records, not Agent execution plans.',
      parameters: {
        path: string, text: string,
        expected: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
      },
      output: output(versioned),
      async execute(args, exec) { check(exec.signal); return store.save({ ...args, signal: exec.signal }); },
    }),
    defineTool({
      name: 'corilo_notes_rename', description: 'Rename a saved Markdown note within the same directory. Read it first and pass that version. The destination must be absent; existing files are never overwritten. Does not update links or associations. A partial-completion failure requires checking both paths before any retry.',
      parameters: { path: string, to: string, expected: string },
      output: output({ type: 'object', additionalProperties: true }),
      async execute(args, exec) { check(exec.signal); return store.rename({ ...args, signal: exec.signal }); },
    }),
    defineTool({
      name: 'corilo_notes_move', description: 'Move a saved Markdown note to another relative path (including across directories, creating missing target folders). Read it first and pass that version. The destination must be absent; existing files are never overwritten. Does not update links or associations. A partial-completion failure requires checking both paths before any retry.',
      parameters: { path: string, to: string, expected: string },
      output: output({ type: 'object', additionalProperties: true }),
      async execute(args, exec) { check(exec.signal); return store.move({ ...args, signal: exec.signal }); },
    }),
    defineTool({
      name: 'corilo_notes_trash', description: 'Move a saved Markdown note into recoverable trash (.corilo-trash/ or configured recovery trash) with version verification. Read it first and pass that version. Use only when the user asks to remove or archive a note out of the active library.',
      parameters: { path: string, expected: string },
      output: output({ type: 'object', additionalProperties: true }),
      async execute(args, exec) { check(exec.signal); return store.softTrash({ ...args, signal: exec.signal }); },
    }),
  ];

  if (enableIngestion) {
    tools.push(
      defineTool({
        name: 'corilo_notes_stage_draft', description: 'Stage a rough note or capture as a draft Markdown card under inbox/YYYY-MM-DD-<slug>.md with YAML frontmatter (status: draft). Never overwrites existing drafts or canonical notes; returns relatedDrafts found in inbox/.',
        parameters: {
          title: { ...string, description: 'Concise note title (1-160 chars).' },
          body: { ...string, description: 'Markdown body content for the draft.' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Optional list of tags (max 20).' },
          domain: { type: 'string', description: 'Optional domain/category label.' },
          source: { type: 'string', description: 'Optional provenance note or reference.' },
          target_hint: { type: 'string', description: 'Optional suggested canonical destination path (outside inbox/, not Chat.md/Later.md).' },
          trust_tier: { type: 'string', enum: [...TRUST_TIERS], description: 'Optional source trust tier: user, agent (default for drafts), or external.' },
        },
        output: output({ type: 'object', additionalProperties: true }),
        async execute(args, exec) {
          check(exec.signal);
          const explicitSource = typeof args.source === 'string' && args.source.trim() ? args.source.trim() : '';
          const sessionId = typeof exec?.agent?.id === 'string' ? exec.agent.id.trim() : '';
          const autoSource = !explicitSource && sessionId
            ? `dsh-session:${sessionId.replace(/[\r\n]+/g, '').slice(0, 160)}`
            : undefined;
          return stageDraft(store, {
            title: args.title,
            body: args.body,
            tags: args.tags,
            domain: args.domain,
            source: explicitSource || autoSource,
            targetHint: args.target_hint,
            trustTier: args.trust_tier,
            signal: exec.signal,
          });
        },
      }),
      defineTool({
        name: 'corilo_notes_check_conflicts', description: 'Read-only Cognitive Conflict Radar: compare a draft note or proposed content against existing canonical notes (excludes inbox/, Chat.md, Later.md). Uses opt-in Gemini Decisions or DSH Auxiliary Model when enabled, otherwise offline heuristic checks.',
        parameters: {
          draft_path: { type: 'string', description: 'Optional relative path to an existing note to check.' },
          title: { type: 'string', description: 'Optional proposed title (overrides frontmatter).' },
          text: { type: 'string', description: 'Optional proposed Markdown content (overrides reading draft_path).' },
          domain: { type: 'string', description: 'Optional domain label.' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags array.' },
          exclude_path: { type: 'string', description: 'Optional relative path to exclude from comparison.' },
        },
        output: output({ type: 'object', additionalProperties: true }),
        async execute(args, exec) {
          check(exec.signal);
          return checkCognitiveConflicts(store, {
            draftPath: args.draft_path,
            title: args.title,
            text: args.text,
            domain: args.domain,
            tags: args.tags,
            excludePath: args.exclude_path,
            getDecisions: options.getDecisions,
            signal: exec.signal,
          });
        },
      }),
      defineTool({
        name: 'corilo_notes_promote_draft', description: 'Stage-2 promotion from inbox/ draft to a canonical Markdown note (status: canonical). Defaults to mode="preview" (zero writes) and runs Cognitive Conflict Radar. On mode="apply", blocks silently when high-risk conflicts are detected unless acknowledge_conflicts=true is passed; never overwrites an existing target path.',
        parameters: {
          draft_path: { ...string, description: 'Source draft path under inbox/.' },
          draft_version: { ...string, description: 'Exact 64-char SHA-256 version returned when reading or staging the draft.' },
          target_path: { ...string, description: 'Canonical destination path (outside inbox/, not Chat.md or Later.md).' },
          text: { type: 'string', description: 'Optional revised Markdown body/frontmatter to write into the target.' },
          supersedes: { type: 'array', items: { type: 'string' }, description: 'Optional relative paths of older canonical notes superseded by this note.' },
          trust_tier: { type: 'string', enum: [...TRUST_TIERS], description: 'Optional source trust tier to set on the promoted note (user, agent, or external).' },
          mode: { type: 'string', enum: ['preview', 'apply'], description: 'preview (default, read-only) or apply (writes target and archives draft).' },
          acknowledge_conflicts: { type: 'boolean', description: 'Set true only after reviewing high-risk conflicts returned by preview/radar.' },
          keep_draft: { type: 'boolean', description: 'Set true to keep the source inbox/ draft instead of moving it to recoverable trash.' },
          archive_superseded: { type: 'boolean', description: 'Set true to also mark each path in supersedes as status: archived with superseded_by pointing to target_path (default false).' },
        },
        output: output({ type: 'object', additionalProperties: true }),
        async execute(args, exec) {
          check(exec.signal);
          return promoteDraft(store, {
            draftPath: args.draft_path,
            draftVersion: args.draft_version,
            targetPath: args.target_path,
            text: args.text,
            supersedes: args.supersedes,
            trustTier: args.trust_tier,
            mode: args.mode ?? 'preview',
            acknowledgeConflicts: args.acknowledge_conflicts === true,
            keepDraft: args.keep_draft === true,
            archiveSuperseded: args.archive_superseded === true,
            getDecisions: options.getDecisions,
            signal: exec.signal,
          });
        },
      }),
    );
  }

  if (enableAudit) {
    tools.push(
      defineTool({
        name: 'corilo_notes_verify_citations', description: 'Read-only citation verifier: check up to 20 cited note paths, optional line numbers, and quoted snippets against actual Markdown files in the knowledge base.',
        parameters: {
          claims: {
            type: 'array',
            required: true,
            description: 'Array of 1-20 citation objects to verify.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { ...string, description: 'Relative Markdown path.' },
                quote: { type: 'string', description: 'Optional quoted snippet to locate in the note.' },
                line: { type: 'integer', description: 'Optional 1-indexed expected line number.' },
              },
            },
          },
        },
        output: output({ type: 'object', additionalProperties: true }),
        async execute(args, exec) {
          check(exec.signal);
          return verifyCitations(store, { claims: args.claims, signal: exec.signal });
        },
      }),
      defineTool({
        name: 'corilo_notes_diagnose', description: 'Read-only knowledge base health check: reports stale inbox/ drafts, duplicate canonical titles, broken supersedes links, large notes, and untitled notes.',
        parameters: {
          stale_draft_days: { type: 'integer', description: 'Days after which an inbox/ draft is flagged stale (default 14).' },
          large_note_bytes: { type: 'integer', description: 'Size threshold in bytes for large notes (default 524288).' },
          max_files: { type: 'integer', description: 'Max notes to scan (1-500, default 300).' },
          max_total_bytes: { type: 'integer', description: 'Aggregate UTF-8 read budget in bytes across scanned notes (1024-67108864, default 16777216).' },
        },
        output: output({ type: 'object', additionalProperties: true }),
        async execute(args, exec) {
          check(exec.signal);
          return diagnoseLibrary(store, {
            staleDraftDays: args.stale_draft_days ?? 14,
            largeNoteBytes: args.large_note_bytes ?? 512 * 1024,
            maxFiles: args.max_files ?? 300,
            maxTotalBytes: args.max_total_bytes ?? 16 * 1024 * 1024,
            signal: exec.signal,
          });
        },
      }),
    );
  }

  return tools;
}

// Optional host service: Cordis has no optional-inject flag, so wait for it in a
// nested inject that never blocks or fails plugin load. When the service is
// absent the callback simply never runs. `create` is idempotent over the same
// directory, so restarts do not duplicate the Workspace. Registers the root
// only (never writes into it).
function registerWorkspace(ctx, root) {
  const warn = error => ctx.logger('corilo-notes').warn(`Could not register the notes root as a DSH workspace: ${error?.message ?? error}`);
  try {
    ctx.inject(['workspaceController'], async scope => {
      try { await scope.workspaceController.create({ path: root }); } catch (error) { warn(error); }
    }).catch?.(warn);
  } catch (error) { warn(error); }
}

function formatNoteTimestamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function appendQuickNote(store, rawInput, signal) {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!trimmed) return { kind: 'error', text: '请输入要追加到 Later.md 的内容 / Enter a note to append to Later.md' };
  const entry = `- [${formatNoteTimestamp()}] ${trimmed}`;
  const targetPath = 'Later.md';
  for (let attempt = 0; attempt < 5; attempt++) {
    let existing = null;
    try {
      existing = await store.read(targetPath);
    } catch (error) {
      if (error?.status !== 404) return { kind: 'error', text: error?.message || 'Failed to read Later.md' };
    }
    const nextText = existing
      ? (existing.text.length === 0 ? `${entry}\n` : existing.text.endsWith('\n') ? `${existing.text}${entry}\n` : `${existing.text}\n${entry}\n`)
      : `${entry}\n`;
    try {
      await store.save({
        path: targetPath,
        text: nextText,
        expected: existing ? existing.version : null,
        signal,
      });
      return { kind: 'success', text: 'Saved to Later.md' };
    } catch (error) {
      if (error?.status === 409 && !signal?.aborted) continue;
      return { kind: 'error', text: error?.message || 'Failed to save to Later.md' };
    }
  }
  return { kind: 'error', text: 'Later.md 已有变动，请重试 / Later.md changed. Please try again.' };
}

function registerNoteCommand(ctx, store) {
  const warn = error => ctx.logger('corilo-notes').warn(`Could not register /note command: ${error?.message ?? error}`);
  try {
    ctx.inject(['commands'], scope => {
      try {
        scope.effect(() => scope.commands.register({
          name: 'note',
          description: '浏览最近笔记或追加到 Later.md / Browse recent notes or append to Later.md',
          input: { hint: '输入内容追加到 Later.md，留空浏览 / Enter text to append to Later.md or leave blank to browse' },
          handler: invocation => appendQuickNote(store, invocation?.rawInput, invocation?.signal),
        }));
      } catch (error) { warn(error); }
    })?.catch?.(warn);
  } catch (error) { warn(error); }
}

export async function apply(ctx, config) {
  const logger = ctx.logger('corilo-notes');
  let decisionService = null;
  let hasLlm = false;
  const auxiliarySlot = bindNotesAuxiliarySlot(ctx);
  const auxiliaryService = auxiliarySlot
    ? createAuxiliaryDecisionService({
        ctx,
        slot: auxiliarySlot,
        getPrimaryModel: () => ctx.get?.('agentDefaultModel')?.currentSelection?.(),
      })
    : null;
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['geminiDecisions'], scope => {
        decisionService = scope.geminiDecisions;
        scope.effect?.(() => () => { decisionService = null; });
      })?.catch?.(() => {});
    } catch {}
    try {
      ctx.inject(['llm'], scope => {
        hasLlm = true;
        scope.effect?.(() => () => { hasLlm = false; });
      })?.catch?.(() => {});
    } catch {}
  }
  const getDecisions = () => ({
    config: {
      enabled: config.useDecisions === true,
      timeoutMs: config.decisionTimeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS,
      slots: {
        rerank: config.decisionSlots?.rerank !== false,
        conflict: config.decisionSlots?.conflict !== false,
      },
    },
    service: decisionService ?? (hasLlm ? auxiliaryService : null),
    logger,
  });
  const toolModules = {
    core: true,
    ingestion: config.enableIngestionTools !== false,
    audit: config.enableAuditTools === true,
  };
  const store = await NotesStore.open(config.root);
  for (const tool of noteTools(store, {
    getDecisions,
    enableIngestionTools: toolModules.ingestion,
    enableAuditTools: toolModules.audit,
  })) ctx.tools.register(tool);
  const workspace = await WorkspaceStore.open(store);
  await ctx.inject(['connection'], async scope => {
    registerNotesApi(scope, store, { workspace, toolModules });
    await registerWorkspaceApi(scope, workspace);
  });
  registerNoteCommand(ctx, store);
  registerWorkspace(ctx, config.root);
  logger.info('Corilo notes tools registered');
}
