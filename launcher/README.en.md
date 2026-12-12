# Source launcher

[简体中文](README.md) | **English**

The [three-step setup](../README.md#start-in-three-steps) loads Notes and Todos Planner v3 in a new instance. Keep Todos 0.10.1 and its original data directory for v2. Legacy configurations without `planner` use v1. The launcher accepts known Notes-only and two-plugin configurations. Install [SuperAgent or Learn Anything](../plugins/README.en.md) in an existing DSH Web profile.

## Check an existing instance

```sh
npm run check:corilo -- --directory /absolute/corilo-instance
npm run start:corilo -- --directory /absolute/corilo-instance --port 3000
```

- Use an absolute instance path without symlinks, separate from the checkout. `init` refuses to overwrite configuration. `check` verifies paths, dependencies and client builds. Startup checks the SQLite format.
- `notes.patch.json` holds the Notes configuration and `corilo.patch.json` holds the composition. Both contain absolute paths. Preserve configuration and data when moving the checkout and check the paths before starting.
- `notes/` holds files, `todos/` tasks, `runtime/` host state and `workspace/` workspace data. Keep the authenticated URL private.
- [corilo.mjs](corilo.mjs) is the entry point. `scripts/corilo.mjs` forwards legacy invocations. Review and install the [systemd example](../deploy/systemd/README.md) manually.
