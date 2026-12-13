# Corilo 接手指南

从[开发指南](DEVELOPMENT.md)选择要运行的插件。当前源码中的四个包都使用 DeepSeek Harness（DSH）`0.3.0-rc.1`，各自维护依赖锁、测试和发行包。

| 要验证的流程 | 从哪里开始 | 容易遗漏的条件 |
|---|---|---|
| 笔记与日程 | [源码启动器](../launcher/corilo.mjs)为新实例加载 [Notes](../plugins/notes/README.zh-CN.md) 和 [Todos](../plugins/todos/README.md) | Planner v3 首次启用需要空目录。要继续使用 v2 数据，请保留 Todos 0.10.1 和原目录。 |
| 任务分派与汇报 | 在已有 DSH 中单独启用 [SuperAgent](../packages/superagent/README.md) | 从主会话分派任务，确认 Worker 完成后，主会话能收到结果。 |
| 从主会话继续学习 | 在同一 DSH Web profile 中另装 [Learn Anything](../packages/learn-anything/README.md) | 在绑定的主会话中打开已有主题，核对进度与待复习数量。导师也可单独使用。 |

## 已发布版本的验证记录

[提交 `3446129`](https://github.com/keanrain/corilo/commit/3446129eabb779cf64f0099d7c6e1d64e41bd738) 对应 [`packages-20261211.1` 预发布](https://github.com/keanrain/corilo/releases/tag/packages-20261211.1)。以下结果只适用于该提交。

- [四包发布流程](https://github.com/keanrain/corilo/actions/runs/48830503853)完成了构建、包测试和上传后的校验。
- [Todos 集成检查](https://github.com/keanrain/corilo/actions/runs/48830503839)中，73 项包测试通过，启动器测试 4 项中有 1 项失败。[新建任务的启动用例](https://github.com/keanrain/corilo/blob/3446129eabb779cf64f0099d7c6e1d64e41bd738/launcher/test/cli.test.mjs#L159)仍发送 `requestId`，[Planner v3 接口](https://github.com/keanrain/corilo/blob/3446129eabb779cf64f0099d7c6e1d64e41bd738/plugins/todos/schedule-api.mjs#L19)只接受 `value`。复查时运行 `npm run test:startup`，并单独检查该次工作流未执行的浏览器用例。

其他提交请查[对应的工作流](https://github.com/keanrain/corilo/actions)。[分发指南](RELEASING.md)列出各包版本和安装条件，[历史索引](history/README.md)保留旧版测试与设计记录。
