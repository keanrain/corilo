# @corilo/superagent

面向个人使用的 **DeepSeek Harness (DSH `0.2.2-rc.5`) Superagent 协调插件**，参考 [`deepseek-ai/dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype) 的「主 Session + 独立 Worker Session + 持久化状态队列」架构，裁剪掉了外部 GitHub/飞书事件监听与团队准入审批，聚焦于：

1. **主 Session（总管）**：你在主 Session 直接布置任务，主 Session 拆解并派发到独立的 Worker Session；不阻塞、不轮询，Worker 完成后自动异步回传 `[Superagent Report]`。
2. **独立 Worker Session（执行者）**：每个任务拥有独立的 DSH Session（支持任意本地目录 `cwd` 与可选模型），可使用 DSH 通用能力（文件、Shell、联网、Skills 以及已启用的 Corilo Notes/Todos 工具），并在 DSH Web UI 中随时直接查看或人工接管。
3. **原生定时任务复用**：直接复用 DSH `0.2.2-rc.5` 内置的 `@deepseek-ai/dsh-schedule`，在主 Session 中用自然语言设定每日/每周/Cron 定时提醒唤醒主 Session；Superagent 侧边栏面板会自动展示定时任务列表。
4. **持久化与故障恢复**：使用 Node 内置 `node:sqlite` 保存任务、汇报与待投递队列，支持主机重启后标记中断任务、退避重试、一键暂停/恢复与取消。

## 开发与验证

```bash
npm --prefix packages/superagent install
npm --prefix packages/superagent run build
npm --prefix packages/superagent test
```

## 在 DSH 中启用

在你的 DSH profile 配置中加载 `@corilo/superagent`（及其自带的 `cordis.patch.yml`），或在 `cordis.yml` 中配置：

```yaml
plugins:
  - name: '@corilo/superagent'
    config:
      # 可选：SQLite 数据库目录，默认 ~/.dsh/corilo-superagent
      root: /path/to/superagent-data
      # 可选：默认工作目录
      defaultCwd: /path/to/default-workspace
      # 最大并发 Worker 数量（1-20，默认 3）
      maxConcurrent: 3
```

启用后，左侧边栏会出现 **Superagent** 面板：
- 点击 **打开主 Session** 即可进入专属主 Session 开始布置任务或设定定时任务；
- 也可点击 **派发任务** 直接从面板手动拉起 Worker。

## 主 Session 工具

| 工具 | 说明 |
| --- | --- |
| `superagent_dispatch` | 创建并排队拉起一个独立 Worker Session |
| `superagent_list` | 查看任务状态统计、任务列表与原生定时任务 |
| `superagent_read` | 查看单个任务的完整说明与汇报时间线 |
| `superagent_message` | 向运行中或待确认的 Worker 发送补充指令或你的决定 |
| `superagent_retry` | 在原 Worker Session 中重试失败/待确认/已取消任务 |
| `superagent_cancel` | 取消排队或运行中的任务并中止 Worker 当前轮次 |
| `superagent_pause` | 暂停或恢复自动派发与投递 |

## Worker Session 工具

| 工具 | 说明 |
| --- | --- |
| `superagent_report` | 向主 Session 汇报进度（`progress`）、完成（`ready`）、需要人工决策（`blocked` + `human_action`）或失败（`failed`） |

## v0.3

- Inline live task cards in chat, composer status chip, and a Decision Inbox with one-click choices.
- Roles: `worker`, read-only `researcher`, read-only `reviewer`; optional Maker-Checker auto review.
- Personal Markdown memory (`superagent_memory_read` / `superagent_memory_update`).
- Playbooks (daily briefing, weekly review, repo health check, topic radar) backed by DSH `ctx.schedule`.
- DAG view, per-task and daily token/turn ledger with budget circuit breaker.
- Git worktree closure: inspect diff, merge into main, remove worktree.
- Presets: `superagent-coordinator`, `superagent-worker`, `superagent-researcher`, `superagent-reviewer`.

Verification: `npm run build`, `npm test` (unit/Cordis/git/memory/distribution), and
`SUPERAGENT_DSH=<path to dsh bin.js> npm run test:boot` (headless DSH 0.2.2-rc.5).
A full live-browser visual audit was only partially done (mobile tab fit, dark theme and the chat chip were not re-verified after the last CSS edits).
