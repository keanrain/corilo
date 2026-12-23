# Source launcher

[简体中文](README.md) | **English**

The [three-step setup](../README.md#start-in-three-steps) loads Notes and Todos Planner v3 in a new instance. Keep the original directories and Todos 0.12.0 for v1 or 0.10.1 for v2. The launcher accepts known Notes-only and two-plugin configurations. Install [SuperAgent or Learn Anything](../plugins/README.en.md) in an existing DSH Web profile.

## Check an existing instance

```sh
npm run check:corilo -- --directory /absolute/corilo-instance
npm run start:corilo -- --directory /absolute/corilo-instance --port 3000
```

- Use an absolute instance path without symlinks, separate from the checkout. `init` refuses to overwrite configuration. `check` verifies paths, dependencies and client builds. Startup checks the SQLite format.
- `notes.patch.json` holds the Notes configuration and `corilo.patch.json` holds the composition. Both contain absolute paths. Preserve configuration and data when moving the checkout and check the paths before starting.
- [corilo.mjs](corilo.mjs) is the entry point. `scripts/corilo.mjs` forwards legacy invocations. Review and install the [systemd example](../deploy/systemd/README.md) manually.

## Four plugins in one instance

The launcher passes `CORILO_INSTANCE_ROOT` to DSH for new instances. Each plugin owns its schema and transactions. Cross-plugin operations use host services. DSH and the OS enforce permissions. Workspace association is unchanged.

| Owner | Paths relative to the instance |
|---|---|
| Notes | Original Markdown and attachments in `notes/`, optional legacy `state/` |
| Todos | `data/todos/todos.sqlite` for Planner v3 |
| SuperAgent 0.6.2 and newer | `data/superagent/superagent.sqlite` for coordination and Main Session binding, default memory in `assistant/memory.md` |
| Learn Anything 0.4.0-alpha.4 and newer | Registry in `data/learning/topics.sqlite`, per-topic records in `data/learning/topics/<id>/learner.sqlite` |
| Learning materials and exercises | The session keeps `learning/<id>/` as its working directory. Materials live under `.learn/materials/`. Retain both matching `.corilo-topic` files under `.learn/` and the topic's record directory. |
| DSH | Host state in `runtime/harness/` and `runtime/agents/`, default documents directory in `workspace/` |

Initialization only writes configuration. Install the optional packages in the same instance's Web profile before launching. If starting DSH directly, use the same instance variable, both DSH homes and the same profile. Standalone installs, explicit `root` and external `topicsRoot` retain their own storage. Historical `notes/` topics stay in place. Set the same instance variable for offline learner tools.

## Check, back up and restore

These examples assume an instance at `/srv/corilo` and a writable parent directory at `/srv/backups`. Use absolute paths without symlinks and new destination names. Stop the launcher, other DSH processes and all writers before any command except `status`. The launcher and instance maintenance share a `.corilo-operation` lock. After a crash, check the recorded PID, verify all writers have stopped and preserve a copy before clearing a stale lock.

```sh
npm run data:corilo -- status --directory /srv/corilo
npm run data:corilo -- check --directory /srv/corilo
npm run data:corilo -- backup --directory /srv/corilo --output /srv/backups/snapshot-1
npm run data:corilo -- restore --from /srv/backups/snapshot-1 --directory /srv/restore-1 --preview
npm run data:corilo -- restore --from /srv/backups/snapshot-1 --directory /srv/restore-1 --apply
npm run data:corilo -- restore --from /srv/backups/snapshot-1 --directory /srv/inspect-todos --plugin todos --apply
```

- `status` lists expected paths and their presence. Optional stores and databases awaiting a first write may be absent. `check` inspects copies including WALs for integrity, schema, foreign keys and identities. Both commands cover the instance layout. They do not discover arbitrary DSH settings or scan a user's home directory.
- `backup` copies the instance and verifies a SHA-256 manifest. Protect plaintext backups containing credentials, sessions and personal data. Only restore trusted snapshots. Separately preserve external databases, profiles, projects and workspaces. Detected external memory files or topic paths block backup. The tool refuses links, special files and source-linked plugins. Installed profile `node_modules` may contain relative symlinks within that dependency tree. Package hardlinks become regular copies.
- `--plugin superagent` extracts task files under `assistant/tasks/` and the coordination database. Restore the whole instance for `workspace/`, DSH sessions and schedules. Task records hold absolute paths, so copies at other paths are for inspection only. Keep linked dependency trees such as Python virtual environments outside the instance to avoid blocking backups.
- `restore` verifies and previews by default. Use `--plugin notes|todos|superagent|learning` to extract one set of directories for inspection. Existing data is never merged or overwritten. Custom memory, historical Notes topics and DSH sessions may live elsewhere. A full restore retains absolute paths, so a different destination is for inspection only. To resume service, stop writers, move any existing directory aside and restore to the original path with matching source paths, versions and profile. Run `check:corilo` and `data:corilo -- check` before starting.

## Offline migration

Existing configurations keep using `todos/`. Only known two-plugin Notes and Planner v3 configurations can migrate. Upgrade the optional packages, locate standalone stores and make a separate offline backup first. Follow each plugin's own guide for older SuperAgent schemas and JSON learning records. Keep the original environment until migration.

```sh
npm run data:corilo -- migrate --directory /srv/corilo --preview
npm run data:corilo -- migrate --directory /srv/corilo --output /srv/backups/before-layout --apply
npm run data:corilo -- check --directory /srv/corilo
```

Migration looks for `todos/`, `learning/` and optional `superagent/` inside the instance. To copy a separate SuperAgent store, add `--superagent-root /absolute/old-superagent` to both commands. Only `superagent.db`, SQLite sidecars and the default `memory.md` are accepted there. Retain the external originals for rollback. Review explicit plugin settings as they still take precedence.

Apply needs space for a copy and a new backup destination on the same filesystem. The tool converts and validates a private copy, moves the original to the backup's `instance/` directory, then renames the copy into place. If power fails between renames, keep services stopped, inspect the backup, lock and sibling `.corilo-stage-*` directories and recover the complete old snapshot first. Never initialize the missing path.
