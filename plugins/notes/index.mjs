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
  rerankNoteSearchItems,
} from './decision.mjs';

export const name = 'corilo-notes';
export const inject = ['tools'];
export const Config = z.object({
  root: z.string().required().description('Absolute directory containing the personal Markdown knowledge base.'),
  interface: z.union(['filesmd']).description('Files.md is the only supported workspace.'),
  useDecisions: z.boolean().default(false).description('启用宿主 Gemini Decisions（优先）或 DSH 原生辅助模型对笔记搜索结果进行语义重排。查询词与命中片段可能含私密笔记，默认关闭。'),
  decisionTimeoutMs: z.natural().min(1).default(DEFAULT_DECISION_TIMEOUT_MS).description('决策请求超时时间（毫秒）。'),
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
  return [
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
      name: 'corilo_notes_search', description: 'Search literal words in Markdown filenames and content using ripgrep. Results include snippets and line numbers; truncated=true means there are additional matches. Never changes notes.',
      parameters: { query: string }, output: output({ type: 'object', additionalProperties: true }),
      async execute(args, exec) {
        check(exec.signal);
        const result = await store.search({ ...args, signal: exec.signal });
        if (result?.items?.length > 1 && typeof options.getDecisions === 'function') {
          const items = await rerankNoteSearchItems({
            query: args.query,
            items: result.items,
            ...options.getDecisions(),
            signal: exec.signal,
          });
          return { ...result, items };
        }
        return result;
      },
    }),
    defineTool({
      name: 'corilo_notes_read', description: 'Read a Markdown note and its content version before editing it.',
      parameters: { path: { ...string, description: 'Relative Markdown path inside the configured knowledge base.' } },
      output: output({ type: 'object', additionalProperties: false, properties: { path: string, text: string, version: string } }),
      async execute({ path }, exec) { check(exec.signal); return store.read(path); },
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
    },
    service: decisionService ?? (hasLlm ? auxiliaryService : null),
    logger,
  });
  const store = await NotesStore.open(config.root);
  for (const tool of noteTools(store, { getDecisions })) ctx.tools.register(tool);
  const workspace = await WorkspaceStore.open(store);
  await ctx.inject(['connection'], async scope => {
    registerNotesApi(scope, store, { workspace });
    await registerWorkspaceApi(scope, workspace);
  });
  registerNoteCommand(ctx, store);
  registerWorkspace(ctx, config.root);
  logger.info('Corilo notes tools registered');
}
