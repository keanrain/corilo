# Corilo 可里当前交接

更新于 2026-12-08。当前产品规则见 [业务规格](PRODUCT-SPEC.md)，启动和验证命令见 [开发指南](DEVELOPMENT.md)。版本与分发渠道见 [分发指南](RELEASING.md)。

## 学习导师 0.1.5（2026-12-08）

分支 `feat/tutor-decision-ux`。围绕学习体验减摩擦、可选 `gemini-decision-1` 决策加速与长期记忆沉淀，将 `@corilo/learn-anything` 由 `0.1.4` 升级为 `0.1.5`（继续固定 DSH `0.2.2-rc.5`）：

- 阶段一/二体验：工作区按「练习 / 我的理解 / 路线 / 设置」四阶段组织，支持无课程冷启动进设置；`QuizCard`/`Exercise` 增加「暂存草稿 / 恢复原草稿」（`canStashDraft`、`hasStashedDraft`）与精简模式状态转发；锁定路线与保存笔记后提供一键续接；区分热身练习与正式验证，收束「卡住了？」求助抽屉；靶图编辑器增加分模型句式脚手架与即时体检。
- 可选决策加速：`src/host/decision.js` 与 `src/host/settings.js` 仅通过宿主环境变量 `LEARN_DECISION_API_KEY` 或 `GEMINI_API_KEY` 激活；工作区 `.learn/preferences.json` 只保存非敏感偏好，永不写盘或回传密钥；判题快速通道严格限定 `verdict === 'correct' && explainedRule === true` 才走快速放行，错答/部分正确/未讲清一律退回 Examiner；支持 BM25 教材重排、陈述语义体检与会话预出题池；未配置或超时静默降级。
- 阶段三保鲜与沉淀：`kpFreshness` 根据 FSRS 间隔计算「记忆稳定 / 快淡忘 / 待保鲜」并在路线卡提供「30秒快检」触发；「我的理解」卡片显示规则「理解演进」时间轴，并通过鉴权只读事务路由 `POST /api/learn-anything/target/export` 一键导出 Markdown 知识卡（绝不输出 `model.reference`）。`prompts/examiner.md` 明确非 JSON 延迟追问场景禁止输出 `【判定】` / `【判定】deferred`。
- 体积与验证：客户端产物 `src/client/index.js` 压至 `219,446` 字符（低于 `220,000` 上限）。已通过 `@corilo/learn-anything` 347 项 Node 测试、`eval:mock -- --quality` 8/8、固定 DSH `0.2.2-rc.5` `test:boot`（`7 LLM requests; tutor tools 34, examiner tools 16`）、5 套模拟宿主 Chromium 回归（含新增 `stage123_browser.py`）、2 套真实 DSH Chromium 回归（`target_api_browser.py` legacy/sqlite 含 `target/export`、`target/check`、`settings/read`、`settings/save`，以及使用合成模型的 `tutor_flow_browser.py`），以及 `check:dsh`、`test:tooling` 和 `prepare:release`。真实模型抽检（客户端末轮微调前运行）：`gemini-decision-1` `correct` 样本放行、`right-choice-wrong-reason` 回退（141 ms）；`deepseek-flash`（`thinking: disabled`）8 例质量测试 6/8 通过（`unsupported-deadline` 不再输出 `【判定】deferred`，仅缺口措辞差；`right-choice-wrong-reason` 在无思考模式下偶发判为 `correct`）。
- 兼容与索引：数据格式与防伪边界不变，旧实例无需迁移；`packages/learn-anything/market/index.json` 新增 `0.1.5` 并固定到本分支发布前提交，若合入 `main` 时采用 squash/rebase 需重新指向合入提交。

## 笔记首屏加载

文件树使用目录元数据，当前笔记单独读取正文，附件在引用处加载。正文保存继续比对读取时的内容版本，移动和删除按列表或读取时的版本校验。固定 DSH 的 Chromium 回归验证了首屏请求、附件鉴权及冲突处理。250 篇合成笔记分布在 5 个目录，优化前后各冷启动 3 次，打开到首篇可见的中位数由 1.94 秒降至 0.48 秒，正文请求由 251 次降至 1 次。

## 笔记面板加载和保存提示

慢速打开时由面板显示加载提示，直到 Files.md 文件列表和初始笔记就绪。保存失败或冲突的处理操作放在编辑区下方，正常自动保存时不显示提示。使用合成资料通过笔记 76 项 Node 测试（含 restic 恢复）、固定 DSH 的 Files.md／classic／中英文浏览器回归及三套旧应用浏览器回归。

## 2026-11-27 DSH 升级到 0.2.2-rc.5

分支 `chore/dsh-rc5`。三个插件与启动器从 0.2.2-rc.3 改为固定 0.2.2-rc.5：笔记 0.10.2、待办 0.8.2、导师 0.1.2；锁文件只更新 DSH 包，数据格式不变。rc.3→rc.5 的宿主改动集中在网页搜索、DeepSeek 模型接入和新增的内容拒绝错误码，插件所用接口未变。

- 验证：`check-dsh-versions` 通过；Node 测试笔记 67（另 1 项 restic 跳过）、待办 56、导师 327、工具链 19、启动器 4 全部通过；导师 boot 与 6 套浏览器回归、笔记 3 套浏览器回归在 rc.5 上通过。待办浏览器回归本次未跑。
- 导师市场索引新增 0.1.2，`source.commit` 指向本分支的发版提交；若合并时改写提交（squash／rebase），需重新指向合并后的提交。

## 2026-11-27 Agent 外脑方向第 1 步

分支 `feat/agent-workspace`。产品方向见 [业务规格](PRODUCT-SPEC.md) 的“产品方向（2026-11-27）”：Agent 作为唯一入口，记忆放在笔记根目录的文件里，克制地主动联系。

- 已改：notes 自动把根目录注册为 DSH Workspace，`plugins/notes/templates/` 附 `AGENTS.md` 模板供审阅后复制；planner 修复（成功提示自动消失、全天开关保留日期、全天结束日期含当日、表单简化加“更多”、“新建日程”仅在今天／日历视图）；按用户要求删除 Android 工程及其两个 CI 工作流、`.gitignore` 条目，规则文档同步，移动端暂用手机浏览器打开 DSH 网页。
- 发版验证：笔记 0.10.0、待办 0.8.1 和导师 0.1.1 的安装包分别通过 68、56 和 327 项 Node 测试。使用固定 DSH 版本验证了笔记根目录登记和工具调用；真实 restic 恢复、4 项启动器测试及 3 套旧版浏览器回归均通过。
- 权限边界：`AGENTS.md` 指导 Agent 使用 `wiki/`、`收件箱/`、`journal/`，并可在 `raw/` 中新增外部资料原文副本。DSH 尚无按子目录执行的写入权限。笔记工具通过版本检查处理写入冲突。
- 审阅模板、安装固定版本的 wiki 技能并配置早晚定时任务的步骤见 [外脑试用指南](../deploy/agent-brain/README.md)。
- 待做：用 DSH 自带的预设、子 Agent、定时任务和 karpathy-llm-wiki 技能试用 1–2 周，不新增插件代码；再按是否每天打开、是否仍要重述上下文、是否漏提醒评估。暂缓：代码仓库管理、文件监听、Ticket 插件、手机 App／推送、学习插件改动。

## 学习导师 0.1.1（2026-11-19）

分支 `feat/tutor-experience` 基于 main `eb45c2d`，包含学习体验改动和 0.1.1 发版准备。

- 入门：接入只问一句，大纲骨架一次确认，联网调研可选，首个知识点用一张理解练习卡摸底；写规律首选「我的理解」卡的编辑器。
- 节奏：判题卡在工具行立即显示；`examiner` 与 `verification_record` 标为可并行，导师判题同时预出下一题。答错先留在验证阶段，同一归因（含都无归因）连续两次、「稳」却答错或验证外答错才回到评估学况。
- 概览：「学习」工作区常驻概览，练习时为可展开的一行；统计投影新增可选 `current` 字段。
- 文案：界面术语改为日常说法，判题反馈卡补全英文。
- 验证：327 项导师 Node 测试、真实 DSH 启动和 6 套 Chromium 浏览器回归均通过；涉及模型的测试使用模拟模型。三个发行包已构建并校验，笔记包通过 restic 恢复。真实模型延迟待测。客户端产物约 219k，接近新的 220k 上限。
- 兼容性：沿用 DSH 0.2.2-rc.3 和原判分证据链，旧记录无需迁移，缺少当前知识点的旧投影仍显示已有进度。「先写规律再验证」仍由提示词引导。市场索引固定到 0.1.1 源码提交，已用 DSH 安装验证。

## 笔记 0.9.0 与待办 0.8.0（2026-11-19）

分支 `feat/sidebar-notes`，基于 main `486c193`。

- todos：侧边栏布局（视图、清单及未完成计数、日历／提醒、已完成／已取消，窄屏为抽屉）；侧栏清单作为独立位置；任务视图顶部回车快速添加；新增只读 `tasks/summary`。
- notes：只用于查看和编辑笔记，隐藏收集页与侧栏收集项，去掉工作区 Agent 按钮；上游打开收集页的路径改为保持或打开笔记；默认打开上次查看或最近修改的笔记，空资料提示新建；配色与待办统一。`Chat.md` 不删除不改动；Agent 的收集工具（`corilo_notes_capture`）已移除，工具共七个。
- 数据格式、SQLite schema、权威边界与 DSH 版本不变。
- 本地应用时，补上快速添加的回执与草稿保护，并让启动器验证走保留的笔记新建接口。已通过 notes 64 项 Node（含真实 restic 恢复）、todos 45 项 Node、旧 app 三套浏览器及工具链 19 项。测试使用合成资料。

## 笔记 0.8.0 与待办 0.7.0 体验改进（2026-11-18）

分支 `feat/ux-p0-p1`，基于 main `4d0e740`。依据《笔记与日程插件体验优化方案》的 P0／P1 项；收集自动分拣（方案 P1 #6）待定，未实现。

- notes：修复图片资源被当作文本转码（`img/icon.png` 87,111 字节被发成 156,029 字节）；Files.md 界面文案运行时中文化，vendor 不改；默认打开收集页；新笔记命名为「未命名」并选中标题。
- todos：去掉每次打开的「确认时区」闸门，时区按浏览器记住；新建任务按视图预填日期／清单；提醒、定时日程起止和精确截止改为日期 + 时间控件，夏令时缺口／重叠列出带偏移的候选；提醒快捷项与已过提示；「今天」显示当天日程；周／日视图从 8:00 显示；窄屏头部紧凑。
- 数据格式、SQLite schema、存储的时刻格式、权威边界与 DSH 版本均不变；不迁移用户资料。
- 已执行：notes 64 项 Node（63 通过，1 项 restic 实测因环境无 restic 跳过）、todos 44 项 Node；notes Files.md／classic／中英切换三套浏览器；todos v1 四套与 planner 三套浏览器；旧 app 三套浏览器；工具链 19 项、启动器 4 项，均通过。图片资源与时区闸门两项回归已先在旧实现上确认失败；其余新增断言针对新控件，旧实现中没有对应元素。仅 Chromium 与合成资料，未做真机、真实模型或目标部署验收；远端 CI 未运行。

## 上一轮依赖清理

- notes 0.7.1 移除未使用的 `uuid` 开发依赖。CodeMirror 6、Lezer、DOMPurify 和 markdown-it 随客户端打包，独立生产安装无需另外安装它们。
- todos 0.6.6 将 FullCalendar 和 Luxon 留在构建阶段。上个版本已验证切换宿主面板后仍能完成保存和回执核对，并修复冲突预览乱序及已完成任务的日程关联显示。[0.6.5 发布](https://github.com/keanrain/corilo/releases/tag/packages-20261118)
- 导师 0.1.0 独立安装到已有 DSH。空学习工作区使用 SQLite，旧 JSON／JSONL 需显式迁移。迁移、导出与中断恢复见 [导师指南](../packages/learn-anything/README.md)。
- 源码新实例默认启用 notes＋todos planner v2。旧实例可继续使用原配置；启用 planner v2 需要新的空目录。三个插件使用 DSH 0.2.2-rc.3、Node.js ≥24.9.0。

## 上一轮清理的验证

- 两包独立锁合计减少 45 项生产依赖记录（notes 32 项、todos 13 项）。保留依赖的解析版本与完整性摘要一致。
- 已执行 notes 61 项和 todos 37 项 Node 测试，包含包外生产安装和真实 DSH 启动。notes 的真实 restic 恢复测试、工具链 19 项、启动器 4 项均通过。

- 真实 DSH 的 notes Files.md、classic 与语言切换，以及 todos planner／v1 浏览器回归均通过。检查了 330 个仓库内 Markdown 链接，并复核最终两份安装包的文档相对链接和归档内容。

## 历史与验收

- 文档索引提供当前入口。[文档索引](README.md)
- 历次交接保留了导师真实 DSH mock 端到端流程、SQLite 恢复、旧包生产安装、浏览器回归和发布记录。[历史交接](history/HANDOFF-through-2026-11-18.md)
- 真实模型、物理手机、目标部署及整实例恢复仍需各自的验收证据。旧阶段规划与目录见 [历史索引](history/README.md)。
