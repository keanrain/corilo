# Corilo Workspace quick start

[简体中文](QUICKSTART.zh-CN.md) | **English**

The notes plugin integrates the complete Files.md frontend with Harness. One plugin handles notes, Markdown checklists, and journals (reading and editing only) while retaining native menus and features. Files live in an ordinary host directory; Git, a Corilo account, and a model key are not required.

## Start Notes only

Use Node.js `^24.22.3 || >=26.13.1` from the repository root with a new absolute instance directory outside the checkout. To include Todos, follow the [combined launcher guide](https://github.com/keanrain/corilo#start-in-three-steps) with a separate instance instead.

```sh
npm --prefix plugins/notes ci --ignore-scripts
npm --prefix plugins/notes run build
node plugins/notes/cli.mjs init --directory /absolute/corilo-instance
node plugins/notes/cli.mjs start --config /absolute/corilo-instance/notes.patch.json
```

Open the private URL printed by Harness, dismiss model setup and select Notes.

## Installing a standalone package

In a new installation directory:

```sh
npm init -y
npm install --ignore-scripts /absolute/corilo-dsh-notes-0.15.7.tgz
npx --no-install corilo-notes init --directory /absolute/corilo-instance
npx --no-install corilo-notes start --config /absolute/corilo-instance/notes.patch.json
```

Existing DSH installations can load the entry using the included `notes.patch.example.yml`, with the host root configured. Restart the service and refresh the browser after package upgrades. Keep Harness pinned to 0.4.0-alpha.2 rather than upgrading the host independently and guessing compatibility. Upgrading an existing `0.3.0-rc.1` instance to `0.4.0-alpha.2` performs a one-way v3 migration of `workspace.json` and `schedule.json`; back up `runtime/harness` first.

If an instance manages DSH through its own package.json, declare `"@deepseek-ai/dsh": "0.4.0-alpha.2"`, not npm's default `^0.4.0-alpha.2`. Later plugin installation may resolve that range again and upgrade the host. Check the installed version with `npm ls @deepseek-ai/dsh` both before and after installation. For a new isolated installation use `npm install --save-exact --ignore-scripts @deepseek-ai/dsh@0.4.0-alpha.2`. Back up instances using a different version and validate a separate installation first; do not directly downgrade or rewrite a live instance.

## Agent workspace and steward rules

The notes directory is registered automatically as a DSH workspace, so Agent sessions can use it directly. Optional: review `templates/AGENTS.en.md` and copy it yourself into the notes root as `AGENTS.md`; DSH loads it automatically. The plugin never writes it for you.

## Use and upgrades

Use the native file tree, creation, search, title rename, split panes, and checklists as in Files.md. Notes save automatically. Save problems appear below the editor. New notes go to `inbox/` by default. The folder menu creates notes in the selected directory. Each library restores the main editor’s note, cursor, and scroll position; there is no capture page or Agent button. Agent is reached from the host sidebar and the workspace is preserved on return. Ordinary recording does not call a model.

Conflicts and unknown save results retain input. Verify the file or explicitly save a separate copy; do not automatically resend. Leaving an unsaved page prompts a warning; refresh/crash recovery is not promised.

Keep the existing task configuration and database. To export v1 tasks to Markdown, [follow the guide](README.md#existing-installations-and-sqlite-todos) to stop services, back up and preview first. Legacy `interface: classic` opens Files.md with a warning.

For a persistent Linux service, see the [Linux guide (Chinese)](LINUX.zh-CN.md). Target devices, remote access, autostart, and NAS still require actual validation; examples do not install a service automatically.
