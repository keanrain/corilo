# Development tools and compatibility entry points

[简体中文](README.md) | **English**

The [plugin directory](../plugins/README.en.md) covers all four packages under `plugins/` and `packages/`. The [source launcher](../launcher/README.en.md) loads Notes and Todos.

| File | Purpose |
|---|---|
| `check-dsh-versions.mjs` | Checks DSH pins for Notes, Todos and Learn Anything, their lockfiles, registered references and the tutor market entry. Check SuperAgent separately |
| `prepare-release.mjs` | Independently build, test, and pack one product with checksums and release notes; never publish to npm |
| `assemble-package-release.mjs` | Assemble validated archives and checksums for all four products |
| `test/` | Regression tests for development/release tooling without root runtime dependencies |
| `corilo.mjs` | Compatibility forwarder to launcher/corilo.mjs using the same instance configuration |
| `vendor-astryx.mjs` | Extract selected design tokens from a pinned Astryx CSS archive verified by SHA-256, without network or React installation |
| `p0.py`, `verify_delete_guard.py`, `verify_pinned.py` | Historical Files.md P0 evidence/regression tools kept at their original paths |

The P0 tools resolve the repository root relative to their own paths. See the [history index](../docs/history/README.md) for the original repository bootstrap and the [systemd examples (Chinese)](../deploy/systemd/README.md) for service configuration.

Run `npm run check:dsh` and `npm run test:tooling` for development checks. Independent release preparation is described in the [release guide](../docs/RELEASING.en.md).
