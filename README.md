# Corilo 可里

**English** | [简体中文](README.zh-CN.md)

Corilo provides four independent plugins for **DeepSeek Harness (DSH)**. Harness manages authentication, models, sessions and permissions. Everyday note editing and task planning work without a model.

| What you want to do | Plugin | Source launcher |
|---|---|---|
| Edit Markdown, journals, checklists and attachments in Files.md | [Notes](plugins/notes/README.md) · `@corilo/dsh-notes` | Enabled by default |
| Schedule tasks and reminders in lists and on a calendar | [Todos](plugins/todos/README.en.md) · `@corilo/dsh-todos` | Planner v3 by default |
| Delegate work, review results and make decisions in a Main Session | [SuperAgent](packages/superagent/README.md) · `@corilo/superagent` | Install separately in DSH |
| Plan a course, practice, verify understanding and review over time | [Learn Anything](packages/learn-anything/README.en.md) · `@corilo/learn-anything` | Install separately in DSH |

Already using DSH? Pick the packages you need from [GitHub Releases](https://github.com/keanrain/corilo/releases), [verify the downloads](docs/RELEASING.en.md) and follow each plugin’s setup guide. Notes, Todos and SuperAgent require DSH `0.3.0-rc.1`. Learn Anything requires a separate DSH `0.2.2-rc.5` installation.

## Start in three steps

To try **Notes + Todos** from source, use Node.js `^24.22.3 || >=26.13.1` and the DSH `0.3.0-rc.1` dependencies pinned in each lockfile. Run these commands at the repository root with a new absolute instance path outside the checkout.

**Keep Todos 0.10.1 and the original directory for existing Planner v2 data.** Planner v3 needs a new, empty data directory. There is no v2 migration tool. Older configurations that omit `planner` retain v1 behavior. See [Todos compatibility](plugins/todos/README.en.md).

```sh
npm run setup:corilo
npm run init:corilo -- --directory /absolute/corilo-instance
npm run start:corilo -- --directory /absolute/corilo-instance
```

Open the private authenticated URL printed by Harness (default port 3000). Choose Notes or Tasks in the sidebar. Stop with Ctrl+C. Subsequent starts need only the last command. The [launcher guide](launcher/README.en.md) covers preflight checks, port selection and configuration paths.

Notes live in ordinary files and personal tasks in SQLite. Markdown checkboxes stay separate from the calendar. Browser notifications require permission and an open page. In-app reminder history persists after you close it.

[Documentation](docs/README.en.md) · [Development and tests](docs/DEVELOPMENT.en.md) · [Product scope](docs/PRODUCT.en.md) · [Versions and downloads](docs/RELEASING.en.md)
