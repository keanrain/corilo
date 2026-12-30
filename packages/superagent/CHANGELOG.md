# Changelog

## 0.10.3

- 适配 DSH `0.4.1-alpha.1`。内部 `superagent-worker` 与 `superagent-researcher` 预设改用原生 `availability: hidden` 隐藏出模式选择器。同步升级至 Cordis `4.3.1-alpha.1` 和 Schemastery `3.21.1-alpha.1`。
  Target DSH `0.4.1-alpha.1`. Hide internal `superagent-worker` and `superagent-researcher` presets from the picker using native `availability: hidden`. Update Cordis to `4.3.1-alpha.1` and Schemastery to `3.21.1-alpha.1`.

## 0.10.2

- 适配 DSH `0.4.0-rc.1`。同步升级至 Cordis 4.3.0 和 Schemastery 3.21.0。
  Target DSH `0.4.0-rc.1`. Update Cordis to 4.3.0 and Schemastery to 3.21.0.

## 0.10.1

- 适配 DSH `0.4.0-alpha.2`。永久删除主会话后解除绑定，待发汇报标为未送达，按需复用或创建主会话。删除 Worker 会将运行中或等待决定的任务标为失败，迟到的质检结果不会覆盖重试进度。可从概览直达设置。
  Target DSH `0.4.0-alpha.2`. Deleting Main clears the binding and retires pending reports. Reuse or create a coordinator on demand. Deleting a Worker fails running and blocked tasks. Late audits cannot overwrite retries. Open settings from the overview.

## 0.10.0

- 升级固定宿主至 DSH `0.4.0-alpha.1`；移除已废弃的 `workflowEngine` 隔离与启动测试中的 `workflow-ptc`/`tool-workflow` 覆盖项。
  Upgrade pinned host to DSH `0.4.0-alpha.1`; remove obsolete `workflowEngine` isolation and `workflow-ptc`/`tool-workflow` boot test overrides.
- 接入原生 `@deepseek-ai/dsh-auxiliary-model` 任务槽位 `corilo-superagent-decisions`（由 `plugins.bundle.settings` 自动呈现原生模型设置 UI），在默认关闭的 `useDecisions` 启用且宿主缺少 `geminiDecisions` 时回退至原生辅助模型 + `ctx.llm`。
  Adopt the native `@deepseek-ai/dsh-auxiliary-model` slot `corilo-superagent-decisions` (with native bundle settings UI), falling back to the native auxiliary model + `ctx.llm` when opt-in `useDecisions` is enabled and `geminiDecisions` is absent.
- 为 `coordinator`、`worker` 与 `researcher` 三个预设接入 `@deepseek-ai/dsh-progress-updates`。
  Add `@deepseek-ai/dsh-progress-updates` to the `coordinator`, `worker` and `researcher` presets.
- 适配多目录工作区环境 `workspaceRegistry.environments`（`get`/`mainDirectory`/`unavailable`），并在 `schedule.create` 回退 `new_once` 目标时优先传递互斥的 `workspaceId`。
  Adopt multi-directory `workspaceRegistry.environments` (`get`/`mainDirectory`/`unavailable`) and pass mutually exclusive `workspaceId` when matched in `schedule.create` `new_once` fallback targets.

## 0.9.2

- 新增心跳静音阀（可开关、动态注册 `superagent_heartbeat_check` 工具）与宿主零唤醒巡检（Host Watch，按冷却/收件箱提醒节流并通过 `sessionController.prompt` 队列投递），配套设置/日程面板开关与统计展示，拆分 `heartbeat.js` 并限制 `heartbeat_snapshot:*` 键上限至 64。
  Add a toggleable heartbeat mute valve (dynamically exposing `superagent_heartbeat_check`) and zero-wake Host Watch perception (throttled with cooldowns and delivered via `sessionController.prompt`), with Settings/Schedules UI controls, extracted `heartbeat.js`, and a 64-key cap on `heartbeat_snapshot:*`.
- 增强长期记忆治理：`superagent_memory_update` 新增 `correct` 与 `archive` 模式，支持多行条目整体归档至 `## Archived`（禁止直接纠错写入归档区）并在系统提示摘要中自动折叠归档项。
  Enhance durable memory governance: add `correct` and `archive` modes to `superagent_memory_update` with multi-line bullet archival into `## Archived` (rejecting direct corrections into Archived) and automatic exclusion of archived items from prompt excerpts.
- 强化信任边界与运行可靠性：Worker 汇报内容隔离在 `<worker-report-data>` 数据块且纯汇报回合拦截记忆/日程/重启变更；非绑定协调者会话降级为只读备选模式并在换绑或主对话归档后自动切换；主对话缺失的 `relay_main` 改为标记 `dead` 并暴露 `undeliveredRelays` 计数；`planned_restart` 汇报附带未自检提示；可选 `geminiDecisions` 请求前增加确定性脱敏（`redactForDecisions`）。
  Harden trust boundaries and reliability: wrap worker relays in `<worker-report-data>` with relay-only turn guards against memory/schedule/restart mutations; restrict unbound standby coordinators to read-only tools with live rebind/archive sync; surface missing-master `relay_main` failures as `dead` with `undeliveredRelays`; attach an unverified-restart `qualityNote` on `planned_restart` relays; and redact credentials/PII/home paths (`redactForDecisions`) before opt-in `geminiDecisions` calls.

## 0.9.1

- 新增 `expect_restart`（将计划内重启中断的任务恢复为完成并回传主对话）与 `superagent_dismiss` / `tasks/dismiss`（仅清理已核实的终态失败项）。
  Add `expect_restart` (recover planned-restart interruptions as completed with a Main relay) and `superagent_dismiss` / `tasks/dismiss` (dismiss verified terminal failed items only).
- 接入可选（默认关闭）的宿主 `geminiDecisions`：支持 `/dispatch` 纯只读任务自动路由到 `researcher`、静默收尾分类定制提醒/升级，以及 `ready` 汇报轻量质量提示（写入 `relay_main` 负载，不阻塞完成状态、不改 SQLite 表结构）。
  Add opt-in (disabled by default) host `geminiDecisions` support for read-only `/dispatch` routing to `researcher`, tailored silent turn-end nudges/escalation, and lightweight `ready` report quality notes attached to the `relay_main` payload without blocking completion or altering the SQLite schema.

## 0.9.0

- 新建的可写任务默认使用独立目录。要修改当前项目，请用 `/dispatch --here` 或显式指定项目 `cwd`。定时任务和 Worker 的项目路径不会改变主对话的工作目录。
  New writable tasks use separate directories by default. Use `/dispatch --here` for the current project or specify a project `cwd`. Scheduled projects and Workers leave the Main session directory unchanged.
- 重试沿用原目录，并带上确认未送达的追问。新建执行对话时会附上原任务说明。若发送后无法确认结果，系统会提示检查对话和文件，避免自动重复执行。
  Retries keep the original directory and include follow-ups confirmed undelivered. A replacement Worker receives the original brief. If delivery is uncertain, check the conversation and files before resending.

## 0.8.1

- 修复使用相对目录或读取记忆元数据失败时的路径处理。记忆面板显示文件路径、具体错误和重试按钮，并提示宿主缺少版本信息的情况。
  Fix relative memory paths and error handling when reading file metadata. Show the path, diagnostic details and a retry button, and flag hosts that omit the memory revision.

## 0.8.0

- 仅在当前会话执行任务时显示顶栏旋转动画。简化侧栏跳转，切换会话时取消过期操作，保留未发送的输入。
  Animate the header only for work running in the current chat. Cancel stale sidebar navigation and preserve unsent input.
- 记忆文件按路径保留草稿。写入前须完整读取并提交 `expectedRevision`，首次创建也需要。学习工具要求 Tutor 同时校验会话和当前轮次的授权。
  Keep a draft per memory file. Read the full file and supply `expectedRevision` before writing, including on first creation. Learning tools require Tutor authorization checks for both the session and the current turn.

## 0.7.0

- 引入会话优先概览（Conversation-First Overview）：顶部集成 Quick Ask Bar（通过 `master/prompt` 快速交代并跳转主会话），支持「当前关注目标」（`goals_json` 与 `superagent_goals` 工具）及近期完成任务（上限 5 条安静平铺）；移除旧版手动派发工单弹窗。
  Introduce Conversation-First Overview: top Quick Ask Bar (`master/prompt` for direct assistant instruction and Main Session jump), Ongoing Personal Goals (`goals_json` and `superagent_goals` tool), top-5 capped recent deliverables, and removal of the legacy manual ticket dispatch dialog.
- 聚焦个人知识管理与日程安排，前后端整体瘦身：移除 Git Worktree 隔离、Diff 审阅、Maker-Checker 交叉审查、`depends_on` 依赖图（DAG）、代码仓库巡检剧本、Agent Team/语音探测及重复的面板内「配置」Tab（统一收归 DSH 原生设置，SQLite 表结构保持不变以兼容旧库）。
  Refocus on personal knowledge management and scheduling across host and client: remove Git worktree isolation, diff review, Maker-Checker auto-review, `depends_on`/DAG view, repo-health playbook, Agent Team/voice capability probes, and the duplicate in-panel Settings tab (settings now live solely in native DSH Settings; SQLite schema remains unchanged for backward compatibility).
- 重构 SuperAgent 面板视觉与交互：顶栏/导航/内容统一 840px 对齐轴线，仅保留「概览 / 定时 / 记忆」3 个 Tab，移除 4 列伪仪表盘和常驻「运行中/暂停/刷新」按钮；任务按「需要你处理 → 进行中 → 近期完成」分组并以两行安静卡片呈现，「已取消的记录」默认折叠并支持一键清空，失败项支持在收件箱直接「忽略」；记忆模板切换至知识与日程场景。
  Redesign the SuperAgent panel: align header, tabs and body on a unified 840px rail with 3 tabs (Overview / Schedules / Memory), remove the 4-column telemetry strip and idle header chrome, group tasks by attention priority into calm 2-line layered cards (Needs Your Action / In progress / Recent deliverables) with collapsed cancelled history and one-click cleanup/dismiss, and tailor memory templates to knowledge and scheduling.

## 0.6.8

- 启动前校验 Worker 预设挂载与 `superagent_report` 工具注册，将 DSH 拦截、中断与空轮次明确记为失败而非重复催促；新增主会话归档检测、「切换主 Session」入口与归档父会话安全重试。
  Validate Worker preset composition and `superagent_report` registration before the first step, record DSH-blocked/interrupted/empty turns as failures instead of idle nudges, and add archived Main Session detection, Switch Main Session recovery, and safe retry under a live coordinator.
- 移除聊天输入框下方的「待处理」状态条，将待处理提醒收敛至左侧栏角标与顶栏灵动岛，并补齐失败任务与待合并 worktree 到 `/status`、灵动岛和 `/dispatch` 分组。
  Remove the composer-dock status chip so ordinary chats stay quiet, keeping attention cues in the sidebar badge and topbar session-panel island while extending `/status`, the island, and `/dispatch` grouping to cover failed tasks and unmerged worktrees.
- 改写 Worker 未调用 `superagent_report` 暂停时的提示与选项文案为通俗中文，并补充后续汇报提醒（保留「取消任务」决策行为）。
  Rewrite idle-escalation notices and decision options in plain Chinese with an explicit `superagent_report` follow-up reminder while preserving the `取消任务` cancel choice.
- 优化 SuperAgent 面板：顶栏补充一句话说明，决策收件箱增加分类标签、问题高亮卡片与次要化取消按钮，任务列表中的待处理项提供「去处理」跳转并移除重复的「重试」与裸任务 ID 噪声，同时将行内按钮改为轻量幽灵样式（保留桌面/触屏最小热区）。
  Refine the SuperAgent panel: add a one-line subtitle, upgrade Decision Inbox cards with kind pills, structured question callouts and muted cancel actions, link inbox rows via a "Handle" jump action without duplicate Retry or raw task ID noise, and restyle row actions as quiet ghost buttons while keeping desktop/touch hit targets.

## 0.6.7

- 消除四层客户端轮询风暴（新增轻量 `/status` 接口、单实例自适应状态源、终态卡片停询与面板回灌），修复 `clearFinishedTasks()` 未合并 worktree/分支泄漏（含 SQL 原子护栏与未合并分支强删警示）以及 `getWorktreeDiff()` 的 UTF-8 截断、未跟踪文件与单进程流式 `git cat-file --batch` 边界。
  Eliminate multi-layer polling storms (lightweight `/status` endpoint, shared adaptive client store, terminal-card stop and panel hydration), fix `clearFinishedTasks()` worktree/branch leaks (with atomic SQL guards and explicit unmerged-branch deletion warnings) and harden `getWorktreeDiff()` with UTF-8-safe truncation, untracked files and batched streaming `git cat-file --batch`.
- 全面接入 DSH `0.3.0-rc.1` 原生编排与交互：`/dispatch` 命令、顶栏灵动岛（含排队/运行/待拍板与停止动作）、侧栏角标、`superagent_decision` 聊天内原生决策提案卡（支持自定义提交与上下文入口）、`subagent_fork`（搭配主会话 `tools.guard` 保护托管 Worker 不被越权操控）、右侧栏原生 `DiffBlock` 变更审阅、完整 `ctx.schedule` 定时剧本增改查/历史/多实例去重与双语化，以及按能力探测优雅降级的 `ctx.agentTeams`、实验性工作树、语音输入只读状态与 DSH 原生设置页。
  Integrate DSH `0.3.0-rc.1` native orchestration and UI: `/dispatch` command, topbar session activities (queued/running/attention with stop), sidebar badge, in-chat `superagent_decision` Action Card (with custom form and context links), `subagent_fork` (with Master `tools.guard` isolating managed workers), native right-sidebar `DiffBlock` change review, full `ctx.schedule` playbook CRUD/history/dedupe/localization, and capability-probed `ctx.agentTeams`, experimental worktree, read-only voice-input readiness and native DSH Settings section.

## 0.6.6

- 接入共享 `design/shadcn-dsh.css` 令牌层，统一 52px 顶栏、四列发丝指标条、shadcn 分段筛选器、决策收件箱、任务行与内联对话卡片至 DeepSeek Harness `--dsw-*` 亮/暗双色规范，同时遵守桌面/触屏热区与 `prefers-reduced-motion` 约束。
  Adopt the shared `design/shadcn-dsh.css` token layer mapped 1:1 to DeepSeek Harness `--dsw-*` light/dark tokens across the 52px header, hairline telemetry strip, segmented controls, Decision Inbox, task rows and inline chat cards while preserving desktop/touch hit targets and `prefers-reduced-motion`.

## 0.6.5

- Worker 改为以 DSH 原生可续聊 subagent 启动并挂载到主会话，不再归入左侧「未分组」列表。在主会话或 Superagent 面板打开 Worker 时直接在右侧面板展开，保留旧版顶层 Worker 的回退兼容，不改动数据库表结构。
  Launch new Workers as native DSH continuable subagents parented to the bound Main Session instead of top-level ungrouped sidebar sessions. Opening a Worker displays it in the Main Session right sidebar while keeping fallback compatibility for legacy top-level Workers and leaving the SQLite schema unchanged.
- 创建隔离 worktree 后立即持久化路径与分支以防重试冲突；任务启动时在事务内更新 `worker_parent` 映射并清理旧轮次状态；快速连续打开右侧栏或插件卸载时清理未完成订阅。
  Persist isolated worktree paths immediately after creation to avoid retry conflicts, atomically update `worker_parent` metadata on launch while clearing stale turn flags, and clean up pending right-sidebar open subscriptions on rapid clicks or plugin unload.

## 0.6.4

- 界面以黑白灰为主，淡蓝色强调选中项和进度。减少重复的分隔线与底色，保留清晰的键盘焦点。
  Use monochrome surfaces and actions with light blue highlights for selection and progress. Reduce dividers and keep keyboard focus visible.
- 优先展示等待决定的事项、主会话入口和状态。优化键盘、弹窗、窄屏及空状态，学习进度标明「已证实」。
  Surface pending decisions, Main Session access and status. Refine keyboard navigation, dialogs, compact layouts and empty states. Label verified learning progress explicitly.

## 0.6.3

- 概览区分「创建主 Session」和「打开主 Session」。显示绑定状态、DSH 报告的工作区关联及可用的工作目录，沿用现有绑定规则。
  The overview distinguishes creating and opening a Main Session. It shows the binding, DSH workspace membership and available working directory. Binding rules stay the same.

## 0.6.2

- Corilo 新实例分别保存调度库和 Markdown 记忆。独立安装和显式配置的目录保持原样。打开 SQLite 前校验主文件和附属文件。
  New Corilo instances separate the task database from Markdown memory. Standalone and explicit roots retain their layout. SQLite files and sidecars are checked before opening.

## 0.6.1

- 搭配 Learn Anything `0.4.0-alpha.3` 时，已授权主会话可在每轮首次模型请求中使用学习工具。共享参与者的消息会停用当轮学习工具。执行工具和点击续学卡片时再次检查绑定和授权。
  With Learn Anything `0.4.0-alpha.3`, authorized Main Sessions can use learning tools on the first model request of each turn. A shared participant’s message disables them for that turn. Tool execution and the resume card recheck the binding and permissions.

## 0.6.0

- 启动不再为旧库补列。离线迁移工具可预览记录数并将数据复制到新库。
  Startup rejects outdated schemas. Use the offline command to preview row counts and copy data into a new database.
- 停服、备份后执行 `node src/host/migrate.js SOURCE` 预览，核对后追加 `--apply NEW_FILE`。
  Stop the service and back up first. Preview with `node src/host/migrate.js SOURCE`, then append `--apply NEW_FILE` to write a new copy.

## 0.5.1

- 安装指南现已说明如何在同一个 DSH Web profile 中从主会话继续 Learn Anything `0.4.0-alpha.1` 的学习主题。运行代码和依赖保持不变。
  Updated the bundled installation guide to explain how to resume Learn Anything `0.4.0-alpha.1` topics from the Main Session in the same DSH Web profile. Runtime code and dependencies are unchanged.

## 0.5.0

- 仅支持 DSH `0.3.0-rc.1` 和宿主提供的 React 19。需要 Node.js `^24.22.3 || >=26.13.1`。
  Requires DSH `0.3.0-rc.1`, host-provided React 19 and Node.js `^24.22.3 || >=26.13.1`.

## 0.4.0

- Adds learning-topic tools and an Enter learning card in the bound Main Session when Learn Anything 0.2.0 is installed. Supports resuming or opening a fresh tutor, progress and due counts, and explicit daily-reminder retargeting.

## 0.3.0

- Adds the standalone DSH coordinator plugin, durable task orchestration, role-routed workers, Maker-Checker, playbooks, memory, and the Forest control panel.
- Requires DSH 0.2.2-rc.5. Install separately in an existing DSH profile and follow README.md.
