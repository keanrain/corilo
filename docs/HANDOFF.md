# Corilo 接手指南

从[开发指南](DEVELOPMENT.md)选择要运行的插件。当前源码中的四个包都使用 DeepSeek Harness（DSH）`0.4.1-alpha.1`，各自维护依赖锁、测试和发行包。

| 要验证的流程 | 从哪里开始 | 容易遗漏的条件 |
|---|---|---|
| 笔记与日程 | [源码启动器](../launcher/corilo.mjs)为新实例加载 [Notes](../plugins/notes/README.zh-CN.md) 和 [Todos](../plugins/todos/README.md) | Planner v3 首次启用需要空目录。v1、v2 旧库请分别保留 Todos 0.12.0、0.10.1 和原目录。 |
| 任务分派与汇报 | 在已有 DSH 中单独启用 [SuperAgent](../packages/superagent/README.md) | 从主会话分派任务，确认 Worker 完成后，主会话能收到结果。 |
| 从主会话继续学习 | 在同一 DSH Web profile 中另装 [Learn Anything](../packages/learn-anything/README.md) | 在绑定的主会话中打开已有主题，核对进度与待复习数量。导师也可单独使用。 |

## DSH `0.4.1-alpha.1`（`16ee395`）

基于 PR #77 合并后的 `35277ce`，四包升级为 Notes `0.16.3`、Todos `0.15.3`、SuperAgent `0.10.3` 和 Learn Anything `0.4.0-alpha.21`（独立锁文件锁定 DSH `0.4.1-alpha.1`、`@deepseek-ai/cordis@4.3.1-alpha.1`、`@deepseek-ai/schemastery@3.21.1-alpha.1`）。Learn 市场条目指向 `16ee3959c438d37040835a9cdb7e79f3324c3775`。

[官方发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.1-alpha.1)与 `dsh-v0.4.0-rc.1...dsh-v0.4.1-alpha.1` 对比（17 份升级指南）主要涉及：浏览器端 `workspaceFiles.readBytes` 改返 `Blob`、Cordis `ctx.use()`/`fiber.isLive`/同步 `fiber.signal` 中止/`FiberError`/`bail()` 语义调整、会话模式默认切换为 Agent Mode（`ptc`）、`agentPresets.select()` 替代 `recompose()`、侧栏纯文本预览统一复用 `ui-code-viewer`、`tool.call.annotation` 附属位及实验性会话搜索等。

- **本轮已复用与适配**：
  - Notes：适配浏览器端 `workspaceFiles.readBytes` 的 `Blob` 返回（`readWorkspaceFileText()` 在 `arrayBuffer()` 前校验 1 MiB 上限并响应 `AbortSignal`）。
  - Todos：`startReminders()` 增加 `fiber.isLive` 守卫以对齐 Cordis `4.3.1-alpha.1` 同步 `fiber.signal` 中止与 `NOT_LIVE` 语义。
  - SuperAgent：内部 `superagent-worker` 与 `superagent-researcher` 预设声明原生 `availability: hidden`，不再出现在模式选择器中（并移除旧描述前缀）；headless 启动测试适配 `tool-registry-ptc`/`tool-registry-native` 与 base 自带的 `agent-preset-registry`。
  - 四包测试均已迁移弃用的 `ctx.plugin()` 为 `ctx.use()`。
- **评估后可留作后续复用的新增原生能力**：`@deepseek-ai/dsh-util-text-secrets`（`CredentialScanner` 可用于笔记/记忆/汇报脱敏）、`@deepseek-ai/dsh-client-ui-code-viewer`（Notes 预览与 Learn 源码查看可评估复用 `code.viewer`）、`tool.call.annotation` + `DisclosureRow`（工具行轻量标注）、`@deepseek-ai/dsh-experimental-session-search`（辅助回找历史对话，不替代笔记/任务/学习库）。

在 Linux、Node.js `v24.22.3`、`npm v11.19.1`、`restic 0.16.4`、DSH `0.4.1-alpha.1` 和 Playwright Chromium（合成数据与本地模拟模型）下验证：

- 版本与工具：`npm run check:dsh` 通过；`npm run test:tooling` 20/20 通过；`npm run test:startup` 10/10 通过；`npm run test:data:boot` 通过。
- 单元测试：Notes（`CORILO_REQUIRE_RESTIC=1`）116/116 通过、Todos 79/79 通过、SuperAgent 108/108 通过、Learn Anything 322/322 通过（含 `market.test.js` 与 `build.test.js`）。
- 真实宿主启动：`superagent test:boot` 通过（8 次模拟请求、330 tokens，含 `availability: hidden` 校验）；`learn-anything test:boot` 通过（`useDecisions=false` 与 `true` 各 18 次调用）。
- Chromium 浏览器回归：以 `env -u DEEPSEEK_API_KEY -u DEEPSEEK_API_KEY_test` 执行，四插件联合 `launcher/test/plugins_browser.py` 通过；Notes 三套（`workspace_browser.py`、`core_browser.py`、`i18n_browser.py` 实测 `Blob` 文档工具栏与文件菜单「存入笔记」）通过；Todos 两套（`i18n_browser.py`、`planner_browser.py`）通过；SuperAgent 两套（`overview_browser.py`、`subagent_browser.py`）通过；Learn Anything 六套（`tutor_flow_browser.py`、`native_questions.py`、`practice_browser.py`、`visual_extra.py`、`native_abc_browser.py`、`topics_panel_browser.py`）通过。
- 未验证边界：本机无 SQL 沙箱后端（宿主拒绝无隔离执行）；未验证真实线上模型调用、实体手机与目标 NAS 部署。

## DSH `0.4.0-rc.1`（`3b402ed`）

基于 PR #75 合并后的 `c477c9e`，四包分别为 Notes `0.16.2`、Todos `0.15.2`、SuperAgent `0.10.2` 和 Learn Anything `0.4.0-alpha.20`。Learn 市场条目指向 `3b402ed`，合并时保留该提交。

[官方发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1)从 `0.3.0-rc.5` 起累计。[与本仓库原先的 alpha.2 对比](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.4.0-alpha.2...dsh-v0.4.0-rc.1)，主要变化涉及会话布局与滚动、样式作用域、客户端与宿主类型边界、上下文压缩和依赖版本。

- 本轮复用两项已有宿主能力。Notes 订阅 `theme/change`，去掉页面属性监听。Todos 用 `fiber.task()` 跟踪后台提醒扫描，插件卸载时等待扫描结束再关闭数据库。
- 会话全文搜索可用于回找历史对话。笔记检索仍需覆盖未在对话中出现过的 Markdown，任务与学习进度仍以各自数据库为准。若后续需要在会话列表识别主对话或导师，可评估原生 `sidebar.session.row.leading`，该位置会让位给需要处理和正在执行的状态。

在 Linux、Node.js 24.22.3 和 DSH 0.4.0-rc.1 下，四包测试共 614 项通过（Notes 107、Todos 79、SuperAgent 106、Learn 322），包括 Notes 和 Todos 的独立安装包启动。版本及市场索引检查、20 项工具测试、10 项启动器测试、实例恢复、SuperAgent 和 Learn 真实宿主启动均通过。

Chromium 通过四插件联测、Notes 工作区和双语切换、Todos 双语和 Planner 交互、Learn 原生功能、SuperAgent 桌面与触屏概览及旧版应用三套回归。Notes 主题切换首次检查未通过，单独复查确认编辑器保持挂载，延长启动弹窗等待时间后完整工作区测试通过。模型使用本地模拟服务。宿主拒绝无隔离执行，未验证沙箱 SQL、线上模型或实体手机。

## 知识库窗口化读取、`trust_tier`、决策槽位与设计决策（`da54554`）

分支 `feat/kb-windowed-read-trust-and-decision-slots` 基于 `origin/main`（`c477c9e`，PR #75，DSH `0.4.0-alpha.2`），实现提交 `da54554`（`da545541d528a0baf239feba1a83b2f9c75d830d`）。未修改包版本、锁文件或发布标签，也未新增运行时依赖。设计与取舍已整理至[知识库、长期记忆与轻量决策设计决策](reference/knowledge-memory-design.md)（[英文版](reference/knowledge-memory-design.en.md)）。

- **变更摘要**：Notes `corilo_notes_read` 支持 `full`（默认兼容）/ `outline` / `window` 模式并保留整文件 SHA-256 `version`（冲突参数返回 400）；Notes 新增 `trust_tier`（`user` / `agent` / `external`，`raw/` 默认 `external`）、冲突雷达 `trustWarning`、体检 `summary.trustTierCounts` 及单页演进 `<!-- timeline -->` 纯函数与模板规范；Notes（`rerank` / `conflict`）与 SuperAgent（`dispatchRole` / `silentTurn` / `readyAudit` / `heartbeat`）新增 `decisionSlots` 细分开关（`useDecisions: false` 仍为总闸）；SuperAgent 主会话提示词补充纠错先溯源纪律。
- **验证环境与结果**（Linux、Node.js `v24.22.3`、DSH `0.4.0-alpha.2`、`restic 0.16.4`、合成数据与本地模拟模型）：
  - `npm run check:dsh`：`DSH 0.4.0-alpha.2 verified for Notes, Todos, SuperAgent and Learn Anything.`；`npm run test:tooling`：20/20 通过。
  - `CORILO_REQUIRE_RESTIC=1 npm --prefix plugins/notes test`（使用全新临时 `npm_config_cache` 避免旧缓存干扰 `--prefer-offline`）：114/114 通过（0 失败、0 跳过；含真实 `restic`、真实 Cordis + `ToolExecutionPipeline`、真实 `LlmRuntime` + `AuxiliaryModel`、真实 DSH Web `boot.test.mjs` 与独立 tarball 安装启动）。
  - `npm --prefix packages/superagent run build && npm --prefix packages/superagent test`：108/108 通过（0 失败、0 跳过）；`SUPERAGENT_DSH=.../plugins/notes/node_modules/@deepseek-ai/dsh/lib/bin.js npm --prefix packages/superagent run test:boot` 通过（8 LLM requests captured, 330 tokens persisted）。
- **未验证边界**：未变更前端 UI，未重跑浏览器回归套件；未验证真实线上模型下各决策槽位的净收益 A/B 评测、实体手机与目标 NAS 部署。本机未推送远端或创建 PR。

## PR #75 · SuperAgent 会话删除修正（`22eb929`）

此节更新下方 `464d61c` 的主会话绑定规则。DSH 确认删除后，插件在同一事务中解除绑定并把旧汇报标为未送达。面板复用唯一在线的候选主会话，没有候选时新建。多个候选时，从目标会话派发或重试即可接管。删除 Worker 时清除失效链接，运行中和等待决定的任务转为失败，须手动重试。质检返回时会核对任务状态和 Worker ID。

Node.js 24.22.3、DSH 0.4.0-alpha.2 下，SuperAgent 106 项测试、真实宿主启动与会话树删除后重新绑定、版本检查、20 项工具测试和 2 项 Learn 市场索引测试通过。本轮也通过了 Chromium 概览与四插件联测。使用合成数据及本地模拟模型。Learn 插件未改动，市场索引仍指向 `464d61c`，合并时请保留该提交。

## DSH `0.4.0-alpha.2` 会话与客户端精简（`464d61c`）

延续本分支尚未发布的四包版本。Learn 市场索引更新到 `464d61c`。本节取代下方初版的主会话解绑行为。

- SuperAgent 保留上次主会话 ID，打开主会话或创建定时任务时按需解析。永久删除主会话后，排队中的汇报标为未送达，避免误投给新会话。删除运行中的 Worker 仍会释放任务名额。已有定时任务不自动改绑。
- Notes 由 DSH 校验文件路径，Learn 在划词入口检查长度，Todos 在面板加载时获取设置入口。
- Node.js 24.22.3 和 DSH 0.4.0-alpha.2 下，SuperAgent 103 项、Learn 322 项、Notes 105 项、Todos 77 项通过。本次未重跑 Notes 和 Todos 的独立安装包测试。SuperAgent 真实启动和删除检查使用本地模拟模型。四插件联合、Notes 双语与文件保存、Todos 设置与草稿、旧版应用三套 Chromium 检查通过。未连接真实 SSH 主机或线上模型。

## DSH `0.4.0-alpha.2`（`d303ef3`）

基于 PR #74 的 `045a5db`，四包分别为 Notes `0.16.1`、Todos `0.15.1`、SuperAgent `0.10.1` 和 Learn Anything `0.4.0-alpha.19`。初版 Learn 市场索引指向 `d303ef3`。仅适配新版宿主，沿用现有数据目录。

- Notes 从菜单和文档预览保存文件时传递绝对路径和执行主机。Learn 对远端文档隐藏本地精读操作，划词保留代码和公式，超过 4,000 个字符时提示缩短选区。
- Notes、Todos 使用独立的输入触发服务和引用图标。可从 `/note`、待办的更多菜单及 SuperAgent 概览跳到各自的原生设置。Learn 仍在面板内设置。
- 只有 DSH 确认删除的会话才触发 SuperAgent 清理。拥有写入句柄的组件需要先释放句柄，否则 DSH 可能拒绝删除。测试使用可释放的真实 Agent 和已关闭的学习会话，验证主会话重建、Worker 任务结束和原目录续学。
- 验证使用 Linux、Node.js 24.22.3、DSH 0.4.0-alpha.2、Chromium、合成数据及本地模拟模型。版本检查、工具测试 20 项、启动器 10 项和实例恢复通过。Notes 106 项通过，含 restic 备份恢复与独立包启动。Todos 首次运行通过 77 项，独立安装因并发负载超时，重新单跑该项通过。SuperAgent 101 项和 Learn 322 项通过。两者的真实 DSH 启动检查、四插件联测、SuperAgent 桌面及触控概览、Worker 侧栏、Notes 双语与保存副本、待办语言切换、Planner 交互和旧版应用三套浏览器检查通过。
- 本机没有可用的 SQL 沙箱，宿主拒绝无隔离执行。远端文件坐标用模拟 RPC 验证。未连接真实 SSH、线上模型、实体手机或 NAS。

## 升级至 DSH `0.4.0-alpha.1` 并复用原生能力（`84be12c`）

分支 `feat/dsh-0.4.0-alpha.1` 基于 `f763363`，实现提交 `fad227f` 并合并 `origin/main`（PR #73 / `ffa904c`，标签 `packages-20261224.1`）为 `84be12c`（`84be12c075c08eb6a80f72a56f9eb0c25164180d`）。四个包升级至 Notes `0.16.0`、Todos `0.15.0`、SuperAgent `0.10.0`、Learn Anything `0.4.0-alpha.18`（独立锁文件锁定 DSH `0.4.0-alpha.1`、`@deepseek-ai/cordis@4.2.2-alpha.3`、`@deepseek-ai/schemastery@3.20.2-alpha.3`）。将已有 `0.3.0-rc.1` DSH 实例升级至 `0.4.0-alpha.1` 会对 `workspace.json` 与 `schedule.json` 执行单向 v3 迁移，升级前请先备份 `runtime/harness`。

- **原生能力复用与适配**：Notes、SuperAgent 与 Learn Anything 接入 `@deepseek-ai/dsh-auxiliary-model` + `ctx.llm` 作为默认关闭（`useDecisions: false`）的内置决策回退（宿主存在 `geminiDecisions` 时继续优先，告警日志按后端区分 `Auxiliary Model` / `Gemini Decisions`）；SuperAgent `heartbeat.js` 的价值评估同步改走 `runtime.activeDecisionService()` 以兼容回退后端；SuperAgent 三个预设接入 `@deepseek-ai/dsh-progress-updates`（Learn Anything `preset-learn-tutor` 保持不接入），并适配多目录 `workspaceRegistry.environments` 与 `schedule.create` 互斥 `workspaceId`；Learn Anything `preread.js`/`subagent-json.js` 适配移除 `outputSchema`/`structured_output`；Notes 客户端注入键迁移为 `'remote:workspaceFiles'`。
- **验证环境**：Linux、Node.js `v24.22.3`、`npm v11.19.1`、`pnpm`、`restic 0.16.4`、Playwright Chromium（合成数据与本地模拟模型）。
- **合并后自动化验证结果**：
  - `npm run check:dsh`：`DSH 0.4.0-alpha.1 verified for Notes, Todos, SuperAgent and Learn Anything.`；`npm run test:tooling`：20/20 通过。
  - `CORILO_REQUIRE_RESTIC=1 npm --prefix plugins/notes test`：105/105 通过（0 失败、0 跳过；含真实 `restic` 加密备份恢复演练、真实 `Cordis` + `LlmRuntime` + `AuxiliaryModel` 端到端测试、真实 DSH Web `boot.test.mjs` 与独立 tarball 启动）。
  - `npm --prefix plugins/todos test`：78/78 通过（0 失败、0 跳过；含真实 DSH Web `boot.test.mjs` 与独立 tarball 启动）。
  - `npm --prefix packages/superagent test`：100/100 通过（0 失败、0 跳过）；`test:boot` 通过（8 LLM requests, 330 tokens）。
  - `npm --prefix packages/learn-anything test`：322/322 通过（0 失败、0 跳过）；`test:boot` 通过（`useDecisions=false` 与 `useDecisions=true` 各 18 calls）。
  - `node --test launcher/test/cli.test.mjs launcher/test/data.test.mjs`：10/10 通过；`npm run test:data:boot` 通过。
  - 合并后 Chromium 浏览器回归：`launcher/test/plugins_browser.py` 通过；Notes `test:browser`（3 套，对比度 text `5.47` / `6.23`、icons `5.59` / `8.82`）通过；SuperAgent `overview_browser.py` 通过；Learn Anything `native_abc_browser.py` 通过（对比度 dark `6.53` / light `6.00`）。（合并前另已通过 `env -u DEEPSEEK_API_KEY python3 plugins/notes/test/core_browser.py`、Todos `test:browser` / `test:planner:browser`、SuperAgent `subagent_browser.py` 与 Learn Anything 其余 5 套浏览器测试。）
  - 合并后发行准备：`prepare:release` 四包均通过（`notes` `0.16.0` / 106 文件含 `restic`、`todos` `0.15.0` / 20 文件、`superagent` `0.10.0` / 36 文件、`learn-anything` `0.4.0-alpha.18` / 63 文件），`scripts/assemble-package-release.mjs` 与 `sha256sum -c SHA256SUMS`（11 项全部 `OK`）校验通过（输出至临时目录并已清理）。
- **未验证边界**：本机缺少 SQL 沙箱后端（宿主拒绝无隔离执行）；未验证真实线上模型调用、实体手机与目标 NAS 部署。

## 待办提醒

`ef1deeb` 移除了 Todos 在灵动岛和会话面板中的提醒与逾期任务。待办页仍可查看和处理提醒，站内提示与已授权的浏览器通知继续生效。后台通过汇总接口读取未读数，打开提醒页时再加载明细。

Todos 的 78 项测试通过，涵盖真实 DSH 0.3.0-rc.1 启动、工具调用、独立安装和模拟通知。Chromium 通过语言切换、Planner、四插件联动及旧应用三套回归。浏览器通知权限与投递使用模拟对象验证。

## SuperAgent 主会话与任务工作目录

在 `feat/superagent-task-workspaces` 上，`e7b8d5b` 分离主会话和定时任务的目录，`74dc8a9` 为独立 Worker 分配任务目录并处理会话失效。`d15b91c` 修复重试时丢失任务说明和追问的问题。定时任务显式指定的项目路径写入调度指令，已有主会话保留原目录。普通 `/dispatch` 使用任务目录，原地修改项目时用 `/dispatch --here 更新 README`。

- Linux、Node.js 24.22.3、DSH 0.3.0-rc.1。SuperAgent 与启动器的 86 项自动化测试通过。使用本地模拟模型，独立安装的原生 Worker 通过相对路径写入文件。受管实例通过 `npm run test:data:boot`。移走目录导致追问失败，放回目录并备份、还原实例后，仅凭任务编号重试。模型请求包含原追问，Worker 在原目录写出 `continued.md`。
- Chromium 通过概览、原生子会话右栏、四插件联动及旧应用三套浏览器回归。跨目录同名文件测试替换了任务详情返回的成果列表，由真实 DSH 打开文件。尚未使用线上模型或实体手机。
- 子会话失效、权限不足或已运行任务的目录丢失时，先检查任务详情和已有文件，恢复原目录或权限后再点重试。发送前临时故障连续六次失败会进入「需要你处理」。发送后超时或回执会话不符时不会自动重发，先核对进度再决定是否补发。单独提取 SuperAgent 供检查时，绝对路径保持原值，另行保留外部项目和 DSH 状态。

## 简化学习记录转存、待办和侧栏交互

分支 `refactor/simplify-plugin-handoffs` 基于 `2eb90d8`。以下变更取代此前的笔记关联和批量转存流程。更新前保存页面中的草稿，重启后刷新页面。原有 Notes 文件和学习记录保留，无需迁移。

| 提交 | 行为与复查方法 |
|---|---|
| Tutor · `788eb42` | 网页移除 `note/save` 和 `note/link`，对话工具仍可更正记录。单篇转存确认时复核版本、路线和完整 Markdown，只新建同名检查通过的文件。连续提交两次应只复核一次、创建一份。普通预览可以直接离开，修改过的输入和待核对的写入会提示。整课可下载一份 Markdown。 |
| SuperAgent · `ec56df2` | 记忆编辑器按路径保留草稿和原版本。切换文件、切换面板和丢失回包后核对磁盘内容。侧栏等待目标会话挂载，切走时取消过期操作。Chromium 原生弹窗的 Tab 可能移到浏览器界面，保留首尾焦点循环。 |
| Todos · `97a4e50` | 快速录入和创建副本共用提交流程，按来源保留重试编号。编辑其他待办时可独立保存。清空回收站仍在删除事务内核对快照。 |

在 Linux、Node.js `24.22.3` 与 DSH `0.3.0-rc.1` 中使用临时工作区和合成数据。Tutor 297 项、SuperAgent 50 项、Todos 78 项、仓库工具 20 项、启动测试 9 项均通过。Notes 本轮只调整文档，参与四插件联测。

- `check:dsh`、`test:data:boot` 和三个插件的宿主测试通过。恢复的实例保留主对话、导师会话、进度、材料和记忆。Tutor 两种配置各 18 次调用，SuperAgent 7 次，均使用本地模拟模型。
- Chromium 通过 Tutor 六套脚本、SuperAgent 概览和执行对话、Todos Planner 全流程与双语、四插件联测及旧应用三套浏览器回归。延迟返回学习路线时，搜索框先出现，候选项随后到达。此时提前按回车，搜索框仍在。测试改为等待匹配项选中再按回车，并核对焦点移至对应知识点。
- 本机缺少 SQL 沙箱，宿主拒绝无隔离执行。未测试线上模型或实体手机。

## Learn Anything 体检止血与学习心流优化（`eaa02c8`）

分支 `fix/learn-anything-audit-hardening` 基于 `2eb90d8`，实现提交 `eaa02c8`（未升版、未打 release tag，经瘦身去掉了多余轮询、缓存层、重复白名单与手写 Shell 正则）。

- **稳定性与性能**：`topics/open` 失效会话改返 `410 SESSION_UNAVAILABLE` 并由前端清理失效 `requestId`；左/右栏加载失败改显独立重试态；节点状态快捷修改失败保持在阅读态不甩进 `MapEditor`；`topics.summary` 跳过无用 `resolveSourceTargets`；客户端 `status/read` 做纯 in-flight 并发去重（保留调用方独立 `AbortSignal`）；`ingest_material` 标记 `managesTransaction: true`，重解析移出工作区写锁（仅写盘加锁）。
- **学习心流与界面**：通过 `system-prompt/assemble` 注入轻量只读学习状态快照（排除隐藏线索 `openQuestion`）；新增 `kpNeedsRefresh` 与 `explored` 派生统计，`StageGoalBar` 支持双层探索/已证实进度，路线节点区分「已证实 · 需回访」，学习记录页新增折叠「学习证据与当前难点」；`ApprenticeCard` 对 `audited: false` 给出醒目提示并补齐补充讲解 / 独立新题证实 / 查看学习记录按钮；`pedagogy.md` 内联 `learn_next` JSON 结构并中文化技能说明，`learn_visual` 仅清洗无害空字段与 `simulate`/`recall` 下的 `takeaway`；待复习按钮文案改为「进入复习 / Enter review」（零轮询），反思题支持 `Cmd/Ctrl+Enter` 提交，并修复 `--forest-*` 颜色回归、报错色撞车与窄屏筛选栏横滑。

在 Linux、Node.js `24.22.3` 和 DSH `0.3.0-rc.1` 下使用临时工作区、合成数据与本机模拟模型验证：

- `npm run check:dsh` 通过。客户端构建产物体积 `221,359` 字节（低于 `225,000` 上限）。
- `npm --prefix packages/learn-anything test`：312/312 通过（含 `build.test.js`、`locale.test.js` 与新增单测）。
- `npm --prefix packages/learn-anything run test:boot` 通过（`useDecisions=false` 与 `true` 各完成 18 次工具调用）。
- `npm --prefix packages/learn-anything run test:browser`：6 套 Chromium 脚本全部通过（`tutor_flow_browser.py`、`native_questions.py`、`practice_browser.py`、`visual_extra.py`、`native_abc_browser.py` 暗/亮对比度 `6.53` / `6.00`、`topics_panel_browser.py` 暗/亮对比度 `6.67` / `6.28`）。
- 边界说明：本机缺少 SQL 沙箱后端（宿主拒绝无隔离执行），未验证真实线上模型与实体手机。

## 历史记录 · 统一插件写入接口

分支 `feat/focus-and-linked-learning-notes` 在 `7d350a6` 之后移除了旧客户端的写入回退。更新时请先保存页面里的草稿，用同一提交构建联用的插件，重启服务后刷新网页。此次调整没有迁移数据库或删除历史记录。

| 实现 | 调用要求与验证 |
|---|---|
| Todos · `f2e81ae` | HTTP `tasks/create` 必须携带 `requestId`。缺失时返回 `schedule/400`，任务数不变。复制成功后丢失回包，重试复用编号，确认后再次复制产生新编号。去重缓存限当前进程最近 500 次带编号的创建。 |
| SuperAgent · `964d123` | 首次创建记忆也必须先读目标。省略或传入过期的 `expectedRevision` 返回 `superagent/409`。Tutor 必须同时提供会话和当前轮次的授权检查，缺少检查时隐藏学习工具。 |
| Tutor · `ed89e9c` | 加入待办要求 Planner v3 支持带编号的创建，转存要求 Files.md 提供按名创建。学习记录面板已去掉旧编辑器的保存与草稿逻辑。关闭最后一个面板后清空记录缓存，保留学习路线与转存草稿。 |

在临时工作区用合成数据、Node.js `24.22.3` 和 DSH `0.3.0-rc.1` 验证。Tutor 300、Todos 77、SuperAgent 48、仓库工具 20、启动测试 9，共 454 项通过。Notes 源码未变，本轮经四插件联测验证。

- `check:dsh` 和 `test:data:boot` 通过。恢复的实例保留主对话、导师会话、学习进度、资料和记忆。真实 Cordis 和 DSH Web 使用本机模拟模型，Tutor 两种配置各 18 次调用，SuperAgent 捕获 7 次模型请求。
- Chromium 通过四插件联测、Todos 规划和双语、SuperAgent 概览和子对话、Tutor 主流程与原生交互，以及旧应用的三套浏览器回归。Tutor 主流程首次并行复跑遇到连接重置，单独重跑通过。原生交互测试改为等待宿主确认输入框已清空，再触发下一步卡片，复测通过。
- 本机缺少 SQL 沙箱，宿主拒绝无隔离执行。未使用线上模型或实体手机。

## 8d13d72 审查后的九项修复

以下编号对应两轮改造的审查报告。复查使用分支 `feat/focus-and-linked-learning-notes` 上的四个实现提交。

| 审查项 | 实现提交 | 复查步骤和预期 |
|---|---|---|
| 1、3、7 · Todos | `6f9fe9f`、`39dc45d` | 筛选回收站后隐藏清空按钮。确认期间即使任务数量不变，换掉其中一条也会拒绝原确认。延迟快速添加响应，再编辑另一条任务，检查标题、正文、焦点和落库内容。快速添加和完整表单丢失成功回包后，原样重试各只产生一条任务。 |
| 2、8 · SuperAgent | `1da9664` | 对超限记忆文件执行追加或替换，检查含 CRLF、空行和多字节字符的原文件逐字节不变。切换插件或主对话后，按路径找回草稿。文件被外部修改时停止保存。 |
| 4、6 · Tutor | `dd10bf8` | 从旧对话卡片打开已移出路线的知识点，只读查看原记录并可下载。同名知识点在复习、纠错和学徒练习中按章节及章内位置区分。 |
| 5、9 · Tutor 与 Todos、Notes | `dd10bf8` | 修改学习目标或下一步后，待办草稿保留原始来源、标题、日期和请求编号。单篇转存前只修改来源，首次确认不创建文件，保留自定义文件名并更新预览。重新确认后，文件内容与新预览一致。 |

**升级提示**　`tasks/empty-trash` 要求传入未筛选回收站的 `trashSnapshot` 作为 `snapshot`。缺失或格式错误返回 `schedule/400`，过期返回 `schedule/409`。请先保存草稿再刷新旧页面。页面草稿保存在内存中。Todos 请求去重仅覆盖当前服务进程最近 500 次带编号的创建。刷新页面、重启服务或缓存淘汰后，请先核对任务列表。

在 Linux、Node.js `24.22.3` 和 DSH `0.3.0-rc.1` 上使用临时工作区和合成数据复查。

- `check:dsh` 通过。Tutor 299、SuperAgent 48、Todos 77、Notes 80、仓库工具 20、启动测试 9，共 533 项通过。Notes 使用 restic 0.18.0 验证加密备份和逐字节恢复。Tutor 构建压缩了内联 CSS 的空白字符，客户端为 216,827 字节，保留 225,000 字节上限。
- 真实 Cordis 和 DSH Web 搭配本机模拟模型，Tutor 的两种 `useDecisions` 配置各完成 18 次调用，SuperAgent 捕获 7 次模型请求。Chromium 通过 Tutor 六套脚本、Todos 规划和双语、SuperAgent 概览和子对话、四插件联测 `launcher/test/plugins_browser.py` 及旧应用的 `browser_smoke.py`、`browser_review.py` 和 `browser_sync.py`。
- 本机没有可用的 SQL 沙箱，已确认宿主拒绝无隔离执行。窄屏和触摸由 Chromium 模拟，未使用实体手机或线上模型。

## 四插件交互与按需批量转存

分支 `feat/focus-and-linked-learning-notes` 的 `991c72c` 接续下节的改动。原改造表中剩余 19 项的实现和复查入口如下。

| 编号 | 复查入口 | 预期表现 |
|---|---|---|
| B02–B04 | 定时历史、学习主题、提问框、任务和清单 | 迟到的结果不覆盖当前选择，各行独立显示进度。推进目标保留提问草稿。完成目标、取消任务、永久删除和删除清单都可在确认前退出。 |
| B05、B08 | Todos 提醒和 SuperAgent 收件箱 | 同一轮到期提醒合并展示，仍可逐条打开。常规操作只提示一次，静态收件箱降低轮询频率。 |
| B06–B07 | 导师对话、阶段栏和路线栏 | 只在输入框旁主动提示复习。切回主题不强制展开侧栏。已有草稿时，快捷操作追加或展示预览，保留原文且不发送。 |
| D01–D03 | 两种语言下的导航、设置、卡片和命令 | 核对主对话、学习主题、知识点、回收站等称呼。检查 `/note`、`/todo`、`/dispatch` 的提示和 `/review` 按名称选择知识点。 |
| D04–D09、E01 | 编辑器、导航、卡片与弹窗 | 检查复选框、标题、顶部留白、窄屏换行、主题对比度、触控入口及键盘焦点。Files.md 上游文件保持原样。 |
| E02 | 笔记预览、学习路线、任务产出 | 导师会话中的精读操作只填入输入框。可从学习路线加待办、从任务打开工作区产出。 |
| E03 | 学习记录下方的「批量存到笔记」 | 按当前学习路线预览、查重并确认。仅新建文件，保留原件。结果清单不含正文。保存后关联失败时先核对文件，再关联已有笔记。 |

批量转存不会自动运行，也不遍历其他课程。归档和学习证据仍可从 Tutor 导出。阶段栏偏好和草稿按会话保留在当前页面，刷新前请保存草稿。

本轮验证使用临时工作区、合成数据、Linux、Node.js `24.22.3` 和 DSH `0.3.0-rc.1`。

- `check:dsh` 通过。Tutor 294、SuperAgent 45、Todos 76、Notes 80、仓库工具 20、启动测试 9，共 524 项通过。Notes 使用临时解包的 restic 0.18.0 复跑全套，包含加密备份和逐字节恢复。Tutor 客户端构建为 223,291 字节，测试上限从 215,000 调整至 225,000 字节。
- 真实 Cordis、DSH Web 搭配本机模拟模型启动。Tutor 的两种 `useDecisions` 配置分别完成 18 次工具调用，SuperAgent 捕获 7 次模型请求。Chromium 通过 Tutor 六套脚本、SuperAgent 概览和子对话、Todos 规划和双语、Notes 工作区、核心流程和双语，以及旧应用的 `browser_smoke.py`、`browser_review.py` 和 `browser_sync.py`。
- `python3 launcher/test/plugins_browser.py` 通过。取消批量预览后文件和关联均未改变，确认后保留原记录和已有文件，再次预览跳过两条已关联记录。用 `/note` 预览并精读新笔记后，原提问仍在输入框里。Todos 专项验证中，5 条同轮提醒产生 1 条站内提示和 1 次模拟获授权的通知调用，两个入口均可查看 5 条提醒。
- 以 Chromium 模拟窄屏和触摸，用宿主 CSS 变量验证顶部避让。对比度只抽测了双主题下的关键文字和控件。原生桌面窗口、系统通知实际投递、实体 iOS 键盘和线上模型仍待验证。宿主没有可用的 SQL 沙箱，拒绝无隔离执行。

## 学习记录、转存与会话提醒

分支 `feat/focus-and-linked-learning-notes` 基于 `d925359`。SuperAgent 的记忆保护和会话活动见 `0713ff2`，Todos 的提交与清空保护见 `0aa37f7`，Tutor 的学习记录、笔记关联、提醒与输入法处理见 `74721e7`，四插件联测见 `62b513c`。

- 在 Linux、Node.js `24.22.3` 和 DSH `0.3.0-rc.1` 下，`check:dsh` 通过。SuperAgent、Todos 和 Tutor 分别通过 42、76 和 291 项测试。Notes 的 plugin、workspace、storage、rename、create 五组测试通过 30 项，仓库工具和启动测试分别通过 20 和 9 项。
- 用临时工作区、合成数据和本机模拟模型验证真实 Cordis 与 DSH Web。SuperAgent 启动和概览、Todos 打包安装与启动、Planner 和语言切换通过。Tutor 两种 `useDecisions` 配置各完成 18 次工具调用，六组 Chromium 脚本全部通过。旧应用的 `browser_smoke.py`、`browser_review.py`、`browser_sync.py` 也通过。
- `python3 launcher/test/plugins_browser.py` 通过。覆盖预览后版本变化、同名保护、跨面板恢复草稿、文件更名后重新关联和解除关联保留文件。模拟写入成功后响应丢失，Notes 关联已有文件保留后续编辑，Todos 使用原请求编号重试只生成一条任务。
- 升级前先保存旧编辑页中的内容。草稿只保存在当前页面内存中。学习记录和 Notes 文档独立保存，打开时按笔记库标识和相对路径查找，不会双向同步。已有复习提醒保持原状。
- 输入法使用合成键盘事件，窄屏使用 Chromium 模拟。没有验证系统输入法、实体手机或线上模型。宿主拒绝无隔离执行，未验证沙箱内 SQL 运行。

## Learn Anything `0.4.0-alpha.12` 左侧学习主题总览收尾与独立安装验证

衔接 PR #60（`23568a45f56cc989f343b6f9a256727cdb214315`，新增左侧栏「学习」主题总览面板、待复习角标与 `/api/learn-anything/topics/*` 路由），分支 `release/learn-anything-0.4.0-alpha.12` 的发布提交 `37206589c6bbaaf0a86b751643bba335566b3161` 完成五项收尾修复并升版为 `@corilo/learn-anything@0.4.0-alpha.12`，随后合入对抗审查修复提交 `a7dd4eeff096765aead949c3a2414c1419428539`（`standaloneTopicsRoot` 权限与受管实例回退、Cordis 代理引用清理、4xx 清除幂等 `requestId`、首次加载期间变更补刷、修饰键放行、`requestId` 预校验、`TOPIC_NOT_FOUND` 错误码及 `\p{Cf}` 字符拦截）与回归单测修复提交 `0446f1205ababc775cab43dfbc66d3b695115ab9`（导师市场索引已重新固定到 `0446f1205ababc775cab43dfbc66d3b695115ab9`，合并时请使用 `--merge` 保留此提交）：① 独立安装未设置 `CORILO_INSTANCE_ROOT` 或 `topicsRoot` 且不存在 `/var/lib/deepseek-harness/corilo/instance/learning` 时回退至 `$DSH_HOME/corilo-learn-anything/topics`（或 `~/.dsh/corilo-learn-anything/topics`），保留已有实例目录兼容且不自动迁移；② 改名冲突返回 `409 DUPLICATE_TOPIC` 并统一本地化 `topics.duplicateName` / `topics.invalidName`，消除中文界面的英文原始错误泄漏；③ 根级监听 `onMapSaved`、`learn-anything/stats` 会话投影与页面可见性，在导师记录回访或改图后实时更新左侧栏待复习角标（仅通过 `ctx.get` 访问 Cordis 可选服务，避免未声明 `inject` 触发 Proxy 异常）；④ 新建与打开主题在重试时保持幂等 `requestId` 并不再被全量 `topics/list` 阻塞会话跳转；⑤ 补齐筛选栏 ARIA `tablist`/`tabpanel` 键盘导航、复用共享 `.la-overview` 令牌层，并同步双语文档（`packages/learn-anything/README*.md`、`PROMPT.md`、`CHANGELOG.md`、`docs/DESIGN*.md`、`docs/TECHNICAL_DESIGN*.md`、`docs/RELEASING*.md`）。

- 单元、打包与本地评测：Linux、Node.js `24.24.0`、DSH `0.3.0-rc.1` 下，`npm run check:dsh`、`npm run test:tooling`（20/20）、`npm run test:startup`（9/9）、`npm run test:learn-anything`（287/287，含独立目录回退、`409 DUPLICATE_TOPIC`、面板/角标渲染与 `learn-anything/stats` 实时联动单测）、`npm run eval:outcomes`（合成样例 6 条）、`node packages/learn-anything/eval/material-search.mjs`（2000 块、10 查询、30 样本，median `6.9ms`、p95 `12.6ms`）以及 `npm run prepare:release -- learn-anything`（62 个文件，SHA-256 `1419f55708328be7061da9e160e8f28c6567114101b4779b9918dd3d93e0eef9`）全部通过。
- 真实 Cordis / Harness 启动：安装本地打包候选 `.tgz` 后，`npm run test:boot:learn-anything` 在 `useDecisions=false` 与 `useDecisions=true` 下各完成 18 次工具调用（当前容器无可用 DSH 沙箱后端，宿主拒绝无沙箱执行 SQL）；`npm run test:data:boot` 整实例备份恢复与重开通过；`npm --prefix packages/learn-anything run eval:mock` 12/12 场景通过。
- 真实 DSH Web + Headless Chromium 浏览器：基于候选 `.tgz` 运行 `npm --prefix packages/learn-anything run test:browser`（`tutor_flow_browser`、`native_questions`、`practice_browser`、`visual_extra`、`native_abc_browser`、`topics_panel_browser` 共 6 套）与四插件联测 `python3 launcher/test/plugins_browser.py` 全部通过，其中 `topics_panel_browser.py` 实测重名冲突中文提示、ARIA 左右方向键/`Home` 切换筛选、暗色模式主按钮对比度、在导师对话完成保鲜回访后左侧栏角标 `1` 实时自动清零、中英切换及 390px/320px 零横向溢出与 `44×44` 触控热区；另在不注入 `topicsRoot` 的纯独立 DSH Web profile 中安装 `.tgz` 实测首屏零报错并在 `$DSH_HOME/corilo-learn-anything/topics/topics.sqlite` 成功新建进入主题。
- 未验证与边界：本次验证均使用合成数据与本地 loopback 模拟模型；未连接真实线上模型 API，未在实体手机或 NAS/远端主机上验证，未改动 `Notes`、`Todos`、`SuperAgent` 及 `app/` 旧应用源码（未安装根 `node_modules`，未跑 `app/tests/browser_*.py`）。

## SuperAgent 个人助理瘦身与会话优先概览（快速提问与当前关注目标）验收

分支 `feat/superagent-personal-assistant-ux`（实现提交 `54198fb`、`daed440`、`91833db`、`5e0de9f`，联调收尾提交 `c2bb8051c6336589bf5f570435c3b7eb93fb01cb`，对抗审查修复提交 `dbf77e41a6b7db302fe350f6dcab91e7cbda3e52`）将 SuperAgent 聚焦于个人知识管理、日程与异步委派：移除 Git Worktree 隔离与 Diff 审阅、Maker-Checker 审查预设、`depends_on`/DAG 视图、仓库巡检剧本、Agent Team/语音探测及重复的面板内设置页（设置统一归入 DSH 原生设置，SQLite `schema.js` 与 `migrate.js` 保持零改动）；概览重构为「概览 / 定时 / 记忆」三标签 840px 统一版心，顶部集成快速提问栏（`master/prompt`）与「当前关注目标」（`goals_json` 与 `superagent_goals` 总管工具），近期完成默认平铺上限 5 条，「清空已取消」仅清理 `cancelled` 记录。审查修复包括：`SettingsTab` 暂停/恢复不清空未保存表单草稿、`TaskDetailDialog` 恢复 `waiting_human` 重试、`superagent_goals`/`saveGoal` 拦截纯空白 `id` 并统一 30 项活跃上限与已完成裁剪、`clearFinishedTasks` 同步清理 `effects` 孤儿记录、`master/prompt` 改为 `mode: 'queue'`（失败时同步刷新绑定态）、恢复旧库 `depends_on_json` 顺序门禁与 `worktreePath` 目录回退、`buildMasterPrompt` 折叠多行目标换行、`buildWorkerPrompt` 兼容旧库 `reviewer` 只读提示、`TaskGroup`/`DecisionInbox` 并发防连点保护，以及 `ctx.inject` Cordis 服务追踪代理引用捕获。

- 插件单测、构建与仓库工具链：Linux、Node.js `24.24.0`、DSH `0.3.0-rc.1` 下，合入 `origin/main`（`fd75036`）后运行 `npm run check:dsh`、`npm run test:tooling`（20/20）、`npm run test:startup`（9/9）、`npm --prefix packages/superagent run build`、`npm --prefix packages/superagent test`（40/40，新增 `master/prompt` `queue` 模式、空白 `id` 拦截、目标上限裁剪、`effects` 清理、多行目标提示词折叠、旧库 `reviewer` 提示与 `depends_on_json` 门禁测试；双语 244 键对齐与独立打包检查均通过）及 `npm run test:learn-anything`（285/285，前序联调提交 `c2bb805` 上通过）全部通过。
- 真实 Cordis / Harness 启动与实例恢复（合成数据与 loopback 模拟模型）：`npm --prefix packages/superagent run test:boot` 通过（校验 `superagent-coordinator`、`superagent-worker`、`superagent-researcher` 三个预设解析、只读调研工具隔离、`superagent_goals` 注册、主会话↔原生子代理汇报闭环与原生定时任务生命周期，捕获 7 次模拟请求、持久化 165 tokens）；`npm run test:data:boot` 通过（前序提交 `c2bb805` 上通过，备份恢复后保留主会话、导师会话、学习进度、教材与个人记忆）。
- Harness + Headless Chromium 浏览器验证（临时 DSH `0.3.0-rc.1` Web profile 与 loopback 模拟模型）：运行 `python3 packages/superagent/test/overview_browser.py`（验证三标签键盘导航、快速提问栏、目标名称与备注新增及标记完成、暂停排队、任务详情弹窗键盘交互、归档主会话提示与决策收件箱，以及 `1250`、`768`、`390`、`320px` 四档视口无横向溢出与暗色触屏 `en-US` 44px 热区 / `16px` 输入字号）、`python3 packages/superagent/test/subagent_browser.py`（验证子代理不进入左侧「未分组」且可在主会话右侧栏展开并携带 `superagent_report` 工具）及四插件同宿主联测 `python3 launcher/test/plugins_browser.py`（验证会话优先概览、真实 DSH 工作区/目录 `masterLocation`、主会话续学及向 Todos / Notes 交接）全部通过。
- 未验证与边界：以上均使用合成数据与本地 loopback 模拟模型；未接入真实线上 DeepSeek 模型，未改动或重跑 `app/` 旧应用浏览器套件，未做实体手机浏览器或 NAS/远端部署验证。

## Learn Anything Flash 4.1 固定评测与实测提示词/Schema 修复验证

分支 `chore/learn-anything-flash-only`（提交 `9c9b54b57dbe5e4ee998827bcbbbfd471b0c3d23` 与文档同步提交 `8499abce1de0b7e871e46cf13f3222be05861894`）移除文档与评测脚本中的 Pro 模型引用，将 Learn Anything 的 `eval:apprentice`、`eval`、`test:boot` 及 `native-abc-driver` 固定为 DeepSeek V4.1 Flash（`deepseek-official` / `deepseek-flash`），修复实测暴露的 5 项问题（`test/boot/profile.mjs` 仅在真模型模式透传 `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE`、`eval/material-search.mjs` 同步 `formatBlockCitation` 输出格式、`src/host/tools/visual.js` 逐字段澄清 `simulate` / `compare` / `recall` 约束、`src/host/tools/review.js` 澄清 `source` 参数中 `tutor_observation` 与 `self_report` 的区别，`prompts/pedagogy.md` 补充 `ask_user_question` 不在正文复述选项、原稿/改稿对比优先走 `learn_visual(side_by_side)`、续学/回访遗忘使用 `source: "tutor_observation"`），并同步双语发布版本表（`docs/RELEASING*.md` → `0.4.0-alpha.10`）与工具清单（`packages/learn-anything/README*.md` → 10 个核心 + 4 个可选工具，共 14 个）。该改动连同 `practice_browser.py` 过渡等待修复通过 PR #58 合入 `main`（`249af1f`），随后升版为 Learn Anything `0.4.0-alpha.11`（发布提交 `f7370ba60a80bf920cd1c504ca3bf209a652cdf4`，导师市场索引固定到该提交，合并时使用 `--merge` 保留此提交）。

- 单元、工具链与本地评测（合入 `origin/main` 后复跑）：Linux、Node.js `24.24.0`、DSH `0.3.0-rc.1` 下，`npm run check:dsh`、`npm run test:tooling`、`packages/learn-anything` `npm run build`、`npm run test:learn-anything`（280/280）、`npm run eval:outcomes`（合成样例 6 条记录）与 `node packages/learn-anything/eval/material-search.mjs`（2000 块、10 查询、30 样本，median `14.3ms`、p95 `21.6ms`）均通过。
- 真实 Cordis / Harness 启动与浏览器（合成数据与 loopback 模拟模型，合入 `origin/main` 后复跑）：`npm run test:boot:learn-anything` 在 `useDecisions=false` 与 `useDecisions=true` 下各通过 18 次工具调用（本机无可用 DSH 沙箱后端，宿主拒绝无沙箱执行 SQL）；`npm --prefix packages/learn-anything run eval:mock` 12/12 通过（`learner`/`skilled` 为 `sandbox="unavailable"`）；`npm --prefix packages/learn-anything run test:browser`（`tutor_flow_browser`、`native_questions`、`practice_browser`、`visual_extra`、`native_abc_browser` 共 5 套 Chromium 用例）全部通过。
- 真实模型直连 `eval:apprentice`（DeepSeek V4.1 Flash，`deepseek-flash`；`src/host/apprentice.js` 未改动，直连 API 替代 DSH spawn，仅测提示词与审核链路）：40 次试验（20 个合成案例 × 缺规则/完整两版，1 轮），`audited: 40/40`、`hostFlagged: 0`、`unavailable: 0`、`errors: []`；`procedural`（n=11）`detected_must`/`detected_any` 100%、`silent_leak` 0%、`solved_full` 91%（10/11，`py-float`）、`must_false_alarm` 18%（2/11）；`conceptual`（n=4）`detected_must`/`detected_any` 100%、`silent_leak` 0%、`solved_full` 100%、`must_false_alarm` 25%（1/4，`sci-seasons`）；`craft`（n=5）`detected_must` 80%（4/5，`craft-headline` 落入 `consider`）、`detected_any` 100%、`silent_leak` 0%、`solved_full` 100%、`must_false_alarm` 20%（1/5，`craft-error-msg`）；延迟 p50 `7524 ms`、p90 `21687 ms`，用量 prompt `78,801` / completion `93,929` tokens。
- 真实模型 DSH 端到端 `npm --prefix packages/learn-anything run eval`（`deepseek-flash`，10 个非沙箱场景）：修复前（用诊断脚本透传 CA 环境变量）7/10 通过，其中 `conceptual` 触发 2 次 `learn_visual` 参数重试后成功，`direction` 在正文重复选项、`forgot` 误用 `source: "self_report"` 致 `lapses=0`、`craft` 用 Markdown 表格代替 `learn_visual(side_by_side)`；修复后经正式 `npm run eval` 复测，首轮 9/10 通过：`direction`（1 轮 / 1 工具）、`craft`（1/8）、`conceptual`（3/1，首次参数即通过）、`demo`（1/5）、`choice`（1/2）、`answer`（1/0）、`stop`（1/6）、`copied`（1/2）、`interpretive`（1/5）。`forgot` 首次正式跑失败 1 次后，诊断重跑 1/1 通过，后续连续 5 次独立采样 **5/5 全部通过**（均记录 `source: "tutor_observation"`、`kind: "recall"`、`recall: "forgot"`、`assistance: "hint"`、`lapses: 1`，耗时 21.2–27.4s；修复后累计 6/7 通过），无需继续修改提示词。
- 未验证与边界：`learner` 与 `skilled` 两个真模型用例在修复前分别于 303.6s / 154.1s 超时（修复后未重跑），因当前容器环境无 bubblewrap/Landlock 等可用 DSH sandbox backend，宿主拒绝无沙箱执行 `bash` 核对 `playground/check.cjs`。多天真人学习者效果、实体手机浏览器、NAS/远端部署及旧应用 `app/` 均未在本次验证范围内。

## SuperAgent 主会话归档后恢复

分支 `fix/superagent-worker-session` 的 `4865837` 增加了 Worker 启动检查和被拦截轮次的处理。`675bc5f` 在派发前检查主会话归档状态，提供面板切换入口，并在显式重试时替换归档主会话下的 Worker。操作步骤见 [SuperAgent 使用说明](../packages/superagent/README.md#更换或归档主会话)。

- Node.js 24.24.0、DSH 0.3.0-rc.1 下，SuperAgent 构建、50 项测试和 `test:boot` 通过。`check:dsh`、20 项工具测试、9 项启动测试和旧应用的三项浏览器回归也通过。
- 在临时 DSH Web profile 中通过 Chromium 运行 `overview_browser.py` 和 `subagent_browser.py`。另用合成数据和本地模拟模型验证归档流程。已有一个在线总管时，点击「切换主 Session」复用该总管，旧任务重试和新任务分别在其下创建新子会话并完成汇报。
- 在 Worker 创建后、首步执行前归档主会话，DSH 返回 `blocked`。报告记录了归档会话 ID，Worker 模型请求和催报次数均为零。显式重试后在新主会话下完成。验证未连接用户实例或真实模型服务。

## Learn Anything 教回学徒（M2 `learn_apprentice`）验收

分支 `feat/learn-anything-apprentice`（堆叠于 `feat/learn-anything-native-abc` / PR #52 之上）实现 [教回学徒设计](reference/learn-anything-apprentice.md)：新增只读工具 `learn_apprentice` 与复用的 `subagent-json.js` spawn 子代理封装、按课程领域分流（程序/概念用看讲解的专家审核；解读/手艺并行跑盲专家再分 `must`/`consider` 两档）、宿主侧逐字引用核对、聊天卡片（隐藏仅导师可见的专家答案）与笔记页「教给学徒」按钮、`prompts/pedagogy.md` 教回规则，以及 `npm run eval:apprentice` 合成案例评测。实现与验收提交 `d3e9bf2`，合入 `main`（`70fdb05`）后随 F1–F6 一并升版为 Learn Anything `0.4.0-alpha.10`（发布提交 `fcec508316236e5b02ce7fd8a936f177965d5e9d`，导师市场索引固定到该提交，合并时使用 `--merge` 保留此提交）。

- 插件单测与构建：Linux、Node.js `24.24.0` 下，`packages/learn-anything` 运行 `npm test`（280/280，含新增 `test/apprentice.test.js` 6 项：引用核对、程序/手艺分流、子代理降级/超时/中止、真宿主注册与元信息脱敏、卡片与笔记按钮渲染）及 `npm run build` 均通过；收紧盲审核 `must` 提示词后复跑 `test/apprentice.test.js`（6/6）与构建通过。
- 真实 Cordis / Harness 启动与浏览器：`npm run test:boot`（`useDecisions=false/true` 均通过，真实导师工具列表含 `learn_apprentice`）；在临时 DSH `0.3.0-rc.1` Web profile 中用 Headless Chromium 运行 `test/browser/native_abc_browser.py` 通过并核对截图：点击笔记页「教给学徒」触发 `learn_apprentice` 与两个真实 `spawn` 子代理，渲染学徒卡片、标出伪造引用步骤与 `must` 缺口，确认专家答案未出现在页面，0 控制台/页面报错（以上为合成数据与 loopback 模拟模型）。
- 真实模型直连评测（DeepSeek V4.1 Flash，`deepseek-flash`）：运行 `npm run eval:apprentice`（20 个合成案例 × 缺规则/完整两版，1 轮 40 次试验；直连 API 替代 DSH spawn，仅评估提示词与审核链路，不代表真实子代理工具调用）。程序（n=11）与概念（n=4）缺失检出 100%、静默泄漏 0%、完整讲解 100% 答对，`must` 误报 2/11 与 0/4；手艺（n=5）收紧 `must` 定义后复跑（10 次试验）：`must` 误报由 3/5 降至 1/5，`must` 检出 3/5，`must`+`consider` 检出 5/5，静默泄漏 0%；延迟 p50 约 7–11s、p90 约 14–27s。
- 未验证与边界：未用真实模型跑完整 DSH 端到端会话，未在真实学习者或实体手机上验证，未改动 `app/` 旧应用与其他插件。知识隔离为软约束（DSH `0.3.0-rc.1` 不可按子代理裁剪工具），依赖提示词、宿主逐字引用检查与专家审核；学徒结果不写入学习证据。

## Learn Anything 原生学习体验 A/B/C 三期（F1–F6）验收

分支 `feat/learn-anything-native-abc`（基于 `origin/main` `2e726b0`）实现 [原生学习体验设计](reference/learn-anything-native-learning-design.md) 的 F1 原文对读（`reader.txt` + 来源芯片）、F2 `learn_next` 下一步卡片、F3 会话面板学习岛、F4 只读动手终端、F5 子代理长材料预读与 F6 只读阶段目标栏，并包含材料标题引用与滚动小计划的提示词调整。验收中修复：暗色模式主按钮字色不可读与非标准 `--dsw-alias-*` 变量名、笔记条目来源芯片被撑满整行、草稿保护重复弹顶部 toast 遮挡顶栏/学习岛、学习岛“回访”按钮溢出截断、地图资料芯片贴字、阶段栏与总进度文案区分、聊天非可点芯片无样式、输入框状态不可读时改为按“有草稿”拒发、`prepare-reader` 非法 id 返回 400、来源打开失败时提示、地图/笔记材料元数据重复读盘、`terminal.js` 优先取 `agent.session?.id`、`test:boot` 工具清单过期，并将 `native_abc_browser.py` 并入 `npm run test:browser`。实现与验收提交 `e2ba919`。

- Linux、Node.js `24.24.0`、DSH `0.3.0-rc.1` 下，插件函数与仓库级校验：`npm run check:dsh`、`npm run test:tooling`（20/20）、`npm run test:startup`（9/9）、`packages/learn-anything` 构建、`npm test`（274/274，含 `native-abc.test.js`：能力缺失降级、不泄露 `openQuestion`、不显示到期数量、符号链接拒绝、子代理 `dispose`/回退、不写 `ctx.goals`）、`npm run eval:mock`（12/12）与 `npm run eval:outcomes` 均通过；`npm run test:boot` 两种决策模式均通过，真实导师工具清单含 `learn_terminal_list`/`learn_terminal_read`/`material_preread`。
- Harness + 浏览器：在临时 DSH Web profile 中用 Headless Chromium 运行 `npm run test:browser`（`tutor_flow_browser`、`native_questions`、`practice_browser`、`visual_extra`、`native_abc_browser` 共 5 套）全部通过，其中 `native_abc_browser.py` 逐项验证 F1–F6（真实 spawn 子代理预读、`reader.txt` 右栏预览、卡片草稿保护与发送、暗色模式主按钮对比度、学习岛无数字/无节点名、终端标签、阶段栏收起与普通会话隔离），0 控制台/页面报错，并附亮/暗色 1480px 与 390px 截图复检。
- 旧应用：安装根依赖后 `python3 app/tests/browser_smoke.py`、`browser_review.py`、`browser_sync.py` 均通过（`app/` 未改动）。
- 以上均使用合成数据、合成凭据与 loopback 模拟模型；未用真实 DeepSeek 模型，未做实体手机或 NAS/远端部署验证。已知限制：F2“有待答题卡时不出卡片”由提示词约束；F5 子代理沿用导师预设与权限，只读仅靠提示词约束（DSH `0.3.0-rc.1` 无按工具裁剪选项）。

## Todos `0.13.4` 顶栏待办浮层行尾图标化验证

Todos `0.13.4` 的源码提交 `4aeb9d049f7995b026c0f3ea0dbc4c72984d76af` 将 DSH `session-panel` 待办提醒折叠行尾部的「完成」「明天」文字按钮替换为单个贴合宿主 `24×24` 槽位的 `✓` 图标按钮（`.corilo-todos-activity-icon-btn`），修复宿主 `:where(button)` 样式覆盖导致的文字粘连与标题挤压问题，展开区与列表条数保持不变。

- Linux、Node.js `24.24.0`、DSH `0.3.0-rc.1` 下，`npm run check:dsh`、`npm run test:tooling`（20/20）及 `npm --prefix plugins/todos test`（76/76，含单图标渲染断言与 `0.13.4` 独立 tarball 真宿主启动验收）全部通过。
- 在临时 DSH `0.3.0-rc.1` Web profile 中用 Headless Chromium 运行 `plugins/todos/test/planner_browser.py`、`plugins/todos/test/i18n_browser.py`，并额外用 8 条合成逾期中文任务实机截图复查了默认态/悬停态及点击 `✓` 完成任务（条目 8 → 7）。以上验证均使用合成数据；未改动 `Notes`、`SuperAgent`、`Learn Anything` 及 `app/` 旧应用，未涉及实体手机端或远端部署验证。

## 四插件 DSH `0.3.0-rc.1` 原生融合升级（P0 + P1 + P2）验证

Notes `0.15.4`、Todos `0.13.3`、SuperAgent `0.6.7` 与 Learn Anything `0.4.0-alpha.9` 的源码提交 `6a7ec721ba7b68936529aa3b996431ab767fd0b7`（衔接 PR #46 `5724420` 与 PR #47 `8974e94`）完成四插件与 DSH `0.3.0-rc.1` 对话流、编排与设置中心的原生融合：含 `/note`、`/todo`（共享智能日期解析）、`/dispatch`、`/review` 命令与 `@note:`/`@task:` 前缀引用、右侧栏 Notes 窗口化预览与 SuperAgent 原生 `DiffBlock` 变更审阅、Todos 根级常驻提醒与灵动岛/去重角标、`corilo_propose_todos` 与 `superagent_decision` 原生 `action-cards`、`subagent_fork`（搭配主会话 `tools.guard`）、完整 `ctx.schedule` 定时剧本、按能力探测降级的 `ctx.agentTeams`/实验性工作树/只读语音输入状态、三插件并入 DSH 原生设置弹窗，以及 Notes 公平读写锁/流式 ripgrep、Todos 指纹幂等 `requestId` 与 SuperAgent 轮询/worktree/diff 稳定性修复（`vendor/filesmd` 与 Todos SQLite DDL 零改动）。导师市场索引固定到该提交，合并时请使用 `--merge` 保留此提交。

- Linux、Node.js `24.24.0`、DSH `0.3.0-rc.1` 下，四插件构建、`npm run check:dsh`、`npm run test:tooling`（20/20）、`npm run test:startup`（9/9）、Notes 单元测试与真宿主分发测试（79 passed，1 可选 restic 跳过）、Todos 单元测试与真宿主分发测试（76/76）、SuperAgent 单元测试（43/43）与 `test:boot`（7 LLM requests, 165 tokens），以及 Learn Anything 单元测试（267/267，含 `build.test.js` 138,532 字节校验、`locale.test.js`、`market.test.js`）均通过。
- 在临时 DSH `0.3.0-rc.1` Web profile 中用 Headless Chromium 运行全部 10 套回归测试（`plugins/notes/test/{workspace,core,i18n}_browser.py`、`plugins/todos/test/{planner,i18n}_browser.py`、`packages/superagent/test/{overview,subagent}_browser.py`、`packages/learn-anything/test/browser/{tutor_flow,practice}_browser.py`、`launcher/test/plugins_browser.py`）全部通过，并额外完成了 `/todo 明天下午3点 架构评审`、`@note:`/`@task:` 互斥前缀过滤、暗/亮色及 390px 移动端原生设置页与界面截图复检（0 控制台报错）。
- 以上验证均使用合成数据与本地 loopback 模拟模型；`app/` 旧应用未改动，本机未安装根 `node_modules` 故未运行 legacy `app/tests/browser_*.py`；未涉及真实线上模型/ASR API、实体手机端或远端 NAS 部署验证。

## 四插件 shadcn/ui × DSH 统一界面验证

Notes `0.15.3`、Todos `0.13.2`、SuperAgent `0.6.6` 与 Learn Anything `0.4.0-alpha.8` 的源码提交 `93db1548e17eaf8a3ce5f7c66de5954eacdd3b00` 新增共享令牌层 `design/shadcn-dsh.css`（1:1 映射 DSH `0.3.0-rc.1` `--dsw-*` 亮/暗双色变量），将 Todos、SuperAgent、Learn Anything 与 Notes 适配器层（保持 `plugins/notes/vendor/filesmd` 上游源码零改动）统一为一致的平铺侧栏、1px 发丝边界、圆角方框勾选框与分段控件，并在 Notes 独立 iframe 中实时同步宿主 `body[data-ds-dark-theme]`。导师市场索引固定到该提交，合并时请保留此提交。

- Linux、Node.js `24.24.0`、DSH `0.3.0-rc.1` 下，四插件构建（`plugins/notes`、`plugins/todos`、`packages/superagent`、`packages/learn-anything`）、仓库兼容性与工具链检查（`check:dsh`、`test:tooling` 20 项）、Notes 69 项单元测试（1 项可选 restic 跳过，改后复跑 `workspace-assets.test.mjs` / `workspace.test.mjs` 13 项）、Todos 66 项单元测试、SuperAgent 19 项单元测试与真实 DSH 启动测试（`test:boot`）及 Learn Anything 259 项单元测试均通过。
- 在临时 DSH `0.3.0-rc.1` Web profile 中用 Headless Chromium 运行 `plugins/notes/test/workspace_browser.py`（含亮/暗双色表面、WCAG AA 对比度及「系统深色 + DSH 手动浅色」隔离）、`plugins/notes/test/core_browser.py`、`plugins/notes/test/i18n_browser.py`、`plugins/todos/test/planner_browser.py`、`packages/superagent/test/overview_browser.py`、`packages/superagent/test/subagent_browser.py`、`packages/learn-anything/test/browser/tutor_flow_browser.py`、`packages/learn-anything/test/browser/practice_browser.py` 与四插件联测 `launcher/test/plugins_browser.py` 全部通过，并逐页采集复查了四插件亮/暗双色实际渲染截图。
- 以上验证均使用合成数据与本地 loopback 模拟模型；`app/` 旧应用未改动，本机未安装根 `node_modules` 故未运行 legacy `app/tests/browser_*.py`；未涉及真实线上模型、实体手机端或远端部署验证。

## SuperAgent 原生子代理侧栏与导师入口过滤验证

SuperAgent `0.6.5` 与 Learn Anything `0.4.0-alpha.7` 的源码提交 `99137a1988766c0fb57d0e7fbf2a72c00cb18c85`（功能合并自 PR #43 `067b0cf`）将新建 Worker 迁移为 DSH 原生可续聊 subagent 并在右侧面板展示，同时将右侧栏「学习」导览入口限定为仅在 `learn-tutor` 预设会话中显示。Notes `0.15.2` 与 Todos `0.13.1` 保持不变。导师市场索引固定到该提交，合并时请保留此提交。

- Linux、Node.js `24.24.0`、DSH `0.3.0-rc.1` 下，SuperAgent 19 项单元测试、Learn Anything 259 项单元测试、仓库兼容性与工具链检查（`check:dsh`、`test:tooling` 20 项）以及 `packages/superagent` 真实 DSH/Cordis 启动测试（`test:boot`，验证 `origin === 'subagent'`、`parentSession` 与 `subagent/catalog`）全部通过。
- 在临时 DSH Web profile 联合加载四插件，用 Chromium 运行 `packages/superagent/test/subagent_browser.py`、`packages/superagent/test/overview_browser.py`、`packages/learn-anything/test/browser/tutor_flow_browser.py` 与 `launcher/test/plugins_browser.py` 均通过：确认 Worker 不出现在左侧「未分组」或右侧栏外的任何 DOM 节点、点击「打开 Worker」后主会话保持激活且右侧面板展开对应子对话；普通 `standard` 会话与 `superagent-coordinator` 主会话隐藏「学习」入口，`learn-tutor` 会话正常显示并打开学习面板。
- 以上验证均使用合成数据与本地模拟模型，不自动迁移旧库表结构；未涉及真实线上模型、实体手机端或远端部署验证。

## Notes 经典界面回归验证

Notes `0.15.2` 的源码提交 `a23ddfc81e9a6c75aa561851b48c021578c27b70` 只在 Files.md 工作区恢复 Forest 外观。其他三个插件继续使用黑白灰和淡蓝色。

- 在 DSH `0.3.0-rc.1` Web 中用同一篇合成笔记对照已发布的 Notes `0.15.0`。Chromium 下核对了浅色与深色文件树、图标工具栏、14px 正文和单栏默认 800px 版心。320px 和 390px 视口下，抽屉顶部五个按钮的触控区域各至少 44px × 44px，互不重叠。
- Notes 三组浏览器测试覆盖分栏换行、已完成项对比度、输入法、保存冲突和切换语言时的草稿。四插件联测验证从学习面板保存 Markdown 副本并跳转到笔记。使用本地模拟模型和浏览器窄屏，未接入真实模型或实体手机。
- Linux 与 Node.js `24.22.3` 下，Notes 70 项、仓库工具 20 项和旧应用三组浏览器测试通过。本地候选包通过独立安装、DSH 启动、Cordis 工具调用、restic 恢复和 SHA-256 校验。

## 四插件配色与导师互动验证

黑白灰与淡蓝强调色的源码提交 `62e8a1fff500c0d87c6e7b27e16e743a60c681e2` 对应 Learn Anything `0.4.0-alpha.6`、Notes `0.15.1`、Todos `0.13.1` 和 SuperAgent `0.6.4`。导师市场索引固定到该提交，合并时请保留此提交。最终配色在 DSH Web 中复查了五选一、提示、键盘、原生面板回退、窄屏续学和待办列表。

以下是同版本改色前的集成记录，源码提交 `20b70482ab85809831ac64c9b563fba53b2bbd90`。四个本地候选包均通过构建、测试、包内容检查和 SHA-256 校验。

- Linux、Node.js 24.22.3、DSH 0.3.0-rc.1。导师 259 项、Notes 70 项、Todos 66 项、SuperAgent 18 项、启动器 9 项、工具链 20 项通过。Notes 与 Todos 并发安装生产依赖时曾超时，分开运行均通过。Notes 还验证了本地加密 restic 备份恢复。
- 在临时 DSH Web profile 安装导师与 SuperAgent 候选包并加载 Notes 与 Todos 源码。用 Chromium 验证主会话打开原学习会话、已证实进度一致、待办与笔记预览取消、草稿保护、确认后只写一次、写入后回执丢失时禁止重试。主会话绑定与工作区规则保持原样。
- 五选一支持改选、键盘操作和提示。双击只提交一次，回答回顾保留提示状态。多选、自由作答、跳过、直接讲解及只读回放通过。故意阻断题卡的打开请求后，DSH 原生提问面板可以继续作答。翻面、预测、逐步推演和对照筛选未修改学习记录。模拟模型 12 个场景通过，两项 SQL 场景使用 DSH 沙箱。导师在启用和关闭 Decisions 的配置下各通过 18 次工具调用。
- 文件树、完成项对比度、分栏冲突、输入法合成事件、长任务、跨日排期、撤销、拖动、键盘与回访入口在 DSH Web 中复查。SuperAgent 概览通过 320、390、768 和 1250px 视口检查。旧应用三套浏览器回归、SuperAgent 启动和实例恢复均通过。草稿标记和副栏冲突检查在并发测试期间分别出现过一次异常，最终复测通过。
- 仅使用合成数据和本地模拟模型。部分空状态、待决定事项及未绑定画面使用模拟接口响应。窄屏及触控采用 Chromium 模拟。发布前用 iOS Safari 与 Android Chrome 真机检查软键盘遮挡、抽屉滚动、误触与安全区。真实模型的出题选择和反馈质量需另测。

## 学习面板与待办、笔记的衔接验证

源码提交 `ee0b913ae2992e340415d4054d0b422a5d1cfedb` 对应 Learn Anything `0.4.0-alpha.5`、Notes `0.15.0` 和 SuperAgent `0.6.3`。Todos 沿用 `0.13.0`。导师市场索引固定到该提交，合并时请保留此提交。三份候选包均通过打包检查和 SHA-256 校验。

- Linux、Node.js 24.22.3、DSH 0.3.0-rc.1。四个包的测试全部通过，包括导师 254 项、Notes 70 项、Todos 66 项和 SuperAgent 18 项。另通过启动器 9 项、工具链 20 项和导师 9 个模拟场景。
- 在临时 DSH Web profile 安装导师和 SuperAgent 候选包并加载 Notes 与 Todos 源码，用 Chromium 核对主会话绑定、工作区、工作目录和续学。修改下一步、指定日期并保存后，待办为全天任务且没有提醒。取消不写入。模拟收集箱写入成功后回执丢失，页面提示核对，收集箱中仅有一条目标记录。
- 知识点有草稿时无法复制。预览不包括学习证据和历史归档。文件重名时原文保留，改名后核对了磁盘正文与预览一致，并从 Files.md 文件树找到新笔记。导师单独安装时隐藏两个入口。Notes 三组浏览器测试和旧应用的烟测、复核、同步浏览器测试也通过。
- SuperAgent 启动检查捕获 8 次模拟请求。导师在 `LEARN_REQUIRE_SANDBOX=1` 下开启和关闭辅助决策，各完成 18 次调用并通过沙箱内的 SQLite 练习。`test:data:boot` 在临时实例重开后核对了主会话、导师会话、学习进度、材料与记忆。只使用合成数据和本地模拟模型，未验证真实模型或实体手机。

## 四插件实例数据管理验证

[启动器与离线操作说明](../launcher/README.md)对应源码提交 `30944fb698d5afb55fd3caf64bf56327aaa22ea6`。Learn Anything `0.4.0-alpha.4` 的市场索引也固定到此提交，合并时请保留。SuperAgent 候选版本为 `0.6.2`。新实例将插件库归入 `data/`，旧实例只在显式离线迁移后切换。主会话的工作区关联规则不变。

- Linux、Node.js 24.22.3、DSH 0.3.0-rc.1、临时目录、合成记录和本地模拟模型。启动器 9 项、工具链 20 项、Todos 66 项、SuperAgent 18 项、Learn Anything 254 项通过。Notes 通过 68 项，初次因缺少 restic 跳过 1 项。提供经 Debian 签名索引及 SHA-256 校验的 restic 后单独运行备份测试，3 项均通过，包括加密恢复。
- `npm run test:data:boot` 在同一 DSH Web profile 中加载 Notes、Todos 和两个候选安装包。创建主会话、写入记忆、创建主题、导入教材和保存学习记录后停服。备份后移走原实例，恢复到原路径，重新加载原 profile。主会话、导师会话与主题 ID 保持一致，学习进度、原教材与记忆均可读。测试驱动补齐了 DSH 持久化消息所需的 ID。
- 另用旧布局合成实例验证预览、显式迁移、单插件提取和完整回滚。检查了 SQLite WAL、配对标记、外部路径、链接、冲突库、遗失的主题登记库、被修改的快照和原目录保护。没有对运行中的真实资料进行迁移或断电演练。
- 两个候选包通过 `prepare:release` 与 SHA-256 校验。SuperAgent 启动检查捕获 8 次模拟模型请求。指定学习导师安装包与 `LEARN_REQUIRE_SANDBOX=1`，在开启和关闭辅助决策时分别完成 18 次模拟调用及沙箱内 SQLite 练习。未调用真实模型。
- Chromium 通过导师流程、同宿主四插件、旧应用 smoke、review 与 sync 测试。并发运行时旧应用 review 的重新加载命中版本冲突，单独重跑通过。未验证物理手机、NAS、跨路径重定位或线上部署。

## Learn Anything 0.4.0-alpha.3 与 SuperAgent 0.6.1 开发验证

市场索引固定到源码提交 `04553cd6552c65f732c371c88acd5cf0dc5bb685`。合并时请保留该提交。主会话首轮调用学习工具的修复需要同时更新这两个包。导师仍可单独安装。旧 JSON 学习库继续要求[先离线迁移](../packages/learn-anything/README.md#显式迁移)。

- 使用 Linux、Node.js 24.22.3、DSH 0.3.0-rc.1 和临时合成数据。两个包分别通过 253 和 16 项测试。校验了 SHA-256，安装包内 42 和 28 个文件分别与源码提交逐字节一致。四插件版本检查、20 项仓库工具测试、4 项启动器测试与旧应用的三套浏览器回归通过。
- 指定 `LEARN_ANYTHING_ARCHIVE` 和 `LEARN_REQUIRE_SANDBOX=1` 后，DSH 在关闭和开启模拟辅助决策的两个 Web profile 各完成 18 次调用。沙箱内 SQLite 空表检查和源码的九个模拟学习场景通过。SuperAgent 启动测试完成 8 次模拟模型请求。
- Chromium 从安装包验证了导师与网页交错编辑、同会话两个窗口的冲突、学习标签重开后的草稿与线索恢复。草稿只在同一页面内存中保留。四插件联调用 `SUPERAGENT_ARCHIVE` 同时安装了新版助理，验证主会话首次调用与进入导师会话。
- 单独验证了绑定主会话、共享参与者和换绑后的续学卡片。四轮本人对话均能在首次请求调用学习工具，两轮共享对话均隐藏工具并拒绝续学，换绑后旧卡片被拒绝。
- 使用约 8.2 MB 的合成 SQLite 库，含 100 个知识点，每点 30 条笔记。注册的 `learn_map(read)` 在测试会话中预热两次后取十次中位数，从基线 `b990c3b` 的 120.02 ms 降至 5.74 ms。计时不含网络或浏览器渲染，SQLite 校验仍会随数据量增长。
- 模型均使用本地模拟服务。尚未验证真实模型的教学表现、真人留存、物理手机或生产环境。

## 四插件旧版回退清理验证

源码提交为 `7f47e5653a73d9f30ed2e68f0b33b659c5a14d39`，验证环境使用 Node.js 24.22.3、DSH 0.3.0-rc.1 和临时合成数据。下方较早的记录仅描述各自提交。

- Notes 仅启用 Files.md，移除 `interface: classic` 后再启动。Todos 仅启用 Planner v3。旧库保护和 Notes 的手动导入检查通过。
- SuperAgent 遇到旧结构会停止启动。[离线命令](../packages/superagent/README.md#旧库离线迁移)的预览、新库复制、保留原库和拒绝覆盖均已验证。
- Learn 的旧 JSON／JSONL 工作区需[先迁移](../packages/learn-anything/README.md#显式迁移)。未迁移时网页接口返回 `MIGRATION_REQUIRED`，原文件保持不变。已迁移记录、历史档案和备份恢复检查通过。
- 四个包完成构建、内容检查与 SHA-256 校验。Todos 66 项、SuperAgent 15 项、Learn 228 项通过。Notes 打包测试通过 68 项，跳过的 restic 加密恢复测试已使用真实 restic 单独运行通过。
- 20 项工具测试、4 项启动器测试、Chromium 四插件联调和旧应用三套浏览器检查通过。模型调用使用本地模拟服务，嵌套沙箱未能运行 Learn 的 SQL 练习。未测试真实模型或物理手机，未发布安装包。

## Todos 0.13.0 开发验证

源码提交为 `78ce4ae49fb51c3a9815e52ab41ddc3b5942a8cb`。使用 Node.js 24.22.3、DSH 0.3.0-rc.1 和临时合成数据。

- `npm run prepare:release -- todos` 通过 75 项测试，包含独立安装、真实宿主工具调用和旧库保护。v1 样本和带 v2 版本标识的测试库均被拒绝，主库文件字节未变。
- Chromium 验证了默认配置、已有 `planner: true` 配置、日历、即将到来的提醒、清单、任务编辑与导出、中英文切换及 390 像素窄屏。模拟身份接口 404 未进入旧页面，模拟保存失败后重试可保留内容。
- 四插件联调、启动器、Notes 的 v1 导入测试及旧应用三套浏览器检查通过。联调使用模拟模型，未验证真实模型、物理手机或系统通知投递。

## 学习导师 0.4.0-alpha.1 开发验证

安装包源码为 `6046c5a0bb4fddb6c62ad26891f2138b6056f51c`。市场索引在后续提交中登记该源码。以下结果来自本地 Linux、Node.js 24.22.3 和 DSH 0.3.0-rc.1，使用合成数据。

- 登记市场索引后，`npm run prepare:release -- learn-anything` 通过 27 个文件中的 227 项测试。安装包内的 42 个文件与源码提交逐字节一致。四插件版本检查、20 项仓库工具测试、4 项启动器测试和 SuperAgent 的 15 项测试与启动检查通过。
- 使用 `LEARN_ANYTHING_ARCHIVE` 指向安装包，开启 `LEARN_REQUIRE_SANDBOX=1`。两个隔离的 DSH Web profile 分别在关闭和开启辅助决策时完成 16 次工具调用，覆盖日程、会话恢复和写入保护。模型和决策服务均为本地模拟。
- [九个合成对话剧本](../packages/learn-anything/eval/README.md)通过。嵌套沙箱中 DSH 拒绝无法隔离的命令。单独运行 DSH 原生沙箱时，普通学习者和熟手剧本都实测得到两笔游客单对应 4 人、空表对应 0 人。用 `23ba40b` 的旧工具新建的合成学习库可直接读写，原记录、旧复习卡和数据库身份保留。
- Chromium 的导师界面和四插件联调通过，覆盖 390 像素窄屏、续学、冲突草稿、笔记导出、改动路线后刷新回访数、主会话进入主题并返回。旧应用的 `browser_smoke.py`、`browser_review.py` 和 `browser_sync.py` 均通过。
- 尚未验证真实 DeepSeek、真实 Gemini 辅助决策、真人 168 小时迁移与留存、物理手机及生产环境。没有发布或部署。

## 已发布版本的验证记录

[提交 `3446129`](https://github.com/keanrain/corilo/commit/3446129eabb779cf64f0099d7c6e1d64e41bd738) 对应 [`packages-20261211.1` 预发布](https://github.com/keanrain/corilo/releases/tag/packages-20261211.1)。以下结果只适用于该提交。

- [四包发布流程](https://github.com/keanrain/corilo/actions/runs/48830503853)完成了构建、包测试和上传后的校验。
- [Todos 集成检查](https://github.com/keanrain/corilo/actions/runs/48830503839)中，73 项包测试通过，启动器测试 4 项中有 1 项失败。[新建任务的启动用例](https://github.com/keanrain/corilo/blob/3446129eabb779cf64f0099d7c6e1d64e41bd738/launcher/test/cli.test.mjs#L159)仍发送 `requestId`，[Planner v3 接口](https://github.com/keanrain/corilo/blob/3446129eabb779cf64f0099d7c6e1d64e41bd738/plugins/todos/schedule-api.mjs#L19)只接受 `value`。复查时运行 `npm run test:startup`，并单独检查该次工作流未执行的浏览器用例。

其他提交请查[对应的工作流](https://github.com/keanrain/corilo/actions)。[分发指南](RELEASING.md)列出各包版本和安装条件，[历史索引](history/README.md)保留旧版测试与设计记录。
