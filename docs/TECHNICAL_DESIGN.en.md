# Corilo architecture

[简体中文](TECHNICAL_DESIGN.md) | **English**

This source tree targets DSH `0.4.1-alpha.1` for Notes, Todos, SuperAgent and Learn Anything. DSH supplies authentication, sessions, models, tool permissions and scheduling. Each of the four plugins has its own entry point, lockfile and archive. The [launcher](../launcher/corilo.mjs) composes Notes and Todos for new instances, validates known configurations and delegates startup to Harness. Install SuperAgent and Learn Anything in the same Web profile to share learning topics.

## From UI to storage

| Plugin | Call path | Persistent data |
|---|---|---|
| [Notes](../plugins/notes/index.mjs) | Files.md iframe → `workspace-api.mjs` → `WorkspaceStore` and `NotesStore` | Markdown, media and settings under the notes root |
| [Todos](../plugins/todos/index.mjs) | Planner UI or Agent tools → `ScheduleService` → Node SQLite | `todos.sqlite` in a dedicated directory |
| [SuperAgent](../packages/superagent/src/host/index.js) | Coordinator preset → `SuperagentRuntime` → Worker sessions → asynchronous reports | `~/.dsh/corilo-superagent/superagent.db` by default in standalone mode and a configurable `memory.md` |
| [Learn Anything](../packages/learn-anything/cordis.patch.yml) | Left-sidebar Topics overview (`/api/learn-anything/topics/*`) or one `learn-tutor` preset (10 core + 4 optional tools) → course workspace | Per-topic databases, `.learn/materials/` and a `topics.sqlite` registry (`~/.dsh/corilo-learn-anything/topics` by default in standalone mode, preserving existing instance roots) |

For [new launcher instances](../launcher/README.en.md), `CORILO_INSTANCE_ROOT` selects `data/todos/`, `data/superagent/` and `data/learning/`. Each plugin owns its SQLite schema. The host determines record paths from the instance and topic ID. Matching markers bind the workspace to its records. Notes, learning materials, memory and DSH state stay separate.

## Files and scheduling

The Notes UI and Agent share a write queue and check file versions. A persistent iframe loads pinned Files.md assets from `plugins/notes/vendor/filesmd/`. The editor uses DSH’s `theme.getTheme()` and `theme/change` to follow `active.colorScheme`, including custom themes. Adapters handle host authentication, lifecycle and file access. Preserve upstream source, licenses and CSP. See [knowledge base and memory design decisions](reference/knowledge-memory-design.en.md) for `corilo_notes_read` outline/window modes, `trust_tier` provenance, evolving `<!-- timeline -->` pages and decision slots.

To save a file from a menu or preview, Notes passes the absolute path and optional `hostId` to DSH’s `workspaceFiles.readBytes`. DSH authorizes the read for that session and returns a `Blob` in the browser (Notes checks the 1 MiB limit before buffering and honors cancellation). Notes stores a copy in its own workspace. The Learn document study action accepts local files only.

Todos runs Planner v3 exclusively. `schedule-schema.mjs` defines tasks, lists, reminders and notifications. `task-service.mjs` validates input and `schedule-queries.mjs` supplies list and calendar views. FullCalendar renders scheduled tasks and Temporal handles dates and time zones. Cordis tracks background reminder scans with `fiber.task()`, guarded by `fiber.isLive` and `fiber.signal.aborted`. When unload starts, `fiber.signal` aborts synchronously and any running scan finishes before the database closes.

**The URL prefix and database format have different versions.** The [HTTP API](../plugins/todos/schedule-api.mjs) retains `/api/corilo-todos/v2/` while `identity` returns `format: 3`. Send `{ value, requestId }` to `tasks/create` and `{ id, patch }` to `tasks/update`. Missing creation IDs return `schedule/400`. Reusing an ID with different content returns `schedule/409`. Emptying Trash requires the snapshot from the unfiltered list. A failed initial identity check displays an error without falling back to v1. Startup never migrates old databases.

## Coordination and learning

SuperAgent’s [runtime.js](../packages/superagent/src/host/runtime.js) binds the Main Session, tracks ongoing goals, dispatches separate sessions and handles execution and reports. The internal `superagent-worker` and `superagent-researcher` presets declare native `availability: hidden` so they stay out of the mode picker. The queue and pending messages persist. DSH schedules playbooks. Personal memory lives in Markdown. Auxiliary decisions support per-slot controls (`decisionSlots`), and factual corrections follow the root-cause triage rule documented in [knowledge base and memory design decisions](reference/knowledge-memory-design.en.md).

DSH may delete only part of a session tree. SuperAgent fails running and blocked tasks only for Workers confirmed deleted by `workspace/session-deleted`. Deleting the Main Session clears its binding and marks pending reports undelivered. Opening Main or creating a schedule reuses the sole eligible live coordinator or creates one if none is available. Stopping or archiving a session does not trigger deletion handling. After deletion of a learning session, resuming the topic opens a new session in the same directory and keeps the learning records.

Learn Anything exposes the `learningTopics` service through [topics.js](../packages/learn-anything/src/host/topics.js), backing both the left-sidebar **Learn** overview routes (`/api/learn-anything/topics/*`) and—on the Agent side—SuperAgent’s topic tools, which are granted exclusively to the authorized, bound Main Session. Topic IDs, display names, workspaces and recent sessions are tracked separately so new chats and renames can preserve course material.

In standalone mode the first learning write in an empty workspace creates `.learn/learner.sqlite`. The route and each notebook have separate revisions. Saving a resume anchor leaves those revisions unchanged. A write transaction checks duplicate requests again and commits evidence, capability and FSRS updates together. DSH sets a daily reminder only on explicit request with a time. Creating a card does not schedule one. The web panel reads and exports learning records. Corrections go through the tutor tool. Before a copy, Tutor rechecks map membership, the revision and the full Markdown. Notes uses `namedCopy` to create a file in the selected workspace. This leaves the learning record unchanged. JSON/JSONL learner records require explicit offline migration before use. A database identity mismatch stops access. See [tutor storage and recovery](../packages/learn-anything/README.en.md#learner-storage-and-migration).

DSH supplies authentication and sandboxing. The tutor guards direct writes to `.learn/` and recognizable shell commands. The host cannot enforce a per-directory exclusion inside a workspace. Keep backups and stop execution if the sandbox is unavailable. The optional decision provider is off by default. Enabling it can share queries, material excerpts, recent dialogue and notes. Imported repository blocks require a separate opt-in.

## Backup scope

Stop related services. Back up the directories above, SQLite sidecars, custom memory files, all referenced topic workspaces and `.learn/materials/`. Preserve DSH configuration, sessions, schedules and plugin versions separately. The [Notes backup utility (Chinese)](../plugins/notes/BACKUP.zh-CN.md) covers only its selected directories. Restore in isolation and check each component with its matching version.
