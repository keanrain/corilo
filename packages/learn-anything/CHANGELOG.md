# @corilo/learn-anything 变更记录 / Changelog

这里记录各版本的代码变化。安装前请核对本地包版本和宿主兼容性。

This changelog tracks code changes. Check the local package version and host compatibility before installing.

## 0.4.0-alpha.21

- 适配 DSH `0.4.1-alpha.1`。同步更新 Cordis、Schemastery 和插件市场兼容版本。
  Target DSH `0.4.1-alpha.1`. Update Cordis, Schemastery and the plugin market compatibility entry.

## 0.4.0-alpha.20

- 适配 DSH `0.4.0-rc.1`。同步更新 Cordis、Schemastery 和插件市场兼容版本。
  Target DSH `0.4.0-rc.1`. Update Cordis, Schemastery and the plugin market compatibility entry.

## 0.4.0-alpha.19

- 适配 DSH `0.4.0-alpha.2`。划词深究保留 Markdown、代码缩进和公式。超过 4,000 个字符时提示缩短选区。远端文档不显示本地精读入口。
  Target DSH `0.4.0-alpha.2`. Preserve Markdown, code indentation and math in selected excerpts. Ask for a shorter selection above 4,000 characters. Hide the local study action for remote documents.

## 0.4.0-alpha.18

- 升级固定宿主至 DSH `0.4.0-alpha.1`；适配 `subagent` 移除 `outputSchema`/`structured_output`（改为在提示词内嵌 JSON Schema、支持围栏 JSON 提取并校验 `stopReason`），以及 `topics.js` 改用 `workspaceRegistry.environments.mainDirectory`。
  Upgrade pinned host to DSH `0.4.0-alpha.1`; adapt `preread.js` and `subagent-json.js` to the removal of `subagent` `outputSchema`/`structured_output` (prompt-embedded JSON Schema, fenced JSON extraction and `stopReason` checks) and update `topics.js` to use `workspaceRegistry.environments.mainDirectory`.
- 接入原生 `@deepseek-ai/dsh-auxiliary-model` 任务槽位 `corilo-learn-decisions`（由 `plugins.bundle.settings` 自动呈现原生模型设置 UI），在默认关闭的 `useDecisions` 启用且宿主缺少 `geminiDecisions` 时回退至原生辅助模型 + `ctx.llm`；保留苏格拉底式 `preset-learn-tutor` 不接入 `dsh-progress-updates`。
  Adopt the native `@deepseek-ai/dsh-auxiliary-model` slot `corilo-learn-decisions` (with native bundle settings UI), falling back to the native auxiliary model + `ctx.llm` when opt-in `useDecisions` is enabled and `geminiDecisions` is absent; keep Socratic `preset-learn-tutor` free of `dsh-progress-updates`.

## 0.4.0-alpha.17

- 加固 `ingest_material` 与学习数据保护：`repo-git.js` 拦截私网/回环/保留 IP（含 IPv4-mapped 与 `::/96`）、本地域名、非 443 端口及 DNS 解析到内网的 SSRF；本地文件改为按类型限额（文本 16 MiB、EPUB/PDF 64 MiB）的分块有界读取并将 PDF 提取移至独立 Worker 线程（支持超时与取消）；`protectLearningData` 扩展覆盖托管记录目录、`topics.sqlite`/`decisions.json` 及内联脚本写操作。
  Harden `ingest_material` and learning data protection: block private/reserved IPs (including IPv4-mapped and `::/96`), local domains, non-443 ports, and DNS-to-private SSRF in `repo-git.js`; enforce per-kind size limits (16 MiB text, 64 MiB EPUB/PDF) with bounded chunked reads and off-main-thread Worker PDF parsing (with timeout and cancellation); and expand `protectLearningData` to cover managed record roots, `topics.sqlite`/`decisions.json`, and inline script mutations.
- 修复每日复习提醒创建的孤儿日程风险：`reminder.js` 创建原生日程前先校验存储状态，写入绑定失败时自动尽力删除刚创建的日程。
  Prevent orphan daily reminders: validate workspace store paths before calling `schedule.create` and best-effort delete the newly created schedule if persisting the binding fails.
- 为可选的 `geminiDecisions` 请求增加发送前确定性脱敏（`redactForDecisions`，含将 `rerankMaterialBlocks` 纳入统一脱敏截断路径）。
  Add deterministic pre-send redaction (`redactForDecisions`) for opt-in `geminiDecisions` calls, including routing `rerankMaterialBlocks` through the same redacted excerpt path.

## 0.4.0-alpha.16

- 将 `useDecisions` / `decisionsIncludeRepoBlocks` / `decisionTimeoutMs` 解耦至顶层 `learn-anything-ui` 配置并在学习面板提供开关持久化（`decisions.json`）；默认超时由 `1200ms` 放宽至 `3000ms` 并补充去重脱敏告警与最近状态。
  Move `useDecisions` / `decisionsIncludeRepoBlocks` / `decisionTimeoutMs` to top-level `learn-anything-ui` config with a learning-panel toggle persisted to `decisions.json`; raise the default timeout from `1200ms` to `3000ms` with deduplicated sanitized warnings and last-call status.
- 清理 `topics.js` 中的历史硬编码路径回退，新增 `corilo-learn-store import-topic` 子命令（默认预览、`--apply` 一致性导出并登记 `topics.sqlite`）。
  Remove legacy hardcoded path fallbacks from `topics.js` and add `corilo-learn-store import-topic` (preview by default, `--apply` for consistent export and `topics.sqlite` registration).
- 扩展可选 `geminiDecisions` 接入：`material_preread` 语义选块（遵循仓库隐私开关）、降低易混淆伙伴触发阈值并在 `/review` 透传展示对比建议，以及专家审核子代理不可用时的轻量学徒复核兜底（不伪造专家答案）。
  Extend opt-in `geminiDecisions` support with `material_preread` semantic block ranking (respecting the repo privacy toggle), lowered confusable-partner threshold surfaced in `/review`, and lightweight apprentice fallback auditing when the expert audit subagent is unavailable (without fabricating `expertAnswer`).

## 0.4.0-alpha.15

- 侧栏入口和学习主题面板标题在中文界面显示「学习」，在英文界面显示「learn」。切换聊天时灵动岛侧栏默认收起，仍可手动展开。
  The sidebar and topics panel now show “学习” in Chinese and “learn” in English. The docked session panel starts closed when switching chats and can be opened manually.

## 0.4.0-alpha.14

- 侧栏与插件市场使用 Learn anything，会话预设和面板使用 Tutor。简化学习路线与复习文案，新阶段先显示知识点总数。
  Find Learn anything in the sidebar and market, and Tutor in the preset picker and panel. Simplify learning and review labels and show the concept count for new stages.
- 重新排版学习记录卡，集中展示教给学徒、存到笔记和对话更正操作。单篇与整课导出单独排列，保留移动端触控区域。
  Group teaching, saving and correction actions on the learning record card. Separate the Markdown export controls and preserve mobile touch targets.

## 0.4.0-alpha.13

- Tutor 保留学习记录、证据和对话纠错。确认后可将单篇记录复制到 Notes，或下载单篇和整课 Markdown。移除网页通用笔记编辑器及 `note/save`、`note/link` 接口，已有记录保留。
  Keep learning records, evidence and conversational corrections in Tutor. Confirm a single copy to Notes or download Markdown for a concept or course. Remove the general editor and the `note/save` and `note/link` web endpoints while preserving existing records.
- 分开展示已探索和已验证进度，增加学徒复讲、独立验证和加载重试。改进主题会话失效处理和材料导入。明确指定时间后才创建每日复习提醒。
  Show explored and verified progress separately. Add apprentice follow-ups, independent verification and loading retries. Improve expired session handling and material imports. Create daily reminders only when a time is explicitly requested.
- 与本批次 Notes、Todos 和 SuperAgent 配套使用。升级前保存草稿，重启服务后刷新网页。
  Use the companion plugins from this release. Save drafts before upgrading, restart the service and refresh the page.

## 0.4.0-alpha.12

- 左侧栏「学习」主题总览面板与实时待复习角标（`sidebar.panellist` / `sidebar.panellist.trailing` / `main`）：汇总已登记学习主题的已证实进度、到期保鲜数与下一步提示（严格隐藏 `openQuestion` 等导师私有字段），支持按状态筛选与 ARIA 键盘切换、新建主题并进入导师会话、继续学习/30 秒回访、新开对话与主题改名（`409 DUPLICATE_TOPIC` 与非法名称本地化提示、重试复用幂等 `requestId`），并在导师记录复习或保存路线后实时刷新左侧栏待复习角标。
  Left-sidebar Learning Topics overview panel and live due-review badge (`sidebar.panellist` / `sidebar.panellist.trailing` / `main`): list registered topics with verified progress, due counts and spoiler-free next hints (never exposing `openQuestion` or private tutor notes), with status filters and ARIA keyboard navigation, inline topic creation, resume/30s review, fresh tutor chat and topic rename (localized `409 DUPLICATE_TOPIC` and invalid-name errors plus retry-safe idempotent `requestId`s), refreshing the sidebar due badge live after review or map updates.
- 独立安装主题目录回退与共享令牌对齐：未设置 `CORILO_INSTANCE_ROOT` 或 `topicsRoot` 且不存在 `/var/lib/deepseek-harness/corilo/instance/learning` 时，自动回退至 `$DSH_HOME/corilo-learn-anything/topics` 或 `~/.dsh/corilo-learn-anything/topics`（保留已有受管实例与历史目录兼容，不自动迁移）；主题总览面板复用共享 `.la-overview` 令牌层。
  Standalone topics directory fallback and shared token alignment: fall back to `$DSH_HOME/corilo-learn-anything/topics` or `~/.dsh/corilo-learn-anything/topics` when `CORILO_INSTANCE_ROOT`, `topicsRoot` and `/var/lib/deepseek-harness/corilo/instance/learning` are absent (preserving existing managed and legacy directories without automatic migration), and reuse shared `.la-overview` design tokens.

## 0.4.0-alpha.11

- 基于 DeepSeek V4.1 Flash（`deepseek-flash`）真模型实测修复导师提示词与工具参数说明：`learn_visual` 逐字段区分 `simulate`/`compare`/`recall` 约束（禁止在 `simulate` 传 `takeaway`、要求传 `scope`），`learn_review` 明确 `tutor_observation` 与 `self_report` 的复习调度边界（不改 `self_report` 语义），`pedagogy.md` 规范 `ask_user_question` 不在正文复述选项、原稿/改稿对比优先走 `learn_visual(side_by_side)` 以及续学/回访遗忘使用 `source: "tutor_observation"`。
  Fix tutor prompts and tool schema guidance from live DeepSeek V4.1 Flash (`deepseek-flash`) evaluation: clarify per-kind fields in `learn_visual` (require `scope` and reject `takeaway` for `simulate`), clarify `tutor_observation` vs `self_report` scheduling behavior in `learn_review` (leaving `self_report` semantics unchanged), and update `pedagogy.md` to avoid repeating `ask_user_question` options in chat, prefer `learn_visual(side_by_side)` for draft comparisons, and record recall lapses with `source: "tutor_observation"`.
- 评测与文档同步：移除文档与评测中的 Pro 模型引用并固定评测使用 Flash 4.1，`test/boot/profile.mjs` 仅在真模型模式透传 CA 环境变量，同步 `eval/material-search.mjs` 材料标题引用格式与 14 个工具清单说明，并修复 `practice_browser.py` 的 CSS 过渡竞态断言。
  Pin evals and tests to Flash 4.1 and remove Pro model references from docs/evals, forward CA cert env vars in `test/boot/profile.mjs` only for live runs, sync `eval/material-search.mjs` citation formatting and the 14-tool documentation table, and wait for the CSS highlight transition in `practice_browser.py`.

## 0.4.0-alpha.10

- 原生学习体验 A/B/C 三期（F1–F6）：新增 `reader.txt` 原文对读与可点击来源芯片、聊天 `learn_next` 下一步操作卡片（含草稿保护）、会话面板无剧透「学习岛」续学与保鲜回访入口、只读动手终端观察工具（`learn_terminal_list`/`learn_terminal_read`）、基于 DSH `spawn` 子代理的长材料预读（`material_preread`）以及公开 `input.dock` 阶段的只读阶段目标栏。
  Native learning experience Phases A–C (F1–F6): add `reader.txt` side-by-side source reading and clickable source chips, in-chat `learn_next` action cards with composer-draft protection, spoiler-free Session Panel Learning Island for resume and due-review prompts, read-only hands-on terminal inspection (`learn_terminal_list`/`learn_terminal_read`), DSH `spawn` subagent long-material pre-reading (`material_preread`), and a read-only stage goal dock via the public `input.dock` slot.
- 教回学徒（M2 `learn_apprentice`）：新增只读工具 `learn_apprentice`、聊天学徒试做卡片与笔记页「教给学徒」按钮；按课程领域分流（程序/概念用看讲解的专家审核，解读/手艺并行跑盲专家并按 `must`/`consider` 分档），配合宿主侧逐字引用核对，专家答案仅导师可见且不写入学习证据。
  Teach-back apprentice (M2 `learn_apprentice`): add read-only `learn_apprentice` tool, in-chat apprentice attempt card and Notes-page "Teach apprentice" button; route audits by course domain (note-aware expert for procedural/conceptual; parallel blind expert with `must`/`consider` tiers for interpretive/craft) plus host-side verbatim quote verification, keeping expert answers tutor-only and never recording learning evidence.

## 0.4.0-alpha.9

- 在严格保持 `learn-tutor` 预设隔离与纯插件形态前提下接入 DSH `0.3.0-rc.1` 对话流：新增 `/review` 零 token 到期复习摘要命令（配合 `command/executed` 校验当前挂载会话后打开右侧学习栏）、导师会话专属划词「划词深究」与右侧文档预览「导师精读」（填入输入框后给出清晰确认吐司）。
  Integrate into the DSH `0.3.0-rc.1` conversation flow while strictly preserving `learn-tutor` preset scoping and plugin-only boundaries: add zero-token `/review` due-review summary command (opening the Learning sidebar only when the active mounted session matches), tutor-only chat selection "Probe" and document preview "Study" actions with composer-insertion feedback toasts.
- 升级向 Notes/Todos 的跨插件移交：按 Todos `/identity` 能力协商携带可编辑轮换的幂等 `requestId`、使用相对 `document.baseURI` 路径、补齐跨页打开吐司与 Notes `corilo-notes:open` 深链联动。
  Upgrade cross-plugin handoffs to Notes and Todos with capability-negotiated rotating `requestId`s, `document.baseURI`-relative endpoints, cross-page open toasts and `corilo-notes:open` deep-linking.

## 0.4.0-alpha.8

- 接入共享 `design/shadcn-dsh.css` 令牌层，统一右侧学习面板 44px 分段顶栏、续学卡片、路线时间线、视觉对照卡与 Radio Card 交互练习题卡至 DeepSeek Harness `--dsw-*` 亮/暗双色规范，并修正暗色选项徽标对比度及窄屏 44px 触控热区。
  Adopt the shared `design/shadcn-dsh.css` token layer mapped 1:1 to DeepSeek Harness `--dsw-*` light/dark tokens across the 44px segmented learning header, resume card, roadmap timeline, visual comparison cards and Radio Card practice prompts, while fixing dark-mode option badge contrast and 44px narrow/touch controls.

## 0.4.0-alpha.7

- 右侧栏导览中的「学习」入口改为按会话预设过滤，仅在使用导师预设（`learn-tutor`）的对话中显示，普通对话与 SuperAgent 主会话中自动隐藏。
  Scope the right-sidebar Learning guide entry to `learn-tutor` preset sessions so it no longer appears in ordinary or SuperAgent conversations.

## 0.4.0-alpha.6

- 界面以黑白灰为主，淡蓝色强调选中项和进度。减少重复的分隔线与底色，保留清晰的键盘焦点。
  Use monochrome surfaces and actions with light blue highlights for selection and progress. Reduce dividers and keep keyboard focus visible.
- 单选、多选和自由作答支持提示、跳过与直接讲解。题卡不可用时转到 DSH 原生提问面板。反馈绑定实际回答，翻卡、自评和选择操作不直接写入学习进度。
  Ask one question in chat with choices, free text, hints, skip and explanation controls. Fall back to DSH native questions when needed. Feedback uses the actual response. Flipping, self-rating and choosing an option do not write progress.
- 支持翻卡回想、先猜再看概念关系和逐步推演。续学卡突出下一步，路线区分自评与已证实表现，转存前可以取消并保留草稿。
  Add recall cards, predictions and stepwise simulations. Highlight the next action, separate self-ratings from verified progress and preserve drafts when cancelling a preview.

## 0.4.0-alpha.5

- 在续学卡片确认下一步后，可安排全天待办或放入收集箱。预览当前知识点的已存笔记后，可在 Notes 里新建 Markdown 副本。两项操作都需要相应插件。
  Schedule the next step from the resume card or add it to the inbox. Preview a saved point and create a Markdown copy in Notes. Each action requires its destination plugin.

## 0.4.0-alpha.4

- Corilo 新实例把主题索引和各主题的学习记录放到 `data/learning/`。会话工作目录和教材路径保持不变。独立安装沿用原路径。
  New Corilo instances store the topic registry and per-topic records under `data/learning/`. Session working directories, materials and standalone storage keep their existing paths.

## 0.4.0-alpha.3

- 导师改写路线、状态、验收标准或已有笔记前校验版本。恢复旧节点要明确指定原节点。任务或标准变更后重新验收。
  The tutor checks revisions before replacing a route, changing status or criteria, or editing existing notes. Restoring a removed point requires an explicit choice. Changed tasks and criteria require fresh assessment.
- 异步复核会核对最新学习目标与自评。可见记录之外另存有上限的请求摘要，减少重复计分。
  Delayed reviews recheck the target and self-assessment. A bounded set of request hashes protects against retries after an observation leaves visible history.
- 关闭学习标签后，同一页面、同一导师会话可以找回草稿和已查看线索的状态。重开时检查版本冲突。
  Reopening the learning tab in the same page and tutor session restores drafts and hint usage and checks for conflicts.
- 进度查询跳过笔记正文与历史证据。主会话优先提示到期复习，单独保留续学位置。
  Progress reads omit notebook bodies and evidence history. The Main Session prioritizes due reviews and keeps the bookmark separate.

## 0.4.0-alpha.2

- 学习记录只使用 SQLite。旧 JSON／JSONL 工作区须先显式迁移。
  The plugin and evaluator require SQLite. Migrate JSON/JSONL learner records explicitly before use.
- 停服并备份后，运行 `corilo-learn-store migrate --workspace DIR` 预览，核对后追加 `--apply`。
  Stop the service, back up and preview with `corilo-learn-store migrate --workspace DIR`. Append `--apply` to migrate.

## 0.4.0-alpha.1

本地构建适配 DSH `0.3.0-rc.1` 和 Node.js `^24.22.3 || >=26.13.1`。

- 单一 `learn-tutor` 预设提供 8 个学习工具。对话支持状态演示和多列比较。右侧「路线」提供续学入口，「笔记」支持按节点编辑、查阅旧档案和导出 Markdown。
- 导师报告实作、帮助与回忆情况。自评和完整示范不增加独立验证，真实迁移或符合间隔要求的独立回访可证实能力。第一张复习卡可能启动 DSH 每日提醒。
- 继续读取 v0.3 SQLite 和 JSON／JSONL 工作区，启动不迁移。升级前备份并在副本验证。停用旧题卡、考官、校验员和独立设置页。
- 沙箱执行依赖宿主后端。可选 Gemini Decisions 默认关闭，导入的仓库块另需单独开启。本次验证未连接真实 Gemini。

Local build for DSH `0.3.0-rc.1` and Node.js `^24.22.3 || >=26.13.1`.

- One `learn-tutor` preset offers eight learning tools, inline simulations and comparisons. The Map resumes an unfinished task. Notes supports editing, the read-only archive and Markdown export.
- Progress uses tutor reports of work, assistance and recall. Self-ratings and demonstrations cannot verify independence. Independent transfer or a sufficiently spaced independent return can. The first review card may start a daily DSH reminder.
- Existing v0.3 SQLite and JSON/JSONL workspaces remain readable without startup migration. Back up and check a copy before upgrading. Retired the question cards, examiner, checker and separate settings page.
- Shell practice needs a working host sandbox. Optional Gemini Decisions is off by default and requires separate consent for imported repository blocks. Live Gemini behavior remains unverified.

## 0.3.0-beta.4.2

- 练习页用全宽标题和横线答题区。宽屏下两个选项并排，窄屏逐行显示。选中后同时显示勾选标记和颜色变化。
- 交卷后分行显示问题和回答，保留多行原文。学习路线对齐章节、知识点和复习状态，设置开关靠右对齐。沿用 DSH 0.2.2-rc.5、学习记录和判题规则。

The exercise panel uses full-width headings and a ruled writing area. Two choices appear side by side when space permits, with a check mark on the selection. Answer review pairs prompts with multiline responses. The learning route aligns topic markers and review status, and settings use a shared switch column. Existing records and grading rules carry over on DSH 0.2.2-rc.5.

## 0.3.0-beta.4.1

- 练习面板顶部只留一行。点当前视图名切换路线、我的理解和设置。填写完整后才显示可选的把握度。交卷后保留回答与判定，展开「查看原题」回看题面。
- 闪卡先显示回忆内容，翻面前的自评可展开。例子、历史、进度与重赛对照按需查看。没有到期复习时，输入框下不再常驻进度。
- 手机扩大触控区域，宽屏限制正文行长。继续使用 DSH 0.2.2-rc.5，沿用已有学习记录、评分规则与 Decision 配置，无需迁移。

Open the current section name to switch views. Optional confidence appears when an answer is complete. Submitted answers retain the verdict and offer a collapsed question. Flashcard ratings, history, progress and retry comparisons open on demand. The composer only shows a review action when due. Larger touch targets and a capped reading width adapt to phone and desktop layouts. Existing records, grading rules and Decision preferences carry over on DSH 0.2.2-rc.5.

## 0.3.0-beta.4

- 正式题可一次委托独立考官出题并展示。单独出题时显示后直接等作答。快判只扫描一次会话历史，证据或置信度不足仍交考官。
- 精简教学指令与练习导航，次要操作折叠。切题、提交后可恢复暂存的聊天草稿，刷新页面会清除暂存。
- 评测记录首题和反馈延迟分布。新增离线统计，分开看首次迁移、独立迁移与七天后复测。兼容原题卡、旧学习记录和 DSH 0.2.2-rc.5，无需迁移。

A single tutor call can now request and display an independent examiner’s question. Standalone questions yield immediately to the learner. Grading reads history in one pass and keeps the existing evidence checks and optional Decision thresholds. Shorter teaching instructions and a quieter practice panel keep the current action visible. Stashed chat drafts survive card changes until reload. Evaluation adds latency percentiles and offline transfer and seven-day retest reports. Existing cards and records work on DSH 0.2.2-rc.5 without migration.

## 0.3.0-beta.3

- 学习路线可选填终局任务和验收标准。锁定后可请求新情境，逐项核对，课程进度不会自动转为终局成绩。
- 点路线中的知识点可查看误区账本和最近重试，复制 Markdown 时一并导出。公开规律和反例来自原判题，缺失部分不补写。
- 热身只从已到期的项目中推荐一道，优先复查高把握度错答、反复答错、辅助后答对和迁移不稳的项目。
- SQL 微实验可切换付费人数和已付订单，用重复付款、取消和游客订单检验查询。两项练习均不计分。
- DSH 0.2.2-rc.5. Optional final tasks, evidence-backed corrections, due-only warm-ups and a second SQL counting task. No database migration, extra model round trip or change to FSRS due dates. Shared Gemini Decisions remains optional.

## 0.3.0-beta.2

- 考官出题后可用一次性引用展示原题，判题时只传题卡 ID，省去重复生成题面与交互代码。保留完整文字题和旧卡片。
- 学习设置新增「仅加速判题」。DSH 提供共享 Gemini Decisions 时，一次请求核对高置信正确作答，疑难题交给独立考官。超时或限流后短暂停用，停止作答时取消请求。
- 当前练习直接显示已保存的判定。题卡复用 OpenUI 流式解析器，移除通用渲染依赖。编辑理解时会撤销旧检查。
- Requires DSH 0.2.2-rc.5. Optional fast grading needs a host-provided `geminiDecisions` service. The learner database, mastery criteria and FSRS schedule are unchanged.

## 0.3.0-beta.1

- 在对话中运行付费人数 SQL 微实验。只查合成订单，可反复修改和运行。点击「发给导师」才把卡内修改发送到会话，实验不计分。
- 「我的理解」对照原答和最近重试，支持换题复查。导出时隐藏考官答案和私有诊断。
- 默认题型围绕判断、找错、迁移和简短说明，保留原题卡兼容。教材检索在进程内复用词频，材料变化后重建。
- Requires DSH 0.2.2-rc.5. Try the read-only SQL lab, compare attempts and request a fresh question. No change to mastery thresholds, FSRS schedules or learner storage.

## 0.3.0-alpha.1

- 一次性提问可直接答。持续学习按目标组织，三份技能分别负责开始、练习和验证复习。预先声明的应用任务可凭本人做法进入新题验证。
- 区分提示、直接讲与等待。按同一会话的真实事件核验作答，揭晓后原题退出判分，练习与闪卡均可跳过自评。
- 「我的理解」和 Markdown 笔记增加错题回看。带辅助重赛不结束复查，可选一道到期热身。保持 SQLite 结构、掌握门槛和 FSRS 排期。
- Requires DSH 0.2.2-rc.5. Help-aware grading, optional self-ratings, retry history and a single optional warm-up. No automatic migration.

## 0.2.0

- 新增持久学习主题和原笔记工作区登记。导师会话可以继续或在同一工作区重开，保留课程、材料和验证证据。
- 提供只读进度摘要，并支持按明确请求原地迁移每日提醒，保留暂停和删除状态。

## 0.1.9

- 决策加速改用 DSH 共享的 `geminiDecisions` 服务（可选注入），移除 API Key 输入、`settings/key` 与环境变量读取；其余设置项（开关、阈值、练习界面、全局/对话级）保留。旧 `preferences.json` 中的 `endpoint`/`model` 仍可读取但不再使用。

## 0.1.8

- Shows Decisions API error details during connection testing and distinguishes network failures and timeouts.

## 0.1.7

- Adds installation-wide Learn Agent settings, workspace overrides and reset to global defaults. Global preferences respect DSH_HOME and LEARN_ANYTHING_HOME. Fixes global settings layout and serializes preference writes.

## 0.1.6

- 侧边栏入口改名为 Learn Agent，设置改为全局（`~/.dsh/corilo-learn-anything/preferences.json`，可用 `LEARN_ANYTHING_HOME` 覆盖），不再选择对话；按对话的设置在学习面板“设置”中配置，可恢复为全局。已有 `.learn/preferences.json` 作为对话级覆盖继续生效。

- Learning settings accepts a password-style API key input and stores it through DSH credentials. Subsequent decisions resolve the current credential on every operation; only presence and writability return to the browser.

- Adds a global Learning settings sidebar entry with a session selector. Settings continue to use the selected tutor session’s workspace.

## 0.1.5

- 四阶段学习工作区与交互减摩擦：学习侧栏分为「练习 / 我的理解 / 路线 / 设置」四阶段，冷启动未建课时也能进入设置与靶图/路线视图；输入框有草稿时支持题卡「暂存草稿 / 恢复原草稿」，确认锁定路线或保存笔记后可一键续接对话；热身练习隐藏把握度与难度条，验证题辅助按钮收束为「卡住了？」抽屉；靶图编辑器新增按模型类型的规律脚手架与即时陈述体检。
  Four-stage workspace and friction reduction: splits the learning sidebar into Practice, My Understanding, Route, and Settings with cold-start access before a course exists; adds in-card composer draft stash/restore (`暂存草稿` / `恢复原草稿`), one-click continuation after locking a route or saving notes, visual separation for ungraded practice probes, a collapsed "Stuck?" help drawer, rule-writing scaffolds, and instant statement health checks.

- 可选决策模型加速（`gemini-decision-1`）：仅通过宿主环境变量 `LEARN_DECISION_API_KEY` 或 `GEMINI_API_KEY` 启用，工作区 `.learn/preferences.json` 只保存非敏感偏好，永不存储或回传密钥；支持规律体检、教材 BM25 检后重排、高置信「全对且讲清规律」快速判题通道（错题、部分正确或未讲清规律一律升级 Examiner 深入批改）以及会话预出题池复用；未配置或超时时静默回退现有流程。
  Optional Decision API acceleration (`gemini-decision-1`): configured exclusively via host env vars (`LEARN_DECISION_API_KEY` or `GEMINI_API_KEY`) while `.learn/preferences.json` stores non-secret preferences only; powers statement health checks, BM25 material reranking, high-confidence correct-and-explained fast grading (escalating wrong, partial, or unexplained answers to the Examiner), and session pre-generation pools, falling back silently when unconfigured or timed out.

- 记忆保鲜图与知识沉淀：基于 FSRS 到期天数在学习路线显示保鲜徽章（「记忆稳定 / 快淡忘 / 待保鲜」）及一键「30秒快检」；「我的理解」展示规则演进历史时间轴（`理解演进`），并支持一键生成/复制 Markdown 知识卡（通过鉴权路由 `POST /api/learn-anything/target/export` 生成，不包含参考答案 `model.reference`）。
  Memory freshness and knowledge export: surfaces FSRS freshness badges (`记忆稳定` / `快淡忘` / `待保鲜`) and a 1-click 30s quick-review trigger on the route card, displays the statement evolution timeline in My Understanding, and exports a Markdown knowledge card via `POST /api/learn-anything/target/export` without exposing `model.reference`.

- 兼容性：继续固定兼容 DSH `0.2.2-rc.5` 与 Node.js ≥24.9.0；SQLite / 旧版 JSON 数据格式与正式判题防伪边界保持不变，现有实例无需迁移。
  Compatibility: stays pinned to DSH `0.2.2-rc.5` and Node.js ≥24.9.0; SQLite and legacy JSON formats and formal grading anti-forgery guards are unchanged, with no migration required.

## 0.1.4

- 采用 Forest 视觉语言，统一学习概览、路线、互动题、闪卡和判题反馈的样式，跟随 DSH 明暗设置。独立演示加载英文文案后即时刷新。学习数据格式和正式判题规则保持兼容。
  Adopts the Forest visual language for the learning overview, routes, exercises, flashcards, and grading feedback. The theme follows DSH, and standalone demos update when English copy loads. Learning data formats and formal grading rules remain compatible.

## 0.1.3

- 修复学习路线等卡片在回复与题卡同一步时显示为点不动的「学习路线」链接：与提问、题卡或闪卡同一步的回复也会显示卡片；无法显示的卡片引用只保留标题文字。
  Fixed route and other cards appearing as an unclickable "Learning route" link when the reply shared a step with a quiz: replies beside a question, quiz or flashcard now render cards, and any reference that cannot become a card stays as plain title text.

- 英文界面补全：「我的理解」卡、进度卡、分层示意和重试提示里写死的中文改为随界面语言切换；新增测试保证宿主写进判题卡的每句话都有英文。
  English UI completed: hard-coded Chinese in the My understanding card, progress card, layer diagram and retry note now follows the UI language; a test ensures every sentence the Host writes into feedback cards has an English entry.

- 客户端瘦身：英文文案改由宿主按需提供（`GET /api/learn-anything/locale/en`），不再打进客户端包，产物约小 1.5 万字节，体积上限仍为 220k 字符。
  Smaller client: the English copy is served by the Host on demand (`GET /api/learn-anything/locale/en`) instead of being bundled, saving about 15 KB; the size guard stays at 220k characters.

- 进入验证前必须有用户亲手写的规律：`kp_set_phase` 拒绝在模型还没有用户表述时切到 `verify`，正式题因此不会在学习者总结之前出现。
  Verification needs the learner's own rule first: `kp_set_phase` refuses to move a model to `verify` until it has a statement written by the learner, so formal questions cannot come before the learner has summarised.

- 卡片引用只在产生它的回合有效；导师提示说明要再展示前面回合的卡片时须重新调用工具。
  Card references are valid only in the turn that produced them; the tutor prompt says to call the tool again to show an earlier card.

## 0.1.2

- 改为固定兼容 DSH 0.2.2-rc.5（Node.js ≥24.9.0 不变）。rc.3→rc.5 的宿主改动集中在网页搜索、DeepSeek 模型接入和新增的内容拒绝错误码，本包用到的接口未变；锁文件只更新 DSH 包。在 rc.5 上不再因版本要求被宿主拒绝。数据格式不变，无需迁移；rc.3 实例请继续使用上一版本。
  Now pinned to DSH 0.2.2-rc.5 (Node.js ≥24.9.0 unchanged). Host changes from rc.3 to rc.5 are in web search, DeepSeek model access and a new content-refused error code; the interfaces this package uses are unchanged, and the lockfile only updates DSH packages. The host no longer rejects it on rc.5. Data formats are unchanged, so no migration; rc.3 instances should stay on the previous version.

## 0.1.1

- 更快入门：目标接入只问学什么、为什么学；大纲先出骨架（章节加前两个知识点），确认一次即开始；联网调研改为可选；第一个知识点用一张理解练习题卡摸底，不计掌握度。写规律首选在「我的理解」卡里点「编辑我的理解」直接写，不再因逐字不符被拒；不代写规则不变。
  Faster start: intake asks only what to learn and why; the outline starts as a skeleton (chapters plus the first two knowledge points) confirmed once; web research is optional; the first knowledge point opens with one ungraded understanding-practice probe card. Writing the rule is editor-first via "Edit my understanding" on the My understanding card, so near-miss wording is no longer rejected; the no-ghostwriting rule is unchanged.

- 更短等待：判题卡片在 `verification_record` 返回后立即显示；`examiner` 与 `verification_record` 可同一步并行，导师在判题的同时预出下一题，答错或难度变化时丢弃。判分证据链不变。
  Shorter waits: the grading card shows as soon as `verification_record` returns; `examiner` and `verification_record` can run in the same step so the next question is pre-generated during grading and discarded after a wrong answer or difficulty change. The grading evidence chain is unchanged.

- 答错更温和：验证中答错先留在验证阶段，用一个反例或追问后降一级继续；同一归因（都没有归因也算）连续两次答错、「稳」却答错，或在验证练习之外答错才回到评估学况。熟练门槛不变。
  Gentler wrong answers: a wrong answer in verification stays there with one counterexample or follow-up at a lower difficulty; only two consecutive wrong answers with the same attribution (including none), a confident wrong answer, or one outside a verification run return to assess. The mastery gate is unchanged.

- 学习概览：右侧「学习」工作区常驻概览（目标与进度、当前知识点与步骤、离下一级还差什么、今日复习一键开始），练习时在题卡上方显示可展开的一行。统计投影新增可选字段，旧会话无需迁移。
  Learning overview: the Learning workspace keeps an overview (goal and progress, current knowledge point and step, what is left, today's reviews with one-click start), shown as an expandable line above exercises. The stats projection gains optional fields; older sessions need no migration.

- 界面改用日常说法：「靶图」改为「我的理解」，「上层/下层」改为「规律/例子」，阶段、错因、题型和难度（「难度 N/5」）同步改写；判题反馈卡补全英文。内部数据格式保持兼容。客户端体积上限由 200k 调整为 220k 字符。
  Plain-language interface: "target map" becomes "My understanding", upper/lower layer becomes Rule/Example, and phase, cause, question-type and difficulty ("Difficulty N/5") wording is simplified; the grading card is fully localized in English. The internal data format remains compatible. The client bundle size guard rises from 200k to 220k characters.

- 评测脚本：`eval/run.mjs --help` 不再崩溃；`question-latency --prompt baseline` 缺少基线文件时提前给出说明。
  Eval scripts: `eval/run.mjs --help` no longer crashes; `question-latency --prompt baseline` explains early when the baseline file is missing.

- 恢复应用增加跨进程互斥与取得锁后的重验，进程中断后可重试；提醒按工作区真实路径去重，覆盖软链接别名。
  Recovery apply gains cross-process exclusion and locked revalidation with retry after process exit; reminders deduplicate by physical workspace path, including symlink aliases.

- 修复初始化恢复遮蔽后来恢复的 JSON、多导师会话重复创建提醒，以及导出成功前未同步目录的问题；增加恢复文件保留、真实调度去重和目录同步失败回归。
  Reject initialization recovery that would shadow restored JSON, deduplicate reminders across tutor instances in one host, and persist export directories before acknowledging success; add preservation, native-scheduler and directory-sync failure regressions.

- 合并前审查补强出题来源、跨轮教学证据和原话语义保护，修复例子元数据丢失、跨会话编辑与演示切换崩溃；新增真实 DSH Web 模拟模型完整流程回归。
  Pre-merge review strengthens card provenance, earlier teaching evidence and learner-word semantics, fixes example metadata loss, cross-session editing and demo replacement crashes, and adds a native DSH Web full-flow regression with a mock model.

- 靶图和规划路线可直接编辑，保存使用宿主鉴权、版本检查和草稿保护；编辑不授予正式成绩。
  Target maps and planning outlines support direct editing with host authentication, revision checks and draft retention; edits do not grant grades.
- 中文分词及 BM25 检索，带行号的仓库声明索引，无凭据 HTTPS Git 浅克隆与 commit 来源。
  Chinese segmentation/BM25 retrieval, line-linked repository declarations, and credential-free HTTPS Git snapshots with commit provenance.
- 判题上下文按知识点收敛，保留精确重复检查；改善原话校验，新增概念对比卡、旧例复盘和参数化演示。
  Knowledge-point-scoped examiner context retains exact replay checks; improved learner-word validation, concept comparison cards, old-example practice and configurable demos.
- 新空学习工作区使用 Node 内置 SQLite，学习记录、掌握度与复习排期共享事务；教材仍为文件。旧 JSON／JSONL 保持兼容，仅通过显式迁移转换，保留备份和原记录；首次建库与迁移中断均需显式恢复，不自动升级。
  New empty learner workspaces use built-in Node SQLite, with transactions covering learner records, mastery and review scheduling; materials remain files. Legacy JSON/JSONL remains compatible and converts only through explicit migration, preserving backups and original records. Interrupted initialization/migration requires explicit recovery, without automatic schema upgrades.

- 界面控件支持 DSH 中英文热切换，补齐英文安装文档；题目、教学材料、提示词与作答协议不变。
  UI controls follow live DSH Chinese/English switching and installation docs gain English coverage; questions, teaching materials, prompts, and answer protocols remain unchanged.

## 0.1.0

- 作为 Corilo 大仓中的独立学习导师插件维护与分发，保留独立依赖锁。
  Maintained and distributed as an independent learning-tutor plugin in the Corilo monorepo, retaining its own dependency lock.
- 提供课程规划、诊断、互动题卡、考官核验、学习进度和间隔复习。
  Provides course planning, diagnosis, interactive question cards, examiner verification, progress tracking, and spaced review.
- 仅支持安装到已有 DSH；移除独立启动器和专用 profile 初始化，不改变宿主默认预设、日志或工作区。
  Installs only into existing DSH; removes the standalone launcher and dedicated profile initialization without changing host defaults, logs, or workspaces.
- 学习记录继续保存在会话工作区 `.learn/`，不迁移或清理已有数据。
  Learning records remain in the session workspace’s `.learn/` directory; existing data is neither migrated nor deleted.
- 当前构建固定兼容 DSH 0.2.2-rc.3，Node.js ≥24.9.0。尚未发布 npm，市场索引不能代替已发布包；当前使用本地 tgz 安装。
  The current build is pinned to DSH 0.2.2-rc.3 and Node.js ≥24.9.0. Not published to npm; a market index does not substitute for a published package. Install the local tgz for now.
