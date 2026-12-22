# Todos · Personal tasks and calendar

[简体中文](README.md) | **English**

`@corilo/dsh-todos` 0.13.4 uses Node.js `^24.22.3 || >=26.13.1` and DSH `0.3.0-rc.1`. Direct UI actions require no model key. Agent tools and the page share one personal task database, separate from DSH execution plans and Markdown checklists.

## Check the data version first

| Situation | Configuration and data directory |
|---|---|
| First Planner v3 instance | Set `root` to an empty directory. The bundled example and launcher use Planner v3 by default |
| Existing Planner v3 instance | Keep the same directory. Existing `planner: true` settings can stay |
| Existing Planner v2 data | **Keep Todos 0.10.1 and the original directory.** v3 cannot open or migrate v2 data. Try v3 in a separate configuration with an empty directory |
| Existing v1 instance | Keep Todos 0.12.0 with the original directory and omit `planner`. 0.13.4 refuses to open or migrate v1. Preserve browser drafts and use a separate empty directory for v3 |

## Installation and startup

For Notes and Todos together from source, follow the [three-step setup](https://github.com/keanrain/corilo#start-in-three-steps). For Todos alone, download and verify the archive from [GitHub Releases](https://github.com/keanrain/corilo/releases) and run these commands in a new installation directory.

```sh
npm init -y
npm install --save-exact --ignore-scripts @deepseek-ai/dsh@0.3.0-rc.1
npm install --save-exact --ignore-scripts /absolute/corilo-dsh-todos-0.13.4.tgz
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
- Month, week, day and agenda views display tasks with a start. Rescheduling on the calendar updates the same task. All-day entries use dates and timed entries use explicit instants. Ends are exclusive.
- Reminders persist. Browser alerts need permission and an open page. A claim allows one delivery attempt. Reminders claimed together produce one in-app alert and at most one browser notification. Open the summary to view each reminder individually.
- Agent tools include `corilo_todos_list`, `corilo_todos_read`, `corilo_todos_create`, `corilo_todos_update` and `corilo_todos_export`. `corilo_calendar_list` only queries a time range. v3 removed the old write-version checks and request receipts. Check existing records when a write outcome is uncertain.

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
