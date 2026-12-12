# Corilo architecture

[简体中文](TECHNICAL_DESIGN.md) | **English**

Notes, Todos and SuperAgent require DSH `0.3.0-rc.1`. Learn Anything requires a separate DSH `0.2.2-rc.5` installation. DSH supplies authentication, sessions, models, tool permissions and scheduling. Each of the four plugins has its own entry point, lockfile and archive. The [launcher](../launcher/corilo.mjs) composes Notes and Todos for new instances, validates known configurations and delegates startup to Harness. SuperAgent and Learn Anything use separate DSH profiles.

## From UI to storage

| Plugin | Call path | Persistent data |
|---|---|---|
| [Notes](../plugins/notes/index.mjs) | Files.md iframe → `workspace-api.mjs` → `WorkspaceStore` and `NotesStore` | Markdown, media and settings under the notes root |
| [Todos](../plugins/todos/index.mjs) | Planner UI or Agent tools → `ScheduleService` → Node SQLite | `todos.sqlite` in a dedicated directory |
| [SuperAgent](../packages/superagent/src/host/index.js) | Coordinator preset → `SuperagentRuntime` → Worker sessions → asynchronous reports | `~/.dsh/corilo-superagent/superagent.db` by default and a configurable `memory.md` |
| [Learn Anything](../packages/learn-anything/cordis.patch.yml) | Tutor, examiner and checker presets → learning tools and workspace | Learning records and materials in `.learn/` plus the `topics.sqlite` registry |

## Files and scheduling

The Notes UI and Agent share a write queue and check file versions. A persistent iframe loads pinned Files.md assets from `plugins/notes/vendor/filesmd/`. Adapters handle host authentication, lifecycle and file access. Preserve upstream source, licenses and CSP.

Todos selects Planner v3 with `planner: true`. `schedule-schema.mjs` defines tasks, lists, reminders and notifications. `task-service.mjs` validates input and `schedule-queries.mjs` supplies list and calendar views. FullCalendar renders scheduled tasks and Temporal handles dates and time zones.

**The URL prefix and database format have different versions.** The [HTTP API](../plugins/todos/schedule-api.mjs) retains `/api/corilo-todos/v2/` while `identity` returns `format: 3`. Send only `{ value }` to `tasks/create` and `{ id, patch }` to `tasks/update`. Omit v2 `requestId` and version fields. The separate v1 path uses `TodoStore` and `core.mjs`. Startup never migrates old databases.

## Coordination and learning

SuperAgent’s [runtime.js](../packages/superagent/src/host/runtime.js) binds the Main Session, dispatches separate sessions and handles execution, review and reports. The queue and pending messages persist. DSH schedules playbooks. Personal memory lives in Markdown.

Learn Anything exposes the `learningTopics` service through [topics.js](../packages/learn-anything/src/host/topics.js). SuperAgent grants topic tools only to the authorized, bound Main Session. Topic IDs, display names, workspaces and recent sessions are tracked separately so new chats and renames can preserve course material.

The first learning write in an empty workspace creates `.learn/learner.sqlite`. Verification, mastery and review scheduling commit together after a revision check following grading. DSH reminders are scheduled separately after commit. Failure to schedule does not roll back grades. Existing JSON/JSONL data stays on the original backend until explicit migration. A database identity mismatch stops access. See [tutor storage and recovery](../packages/learn-anything/README.en.md#learner-storage-and-migration).

## Backup scope

Stop related services. Back up the directories above, SQLite sidecars, custom memory files, all referenced topic workspaces and `.learn/materials/`. Preserve DSH configuration, sessions, schedules and plugin versions separately. The [Notes backup utility (Chinese)](../plugins/notes/BACKUP.zh-CN.md) covers only its selected directories. Restore in isolation and check each component with its matching version.
