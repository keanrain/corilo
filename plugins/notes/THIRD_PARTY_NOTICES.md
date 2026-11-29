# Third-party notices

The Corilo plugin source is distributed under the accompanying MIT license.
Harness, Cordis, Schemastery and other npm runtime dependencies are installed
as separate packages and retain their own licenses and notices. The pinned
DeepSeek Harness packages use MIT; inspect the installed dependency tree when
redistributing a complete installation. System Git is invoked as an external
executable and is not included in the plugin tarball.

React and the Harness store are supplied by the host, not bundled again.

## Files.md workspace (MIT and bundled third-party licenses)

The complete pinned Files.md web tree is included under `vendor/filesmd/web/`.
Source: https://github.com/zakirullin/files.md at commit
`9e948ba6071e320c41c866f92817cf96f9bb7ba6`.
The original web files are preserved; runtime integration transforms are in
`workspace-api.mjs`, and the host adapter is in `workspace/`.

Files.md copyright and MIT terms: `vendor/filesmd/LICENSE`.
Its bundled libraries (including CodeMirror 5, HyperMD and related assets) retain
upstream notices in `vendor/filesmd/web/lib/LICENSES.txt` and individual files.
