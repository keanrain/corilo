# Plugin versions and distribution

[简体中文](RELEASING.md) | **English**

Choose a prerelease on [GitHub Releases](https://github.com/keanrain/corilo/releases). Download each required `.tgz` and the matching `SHA256SUMS`. Notes, Todos and SuperAgent require DSH `0.3.0-rc.1`. Learn Anything requires a separate DSH `0.2.2-rc.5` installation. This table describes the source tree. For older releases check their own `release-manifest.json`.

| Product selector | Directory and installation guide | Version | Before installing |
|---|---|---|---|
| `notes` | [plugins/notes](../plugins/notes/README.md) | 0.13.0 | The package CLI creates a Notes-only instance |
| `todos` | [plugins/todos](../plugins/todos/README.en.md) | 0.12.0 | Give Planner v3 a new directory and keep 0.10.1 for existing v2 data |
| `superagent` | [packages/superagent](../packages/superagent/README.md) | 0.5.0 | Requires an existing DSH profile |
| `learn-anything` | [packages/learn-anything](../packages/learn-anything/README.en.md) | 0.3.0-beta.4.2 | Requires its own DSH installation |

## Verify and install

Run `sha256sum -c SHA256SUMS` in the download directory if you have all the assets. For one archive, run `sha256sum filename.tgz` and compare its digest with the matching line. Stop on a mismatch. Save your work, stop services and [back up each data location](TECHNICAL_DESIGN.en.md#backup-scope) before upgrading. Follow the linked package guides to enable plugins. The root package and launcher are for source checkouts only.

## Prepare one package locally

Use Node.js `^24.22.3 || >=26.13.1` from the repository root. Install from the selected directory’s lockfile, then pass its product selector. For example, to prepare SuperAgent run the following commands.

```sh
npm --prefix packages/superagent ci --ignore-scripts
npm run prepare:release -- superagent
```

The [preparation script](../scripts/prepare-release.mjs) checks the manifest, lockfile, version, matching `CHANGELOG.md` heading and DSH declaration, then builds, tests and validates the archive. A full Notes backup and restore test needs restic. Output defaults to `dist/releases/<product>/<version>/`. Append `--output /absolute/new-directory` for a different unused path. Outputs include the archive, checksums, `release.json` and `RELEASE_NOTES.md`. The [manual workflow](../.github/workflows/prepare-release.yml) also produces a candidate archive.

## Maintain and publish prereleases

1. Update only the affected package’s version, lockfile and changelog. Maintain the tutor’s `market/index.json` as well. Use a new version when distributed contents change. When adding a plugin, check the [product map](../scripts/prepare-release.mjs), [release matrix](../.github/workflows/publish-packages.yml), [compatibility checks](../scripts/check-dsh-versions.mjs) and both languages of the docs.
2. After authorization, push a `packages-YYYYMMDD` tag on a commit already merged into `main`. A numeric suffix such as `.1` supports another release that day. Ordinary branch pushes and PRs do not publish.
3. The matrix builds and validates each of the four packages. Notes requires a restic restore. After all jobs pass, the workflow creates a draft, uploads four archives, changelogs, instructions, the manifest and checksums, then downloads and verifies the assets before publishing a prerelease. Existing releases are never overwritten. Investigate any draft left after a failure.

Only the publishing job has repository write access. These workflows do not run `npm publish`, change `private`, migrate instances or deploy services. Validate live models, physical phones and target deployments separately.
