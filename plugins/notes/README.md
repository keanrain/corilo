# Corilo Files.md Workspace for DeepSeek Harness

**English** | [简体中文](README.zh-CN.md)

Corilo-owned UI follows the DSH language setting (Chinese/English) without changing user content or drafts.

**Version 0.15.7** · [Quick start](QUICKSTART.en.md) · [中文快速开始](QUICKSTART.zh-CN.md) · MIT · Not published to npm.

One plugin supplies the Files.md workspace inside Harness: files, Markdown notes,
checklists, journals, split editing and media, for reading and editing notes only. The complete pinned upstream
web tree and menus are retained. Harness supplies authentication, native Agent
conversations, model configuration and permissions. No Go sync server, Pi loop,
Telegram service or separate model UI is started.

## Install and run

Node.js `^24.22.3 || >=26.13.1`, Harness **0.4.0-alpha.1**, fixed dependencies. From this checkout:

```sh
npm --prefix plugins/notes ci --ignore-scripts
npm --prefix plugins/notes run build
node plugins/notes/cli.mjs init --directory /absolute/corilo-instance
node plugins/notes/cli.mjs start --config /absolute/corilo-instance/notes.patch.json
```

For a received tarball, in a new installation directory:

```sh
npm init -y
npm install --ignore-scripts /absolute/corilo-dsh-notes-0.15.7.tgz
npx --no-install corilo-notes init --directory /absolute/corilo-instance
npx --no-install corilo-notes start --config /absolute/corilo-instance/notes.patch.json
```

The package includes the built client, pinned Files.md assets and notices; source
checkout, esbuild and the legacy app are unnecessary for production installation.
Use the private authenticated URL printed by Harness; never share its token.
Dismiss the model-key introduction to edit without a model. Existing DSH installs
can use `notes.patch.example.yml`, with absolute entry and root paths.

## Workspace and Agent

In the same DSH Web profile, choose **Save to Notes** on a point in the tutor. Confirm the preview to create an independent Markdown file in the Notes root. Existing files are preserved. Manage the copy in Notes. The original record stays in Tutor.

Enter `/note` to browse recent notes or `/note Remember the example` to append to Later.md. In an active tutor chat, the preview offers **Study full note (draft)** for notes up to 32 KiB. It appends the text to the draft. Check it before sending. For longer notes, copy an excerpt.

The native Files.md interface runs in a persistent iframe document. File access
uses authenticated Harness routes and the host disk as the sole authority; no
browser directory grant, local mirror or external sync is required. Native menus,
new files/folders, search, title rename, move/archive, links, split panes,
journals and checklists remain; there is no capture page and no Agent button. During a slow start, a loading message appears in the workspace. Save problems appear below the editor with actions to resolve them. External embedded media are not fetched automatically; local media
remain available. The folder chooser explains that the directory is configured on
the host. External bot/API actions explain that those services are not connected.

An existing `Chat.md` stays on disk untouched but is not shown; `Later.md` is a Markdown checklist, `journal/`
contains journals and `media/` holds attachments. These are separate from Harness
model conversations. Pending edits are flushed before switching to another host panel;
returning retains the same iframe and editing session. Agent tools
read and version-save the same files and share the same queue as the workspace.
No model is invoked by direct editing, journals or checkbox operations.

Writes check the version actually read; stale writes fail and retain input.
Unknown writes stop further writes to that file until a read verifies the result.
Capture replies lost after committing cannot be blindly sent again. Errors allow
file verification, explicit adoption or saving a separate note. Filename changes
must not overwrite existing targets. A service queue does not provide transactions
against arbitrary external editors/default shell tools. Beforeunload warns about
unsaved input; browser refresh/crash recovery is not promised.

Text/settings limit: 1 MiB. Attachment limit: 16 MiB. Directory list: at most
20000 entries, 64 MiB aggregate reads; recursive version scans have a 20-level /
20000-entry / 10-second budget. Hidden paths, traversal, symlinks, hard links and
special files are refused. Operations involving unsafe descendants fail clearly.
The root is an instance configuration, not a sandbox for all Harness tools.

## Notes root as the Agent workspace

When the plugin applies, it registers `root` as a DSH workspace (if the host provides the `workspaceController` service; restarts do not create duplicates, a registration failure only logs a warning and never affects notes). Agent sessions can then use the notes directory as their working directory. Workspace registration creates no files in the notes directory.

`templates/AGENTS.en.md` (Chinese: `templates/AGENTS.md`) is a "steward rules" template. Review and edit it, then copy it yourself into the notes root as `AGENTS.md`; DSH loads it automatically as project instructions for every session. The plugin never writes into your notes directory on its own.

## Existing installations and SQLite todos

Files.md is the only workspace. Remove `interface: classic` before launching.
The offline history commands use `stateRoot` for existing backups. Old history,
IndexedDB, SQLite, credentials and conversations are never automatically migrated
or deleted. Recovery helpers remain for pre-existing data only.

The package CLI above creates a notes-only instance. The repository launcher
(`npm run init:corilo`) enables Notes + Todos Planner v3 for new instances.
Keep Todos 0.10.1 and its directory for v2 data. Give v3 a new, empty directory.
Existing Notes-only and v1 configurations remain supported. See the [todos guide](https://github.com/keanrain/corilo/blob/main/plugins/todos/README.en.md)
for calendar, reminders and the new-directory requirement. The following is an optional one-way
export from v1 for users who choose Markdown task management. Stop both source
and destination services and back up their directories before importing:

```sh
# Read-only preview: does not create the notes directory.
corilo-import-todos --source /absolute/old/todos/todos.sqlite --root /absolute/notes
# Explicit import after reviewing the counts and paths.
corilo-import-todos --source /absolute/old/todos/todos.sqlite --root /absolute/notes --apply
```

Source checkouts use `node plugins/notes/import-todos.mjs` instead of the installed
command. The source must be a regular, unlinked v1 Corilo SQLite file in a directory
separate from notes. It is opened read-only. Existing `Later.md` is preserved and
new items appended: open → `- [ ]`, done → `- [x]`; cancelled records are never
reopened. Body and association remain readable; all original business fields,
including cancellation, timestamps and versions, are preserved exactly in the
public JSON inside `archive/Todo import <identity>.md`.

The import journal is written before the target and records planned/complete
state and before/after versions. A retry after a crash does not append twice.
Subsequent changes to the source or conflicting target edits require review.
Both the target and journal must fit 1 MiB; oversize imports fail before writing.
The old database, receipts and package remain. Removing the `corilo-todos` entry
is only appropriate after explicitly choosing to manage those tasks in Markdown;
it is no longer the recommended default. There is no automatic synchronization
between the exported checklist and the database. Do not delete either source.

## Tools, provenance and verification

Tools are organized into three modules (configured in `notes.patch.example.yml` and visible in Settings under **Enabled tool modules**):

- **Core (9 tools, always enabled)**: `list`, `browse`, `search`, `read`, `create`, `save`, `rename`, `move`, and `trash`. By default `corilo_notes_search` applies per-file diversity (up to 2 prioritized hits per file, `ordering: "diversified"`). Only when optional semantic reranking actually runs does it attach 1-based `rank` and apply edge-weighted U-shaped ordering (`ordering: "edge_weighted"`). Pass `raw: true` for raw file order.
- **Ingestion & Conflict Radar (`enableIngestionTools`, default `true`, 3 tools)**: `corilo_notes_stage_draft` (stages into `inbox/`, merges existing YAML frontmatter, attaches session provenance), `corilo_notes_check_conflicts`, and `corilo_notes_promote_draft` (defaults to `mode: "preview"`, supports `supersedes` and optional `archive_superseded: true`).
- **Citations & Diagnostics (`enableAuditTools`, default `false`, 2 read-only tools)**: `corilo_notes_verify_citations` and `corilo_notes_diagnose` (bounded by `max_files` and aggregate read budget `max_total_bytes`).

`useDecisions` defaults to `false`. When enabled, search reranking sends the query and up to 20 hit snippets (≤ 320 chars each) to the host `geminiDecisions` service, and Cognitive Conflict Radar sends the proposed note's title, domain, tags, and excerpt (≤ 700 chars) plus up to 5 candidate canonical notes' titles, domains, tags, and excerpts (≤ 700 chars each). Errors and timeouts never log private note content and fall back to offline heuristics.

The capture tool was removed with the capture page. Agent saves personal checklists and journals
as ordinary versioned Markdown; its execution-plan todo is a separate concept.
Actual DeepSeek interaction requires its own validation and is not claimed by
synthetic tool-pipeline tests.

Upstream: https://github.com/zakirullin/files.md at
`9e948ba6071e320c41c866f92817cf96f9bb7ba6`. `vendor/filesmd/SOURCE.json` records hashes;
vendored web files are unchanged. `workspace-api.mjs` applies checked runtime
patches for filename safety, lifecycle, read-error propagation and local-only media.
`workspace/` adapts file handles and editor state for the host. Original MIT and
bundled third-party notices are distributed.

```sh
npm --prefix plugins/notes test
npm --prefix plugins/notes run test:browser
# Independent tarball; run inside this package directory.
npm pack --pack-destination /absolute/existing/output-directory
```

`test/workspace_browser.py` covers the current real Harness workspace;
`test/core_browser.py` checks the workspace and its route boundaries. Node tests cover storage,
Agent pipeline, host boot, isolated production installation, source hashes and
SQLite migration. All use synthetic data and no models/external services. Physical
phones, native IME/WebKit, microphone, real models, remote deployments, Linux
service/autostart, NAS and full-instance recovery remain separately unverified.
[Linux guide](LINUX.zh-CN.md). [Old recovery guide](BACKUP.zh-CN.md) is only for old
notes/state backups, not a complete Harness-instance backup.
