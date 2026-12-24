# DSH 插件导航

**简体中文** | [English](README.en.md)

四个插件分别安装和构建。当前源码中的 Notes、Todos、SuperAgent 和 Learn Anything 均适配 DSH `0.4.0-alpha.1`。按目标选择入口。

| 插件 | 源码与使用指南 | 启用方式 |
|---|---|---|
| Notes | [plugins/notes](notes/README.zh-CN.md) | [源码组合](../README.zh-CN.md#三步启动)或[单笔记实例](notes/QUICKSTART.zh-CN.md) |
| Todos | [plugins/todos](todos/README.md) | 源码组合和独立安装均启用 Planner v3，首次使用请指定空目录 |
| SuperAgent | [packages/superagent](../packages/superagent/README.md) | 将插件装入 Web profile，打开主会话 |
| Learn Anything | [packages/learn-anything](../packages/learn-anything/README.md) | 将插件装入 Web profile，选择学习导师预设 |

已有 Planner v2 库请保留 Todos 0.10.1。已有 v1 库请保留 Todos 0.12.0。笔记包的 `corilo-import-todos` 仅把 v1 数据单向追加为 Markdown 清单。

[版本与安装包](../docs/RELEASING.md) · [开发命令](../docs/DEVELOPMENT.md) · [存储与备份](../docs/TECHNICAL_DESIGN.md)
