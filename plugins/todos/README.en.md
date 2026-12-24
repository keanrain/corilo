# Todos · Personal tasks and calendar

[简体中文](README.md) | **English**

`@corilo/dsh-todos` 0.15.0 uses Node.js `^24.22.3 || >=26.13.1` and DSH `0.4.0-alpha.1`. Direct UI actions require no model key. Agent tools and the page share one personal task database, separate from DSH execution plans and Markdown checklists.

## Check the data version first

| Situation | Configuration and data directory |
|---|---|
| First Planner v3 instance | Set `root` to an empty directory. The bundled example and launcher use Planner v3 by default |
| Existing Planner v3 instance | Keep the same directory. Existing `planner: true` settings can stay |
| Existing Planner v2 data | **Keep Todos 0.10.1 and the original directory.** v3 cannot open or migrate v2 data. Try v3 in a separate configuration with an empty directory |
| Existing v1 instance | Keep Todos 0.12.0 with the original directory and omit `planner`. 0.15.0 refuses to open or migrate v1. Preserve browser drafts and use a separate empty directory for v3 |

## Installation and startup

For Notes and Todos together from source, follow the [three-step setup](https://github.com/keanrain/corilo#start-in-three-steps). For Todos alone, download and verify the archive from [GitHub Releases](https://github.com/keanrain/corilo/releases) and run these commands in a new installation directory.

```sh
npm init -y
npm install --save-exact --ignore-scripts @deepseek-ai/dsh@0.4.0-alpha.1
npm install --save-exact --ignore-scripts /absolute/corilo-dsh-todos-0.15.0.tgz
```

Save this **v3 configuration** as `todos.patch.yml`. Substitute absolute paths for the entry and data directory. Keep task storage separate from notes, history, credentials and session directories. With Notes, add `notesRoot` under `config` to reject overlapping paths. This setting does not restrict other host tools.

```yaml
- insert:
    - id: corilo-todos
      name: /absolute/corilo-install/node_modules/@corilo/dsh-todos/index.mjs
      config:
        root: /absolute/corilo-instance/todos-v3
```

```sh
./node_modules/.bin/dsh web --patch /absolute/todos.patch.yml --no-open --port 3000
```

Open the private authenticated URL printed by Harness and select Todos in the sidebar. For a persistent service keep the working directory, port, `DSH_HOME` and `DSH_AGENTS_HOME` stable.

## Planner v3

- Type `/todo` in chat to browse today’s and overdue tasks. Type `/todo tomorrow 3pm Submit report` to add a scheduled task.
- Quick entry recognizes dates. Tasks support color-coded lists, priorities, time ranges, reminders, sorting, moving, deletion and restoration. Move or delete all remaining tasks, including completed ones, before deleting a list. The interface asks for confirmation before deleting a list, permanently deleting an individual task or emptying Trash.
- You can edit another task during quick entry. If you switch views or open another editor before the new task is saved, your current selection and input stay in place.
- Empty Trash appears only when there are no filters. The confirmation shows the count when the dialog opened. If a task is added, restored or deleted again, close the dialog and review the refreshed list before confirming again.
- Month, week, day and agenda views display tasks with a start. Rescheduling on the calendar updates the same task. All-day entries use dates and timed entries use explicit instants. Ends are exclusive.
- Reminders persist. Browser alerts need permission and an open page. A claim allows one delivery attempt. Reminders claimed together produce one in-app alert and at most one browser notification. Open the summary to view each reminder individually.
- Agent tools include `corilo_todos_list`, `corilo_todos_read`, `corilo_todos_create`, `corilo_todos_update` and `corilo_todos_export`. `corilo_calendar_list` only queries a time range. v3 does not keep durable write receipts.

### Writes and retries

The HTTP endpoint `tasks/create` requires both `value` and `requestId`. A missing ID returns `schedule/400` without creating a task. Quick entry, the new task editor and Duplicate each keep their own request ID until creation is confirmed. Duplicate tracks retries per source task. Other tasks can still autosave while quick entry or duplication is pending. Retrying the same submission reuses the ID. Changing the submitted content or starting another creation after success generates a new ID. The service caches only the last 500 keyed creations in memory. If a reply is lost, check the task list first. Retries after a page reload, service restart or cache eviction can create duplicates.

Unfiltered Trash results from `tasks/list` include `trashSnapshot`. Pass this value as the required `snapshot` argument to `tasks/empty-trash`. The server verifies the snapshot and empties Trash in one write transaction. A changed snapshot returns `schedule/409`. A missing or invalid snapshot returns `schedule/400`. Both errors leave every task intact. Save drafts and reload older pages after upgrading.

## Export and backup

The v3 export contains `format: 3`, database identity, export time, lists and tasks. Full recovery requires the database as well. Save pending edits and stop all writers before an upgrade. Back up the **entire task directory**, including `todos.sqlite` and WAL sidecars. Restore into a fresh directory and check it with the matching version. Notes backups exclude Todos.

## Source verification

Run from the repository root. Browser checks require `requirements-dev.txt` and Playwright Chromium. The last command checks live language switching.

```sh
npm run setup:corilo
npm run test:todos
npm --prefix plugins/todos run test:planner:browser
npm --prefix plugins/todos run test:browser
```

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for dependencies and licenses.
