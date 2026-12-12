# DSH 插件导航

**简体中文** | [English](README.en.md)

四个插件分别安装和构建。Notes、Todos 和 SuperAgent 仅支持 DSH `0.3.0-rc.1`。Learn Anything 仍需单独安装在 DSH `0.2.2-rc.5`。按目标选择入口。

| 插件 | 源码与使用指南 | 启用方式 |
|---|---|---|
| Notes | [plugins/notes](notes/README.zh-CN.md) | [源码组合](../README.zh-CN.md#三步启动)或[单笔记实例](notes/QUICKSTART.zh-CN.md) |
| Todos | [plugins/todos](todos/README.md) | 源码组合启用 Planner v3。独立安装时在 DSH 配置指定 `planner: true` 和新目录 |
| SuperAgent | [packages/superagent](../packages/superagent/README.md) | 将插件装入 Web profile，打开主会话 |
| Learn Anything | [packages/learn-anything](../packages/learn-anything/README.md) | 将插件装入 Web profile，选择学习导师预设 |

已有 Planner v2 库请保留 Todos 0.10.1。省略 `planner` 只适用于旧 v1 配置。笔记包的 `corilo-import-todos` 仅把 v1 数据单向追加为 Markdown 清单。

[版本与安装包](../docs/RELEASING.md) · [开发命令](../docs/DEVELOPMENT.md) · [存储与备份](../docs/TECHNICAL_DESIGN.md)
