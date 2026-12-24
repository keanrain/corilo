# Corilo 可里

[English](README.md) | **简体中文**

Corilo 为 **DeepSeek Harness（DSH）** 提供四个独立插件。DSH 管理登录、模型、会话和权限。直接编辑笔记、安排任务无需配置模型。

| 想做什么 | 安装哪个插件 | 源码启动器 |
|---|---|---|
| 在 Files.md 中编辑 Markdown、日记、清单和附件 | [Notes](plugins/notes/README.zh-CN.md) · `@corilo/dsh-notes` | 默认启用 |
| 在清单与日历中管理同一批任务，安排时间和提醒 | [Todos](plugins/todos/README.md) · `@corilo/dsh-todos` | 默认启用 Planner v3 |
| 从主会话分派工作、审查结果、处理待决定事项 | [SuperAgent](packages/superagent/README.md) · `@corilo/superagent` | 另装到已有 DSH |
| 规划学习路线、练习、核验理解、间隔复习 | [Learn Anything](packages/learn-anything/README.md) · `@corilo/learn-anything` | 另装到已有 DSH |

已有 DSH 实例可直接从 [GitHub 预发布](https://github.com/keanrain/corilo/releases) 选择所需安装包，按[分发指南](docs/RELEASING.md)核对校验和，再按各插件指南启用。当前源码中的 Notes、Todos、SuperAgent 和 Learn Anything 均适配 DSH `0.4.0-alpha.1`。

## 三步启动

从源码体验 **Notes + Todos**，使用 Node.js `^24.22.3 || >=26.13.1` 和各包锁定的 DSH `0.4.0-alpha.1`。在仓库根目录执行，实例路径换成仓库之外的新绝对路径。

Todos 仅运行 Planner v3，无需配置 `planner`。已有 v3 库可沿用原目录。首次使用请指定空目录。v1、v2 旧库请分别保留 Todos 0.12.0、0.10.1 和原目录。详见[版本兼容说明](plugins/todos/README.md)。

```sh
npm run setup:corilo
npm run init:corilo -- --directory /absolute/corilo-instance
npm run start:corilo -- --directory /absolute/corilo-instance
```

打开终端打印的私有鉴权地址，默认端口为 3000。在侧栏打开笔记或任务，按 Ctrl+C 停止。以后只需运行最后一条命令。[启动器说明](launcher/README.md) 包含预检、端口和配置路径。

笔记保存在普通文件中，个人任务保存在 SQLite。Markdown 勾选项不会自动同步到日历。网页通知需主动授权，关闭页面后仍保留站内记录，但不会推送。

[文档导航](docs/README.md) · [开发与测试](docs/DEVELOPMENT.md) · [产品范围](docs/PRODUCT.md) · [版本与下载](docs/RELEASING.md)
