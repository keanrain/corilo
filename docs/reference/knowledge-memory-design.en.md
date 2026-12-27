# Corilo knowledge base, durable memory, and lightweight decision design decisions

[简体中文](knowledge-memory-design.md) | **English**

This document records the architecture decisions (ADRs) for **local knowledge-base retrieval, durable memory governance, external system evaluation, and per-slot lightweight decision controls** on DSH `0.4.0-alpha.2`. Related code changes live in [`plugins/notes`](../../plugins/notes) and [`packages/superagent`](../../packages/superagent), with zero new runtime dependencies and no change to Corilo's core principles: plain Markdown on disk as the source of truth, reuse of DSH host capabilities, and independent lockfiles and release archives per plugin.

## Context and evaluated projects

Two external memory/knowledge-base projects were evaluated. In both cases, we **do not adopt their storage or runtime framework**; we only adapt ideas that fit Corilo's constraints:

| Evaluated project | Core capability | Why it is not integrated directly | Ideas worth adopting |
|---|---|---|---|
| [`memvid/memvid`](https://github.com/memvid/memvid) (v2, Rust / single-file `.mv2`) | Frames, embedded WAL, Tantivy full-text, HNSW vectors, and time index packed into a single `.mv2` file | (1) Tantivy and fallback tokenization target English without native CJK segmentation; built-in local ONNX embeddings only register English models; (2) `.mv2` binary storage conflicts with plain editable Markdown and could only act as a fragile rebuildable cache; (3) `@memvid/sdk` pulls in heavy AI/document frameworks plus ~26 MB native binaries; (4) bundled model/extraction pipelines overlap DSH. | Timeline evolution and portable archive packaging: if ever needed, build a disposable derived index with Node's `node:sqlite` FTS5 + `Intl.Segmenter('zh-CN')`, or export courses/archives with `fflate` + manifest + SHA-256. |
| [`garrytan/gbrain`](https://github.com/garrytan/gbrain) (MIT, TypeScript + PGLite / Postgres + pgvector) | Markdown + DB sync, hybrid search, compiled-truth + timeline pages, windowed reads, source trust tiers, System One decision slots, and root-cause correction workflow | (1) PGLite (single-writer lock; JS timeouts cannot cancel WASM work) and external Postgres+pgvector are too heavy for single-user local plugins; (2) standalone OAuth MCP server, multi-user RLS, and mail/chat connectors overlap DSH's host boundaries; (3) large skill packs and default-on ambient capture conflict with Corilo's low-noise, explicit-consent posture. | Single-page compiled-truth + append-only timeline layout, windowed/outline reads for long documents, `trust_tier` provenance to guard user-authored notes, per-slot auxiliary decision controls, and root-cause factual correction triage. |

### Empirical lessons from `gbrain`'s published negative results

`gbrain`'s published benchmark losses (README and `docs/guides/what-youd-build.md`) reinforce Corilo's restrained direction:

- **For medium corpora or histories that fit in context, `grep + read` often matches or beats complex RAG**: on BEAM-10M, an interactive `grep + read` agent led on event ordering and summarization; pasting short histories matched accuracy at lower cost; on some models, personal-note recall did not beat `grep + read`.
- **Automatic fact extraction has limited net gain**: on renamed entities and changed facts, extraction plus paid embeddings and reranking still dropped sharply while adding background cost.
- **Not every lightweight decision slot helps**: across 9 tested System One slots, only 2 (`triage` and `conflict`) showed consistent net benefit; the rest stayed off by default.

Accordingly, Corilo avoids introducing a vector database, graph database, or default-on background fact extraction.

## Adopted architecture decisions (ADRs)

### ADR-1: Keep plain Markdown + existing lexical/SQLite boundaries

- **Decision**: Notes remains anchored on plain Markdown files searched via `@vscode/ripgrep` streaming; Learn Anything keeps `Intl.Segmenter('zh-CN')` + BM25; Todos and coordinator state keep Node's built-in `node:sqlite`.
- **Consequence**: No external binary/database daemon to operate, and backups stay human-readable. If large-library search becomes a bottleneck later, evaluate a disposable `node:sqlite` FTS5 derived index.

### ADR-2: Notes outline and windowed reads (`corilo_notes_read`)

- **Motivation**: Reading entire long notes or journals wastes context and risks middle-of-document omission; `gbrain`'s section-delivery evaluation on conflicting long documents also showed clear accuracy gains.
- **Decision**: Add pure helpers `splitNoteLines`, `buildNoteOutline`, and `sliceNoteWindow` in [`plugins/notes/library.mjs`](../../plugins/notes/library.mjs), and extend `corilo_notes_read` in [`plugins/notes/index.mjs`](../../plugins/notes/index.mjs):
  - `mode="full"` (default when no window parameters are provided): preserves the exact `{ path, text, version }` response shape for backward compatibility.
  - `mode="outline"`: skips YAML frontmatter and fenced code blocks, returning heading entries (1-based `line`, `endLine`, `level`, `text`), `hasTimeline`/`timelineLine`, `trustTier`, `status`, `totalLines`, `totalBytes`, and full-file SHA-256 `version`.
  - `mode="window"`: slices by `start_line` (default 1), `line_count` (1–1000, default 200), and `max_bytes` (256–262144, default 32768; oversized single lines clip safely on UTF-8 boundaries with `lineClipped: true`), returning `truncated`, `nextStartLine`, and full-file SHA-256 `version`.
  - Conflicting parameters (e.g., passing `start_line`/`line_count`/`max_bytes` with `mode="outline"` or `mode="full"`) fail with HTTP `400` rather than being silently ignored.
- **Safety boundary**: Both `outline` and `window` return the full-file SHA-256 `version`, and the tool description instructs callers to read `mode="full"` before passing content to `corilo_notes_save` so partial windows never overwrite whole files.

### ADR-3: Source trust tiers (`trust_tier`) and single-page timeline layout (`<!-- timeline -->`)

- **Motivation**: Prevent external clippings or agent-synthesized drafts from blending into or silently superseding user-authored conclusions, and complement whole-note `supersedes` replacement for continuously evolving topic pages.
- **Decision**: In [`plugins/notes/ingestion.mjs`](../../plugins/notes/ingestion.mjs):
  - Define `TRUST_TIERS = ['user', 'agent', 'external']` and `normalizeTrustTier` (files under `raw/` default to `external` when unset). `stageDraft` defaults to `trust_tier: 'agent'` (overridable and strictly validated via `trust_tier`); `promoteDraft` validates and preserves or overrides `trust_tier`.
  - Cognitive Conflict Radar (`checkCognitiveConflicts`) returns `proposedTrustTier` and per-candidate `candidateTrustTier`, attaching `trustWarning` whenever `external` or `agent` content matches a `user` canonical note.
  - `diagnoseLibrary` in [`plugins/notes/audit.mjs`](../../plugins/notes/audit.mjs) reports `summary.trustTierCounts` (`user`, `agent`, `external`, `unspecified`).
  - Provide pure helpers `TIMELINE_MARKER = '<!-- timeline -->'`, `formatTimelineEntry`, and `appendTimelineEntry` for single-page evolving notes (compiled truth above, `<!-- timeline -->` + `## Timeline` + append-only `- **YYYY-MM-DD** | Source — Summary` below), documented in [`plugins/notes/templates/AGENTS.md`](../../plugins/notes/templates/AGENTS.md) without expanding the default registered tool count.

### ADR-4: Per-slot auxiliary decision controls (`decisionSlots`)

- **Motivation**: `useDecisions` supports host `geminiDecisions` (preferred) and native DSH `@deepseek-ai/dsh-auxiliary-model` + `ctx.llm` fallback, but a single global toggle makes it hard to keep only high-value slots enabled.
- **Decision**: Keep `useDecisions: false` by default and add optional `decisionSlots` (each slot defaults to `true` when omitted so existing `useDecisions: true` configs keep working unchanged):
  - **Notes** ([`plugins/notes/decision.mjs`](../../plugins/notes/decision.mjs)): `rerank`, `conflict`.
  - **SuperAgent** ([`packages/superagent/src/host/decision-service.js`](../../packages/superagent/src/host/decision-service.js)): `dispatchRole`, `silentTurn`, `readyAudit`, `heartbeat`.
- **Boundary**: `useDecisions: false` unconditionally disables every slot. Warning logs remain sanitized (reason, latency, status code only — no note text, task briefs, or secrets).

### ADR-5: SuperAgent root-cause factual correction protocol

- **Motivation**: When a user flags a factual error, simply appending a new memory lets the stale wrong claim resurface in later prompts or searches.
- **Decision**: Add **Root-cause factual corrections** guidance to `buildMasterPrompt` in [`packages/superagent/src/host/prompts.js`](../../packages/superagent/src/host/prompts.js): locate the contamination source first (`superagent_memory_read`, `corilo_notes_search` when available, vs a current-turn hallucination), then fix the actual source via `superagent_memory_update` (`mode="correct"` or `mode="archive"`) or a user-confirmed, version-checked Notes edit.

## Explicit non-goals and unverified limits

- **Non-goals**: Do not adopt `.mv2`, PGLite, Postgres+pgvector, a standalone OAuth MCP server, multi-user RLS, mail/chat connectors, or default-on ambient capture. This change does not bump package versions, lockfiles, or release tags.
- **Unverified limits**: Automated checks validate code contracts against DSH `0.4.0-alpha.2` with synthetic data and mock models; they do not establish live-model net gain per decision slot, physical-phone behavior, or target NAS deployment. Default slot recommendations should wait for real-workload evaluation.
