# Development and verification

[简体中文](DEVELOPMENT.md) | **English**

Run commands from the repository root with Node.js `^24.22.3 || >=26.13.1`. Each plugin has its own lockfile. This source tree targets DSH `0.4.0-alpha.1` for Notes, Todos, SuperAgent and Learn Anything. The fifth lockfile at the root belongs to the legacy application. Plugin development can skip root dependency installation.

## Choose your change

| Scope | Install and build | Verify |
|---|---|---|
| [Notes](../plugins/notes/README.md) | `npm --prefix plugins/notes ci --ignore-scripts` | `npm run test:notes` builds before testing |
| [Todos](../plugins/todos/README.en.md) | `npm --prefix plugins/todos ci --ignore-scripts` | `npm run test:todos` builds before testing |
| [Combined launcher](../launcher/README.en.md) | `npm run setup:corilo` | `npm run test:startup` |
| [SuperAgent](../packages/superagent/README.md) | `npm --prefix packages/superagent ci --ignore-scripts` then `npm --prefix packages/superagent run build` | `npm --prefix packages/superagent test` |
| [Learn Anything](../packages/learn-anything/README.en.md) | `npm run setup:learn-anything` | Run `npm run test:learn-anything` to check committed bundles before `npm run build:learn-anything` |
| [Repository tools](../scripts/README.en.md) | Node.js only | `npm run check:dsh` and `npm run test:tooling` |

Follow the [three-step setup](../README.md#start-in-three-steps) to run an instance. Use a disposable directory outside the checkout, synthetic data and an isolated DSH home. Keep notes, databases, authenticated URLs, tokens and model keys out of Git. Stay on Todos 0.10.1 for existing Planner v2 data.

## Choose the verification level

- **Docs**. Check relative links, heading anchors, script names and example arguments. Compare the product list with [PRODUCTS](../scripts/prepare-release.mjs) and the [release matrix](../.github/workflows/publish-packages.yml). `check:dsh` currently checks all four manifests, lockfiles, registered references and the tutor market entry.
- **Host**. Verify real Cordis and DSH loading and tool calls for plugin changes. With pnpm installed, run `npm --prefix packages/superagent run test:boot` or `npm run test:boot:learn-anything`. Set `SUPERAGENT_DSH` or `LEARN_ANYTHING_DSH` to the compatible DSH `lib/bin.js` if needed. Both use a mock model.
- **Browser**. Install `requirements-dev.txt` and Playwright Chromium, then use the built plugins above. Exercise affected pages after UI and shared-entry changes. Verify live models, physical phones and NAS separately.

| Browser scope | Command or workflow |
|---|---|
| Files.md, route boundaries and locale switching | `npm --prefix plugins/notes run test:browser` |
| Planner v3 and language switching | Run `npm run setup:corilo` then `npm --prefix plugins/todos run test:planner:browser` and `npm --prefix plugins/todos run test:browser` |
| SuperAgent overview and keyboard navigation | `python3 packages/superagent/test/overview_browser.py` |
| Tutor cards and learning flows | Run `npm --prefix packages/learn-anything run test:browser` and `npm --prefix packages/learn-anything run eval:mock`. See [evaluation](../packages/learn-anything/eval/README.md) |
| Notes, Todos, SuperAgent and Learn Anything together | Build the four plugins above, install pnpm and Playwright, then run `python3 launcher/test/plugins_browser.py` |
| SuperAgent | Check the Main Session, dispatch, reports and Decision Inbox in a test profile. |

## Upgrades and releases

See [release preparation](RELEASING.en.md) for versions, packaging and verification. To exercise a Notes upgrade, provide two built archives with different client assets and run `node plugins/notes/test/upgrade.mjs /absolute/previous.tgz /absolute/next.tgz`. The script starts DSH in a temporary directory and checks configuration, synthetic content, authentication and assets. Exercise the UI separately.

## Legacy maintenance

Only install root dependencies with `npm ci --ignore-scripts` when working on `app/`. Root `npm start` and `npm test` serve the legacy app. Run its additional browser checks for file interface and UI changes as described in [AGENTS](../AGENTS.md). Use disposable databases for cloud and Worker checks. See the [legacy cloud service](../app/cloud/README.md) and [archive](history/README.md).
