# DSH plugin directory

[简体中文](README.md) | **English**

The four plugins install and build independently. Notes, Todos and SuperAgent require DSH `0.3.0-rc.1`. Learn Anything requires a separate DSH `0.2.2-rc.5` installation.

| Plugin | Source and guide | How to enable |
|---|---|---|
| Notes | [plugins/notes](notes/README.md) | [Source pair](../README.md#start-in-three-steps) or [Notes only](notes/QUICKSTART.en.md) |
| Todos | [plugins/todos](todos/README.en.md) | The source pair enables Planner v3. For a separate installation set `planner: true` and use a fresh directory |
| SuperAgent | [packages/superagent](../packages/superagent/README.md) | Install in a Web profile and open the Main Session |
| Learn Anything | [packages/learn-anything](../packages/learn-anything/README.en.md) | Install in a Web profile and choose the tutor preset |

Keep Todos 0.10.1 for existing Planner v2 databases. Omitting `planner` selects legacy v1. The Notes utility `corilo-import-todos` only appends a one-way Markdown checklist export from v1.

[Versions and downloads](../docs/RELEASING.en.md) · [Developer commands](../docs/DEVELOPMENT.en.md) · [Storage and backups](../docs/TECHNICAL_DESIGN.en.md)
