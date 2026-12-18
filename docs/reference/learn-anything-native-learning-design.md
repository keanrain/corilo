# Learn Anything × DSH 原生能力：学习体验设计

**简体中文** | [English](learn-anything-native-learning-design.en.md)

> [!NOTE]
> 状态：**已在源代码实现，并在真实 DSH `0.3.0-rc.1` Web + Chromium（合成数据与 loopback 模拟模型）中逐项验证 F1–F6**。下文结合对本地 DSH `0.3.0-rc.1` 包源码与类型声明的审计，记录 F1–F6 的真实落地方案；验证命令与证据类型见 [交接与验证记录](../HANDOFF.md)。尚未经过真实模型、实体手机与远端部署验证。

本文以 [教学与学习科学参考清单](learn-anything-pedagogy-references.md)（下文 `#n` 指清单中的排序号）和 [教学心法提示词](../../packages/learn-anything/prompts/pedagogy.md) 中“铺 / 起 / 试 / 破 / 收 / 转 / 合”的节奏为依据，设计 Learn Anything 如何借助 DSH 原生能力改善学习体验。当前交付范围仍以 [产品范围](../PRODUCT.md)、[技术设计](../TECHNICAL_DESIGN.md) 和 [交互设计](../DESIGN.md) 为准。

## 设计底线

- **证据模型不放宽**：`capability` / `evidence` / `recall` / `statusSource` 四维解耦；`已证实` 仍需独立或迁移证据。卡片、面板、侧栏阅读、阶段目标栏都不产生掌握证据。
- **复用宿主**：不新建 Agent 循环、模型管理、权限或调度设施；保持插件形态，不改宿主默认 preset、日志和 CSP。
- **学习主题集成边界不变**：只有已授权、已绑定的 SuperAgent 主会话能用学习主题集成。
- **能力缺失时降级**：每个原生能力都先检测再启用；不可用时退回现有体验，不报错、不阻塞学习。
- **不做语音**：语音输入、口述讲解和朗读不在本设计范围内。

## 一、对照参考清单的诊断

| 参考依据 | 应有体验 | 原有差距 |
|---|---|---|
| #7 ICAP（Interactive > Constructive > Active > Passive） | 学习者主要在“建构 / 互动”层：自己解释、动手做 | 主要还是点选题卡（Active）；自己解释和动手的入口不够顺手 |
| #3 心流 + #10 蔡格尼克效应 / Tiny Habits | 目标清楚、下一步顺手、离开后容易重新开始 | 下一步主要靠导师一句话；离开后只有打开路线时才看到 `resume` |
| #20 如何阅读一本书 + #5 认知负荷（注意力分散效应） | 原文和讲解放在一起，对照着读 | 引用已显示为《标题》· 小节，但点不了，要自己去找原文 |
| #11 嵌入式形成性评估 | 证据从真实动作里静默采集 | 分不清“学习者自己敲的”和“导师代跑的”，只能靠导师在 `summary` 里自述 |
| #4 间隔效应 + #25 Small Teaching | 到期保鲜：入口很轻、30 秒、不打断 | 只能靠 `remind` 定时提醒或主动 `/review`，平时没有轻入口 |

## 二、原生能力映射到学习节奏

```mermaid
flowchart LR
  A["进入 / 回来<br/>会话面板学习岛"] --> B["铺：讲解<br/>侧栏原文对读"]
  B --> C["起 / 试：动手<br/>learn_visual · 终端面板"]
  C --> D["破 / 收：用自己的话讲出来<br/>reflection"]
  D --> E["转：下一步<br/>操作卡片"]
  E --> B
  E --> F["合：暂停<br/>resume · schedule · 学习岛"]
  F --> A
```

## 三、功能实现设计（按 DSH `0.3.0-rc.1` 审计校准）

### F1 原文对读（P0）

- **依据**：#20 分析阅读；#5 注意力分散效应；#19 信号原则。
- **原生能力**：`tab.actions.openResource(address, { params: { line } })` 或 `ctx.sidebarRight.openResourceIn(sessionId, address, { params: { line } })`，地址按 `@deepseek-ai/dsh-util-workspace-path` 的 `fileAddressFor` 格式构造。
- **实现**：
  - `ingest.js` 在 `persistMaterial` 时生成 `.learn/materials/<id>/reader.txt`，并在 `meta.blocks` 记录每块 1 起算行号 `readerLine`；
  - 对旧材料提供需鉴权的 `POST /api/learn-anything/material/prepare-reader`（仅 `learn-tutor` 会话可用，走工作区写锁与软/硬链接校验）按需补齐 `reader.txt`，保持所有读快照纯只读；
  - `material_read` 的工具结果附带 `learnSources` 元数据，聊天流、活笔记与路线资源里的标签均可点击并在右侧栏纯文本预览中定位高亮；不可用时退回普通引用标签。
- **证据**：只是阅读辅助，不产生任何证据。

### F2 “下一步”操作卡片（P0）

- **依据**：#3 心流（目标清晰）；#6 支架与撤架；#10 低摩擦。
- **原生能力**：Host 平面单例 `ctx.actionCards`（在 [ui.js](../../packages/learn-anything/src/host/ui.js) 注册种类 `learn_next`），客户端通过 `@deepseek-ai/dsh-client-ui-action-cards` 注册正文渲染，宿主在预设支持时亦可挂载 `actionCards.skillProvider`。
- **实测机制校准**：审计 `dsh-action-cards` 源码确认，点击卡片操作只记录 `action-cards/decision` 事件并在**下一次** `agent/pre-step` 通知模型，**不会自动发起新一轮**。因此在卡片正文确认 `act('choose', ...)` 落定后，客户端检查输入框无草稿/附件时调用 scoped `conversation.send(prompt)` 续轮；有草稿则保持原草稿并提示先处理草稿。
- **约束**：Host `act` 校验会话必须为活跃非子代理 `learn-tutor`；本轮有待作答的 `learn_question` 时不出卡片（由提示词与按需技能约束，代码不做硬拦截；`learn_question` 本身会阻塞回合直到作答，重叠只在中断等异常回合出现）；点击卡片不写掌握/复习进度、不算证据。

### F3 会话面板“学习岛”（P0）

- **依据**：#10 蔡格尼克效应（未完成的事更容易被记住）+ 低摩擦重新开始；#25 极简到期保鲜入口；#4 间隔效应。
- **原生能力**：`@deepseek-ai/dsh-client-ui-session-panel` 的 `sessionPanelActivities`（启用原生 `uncounted: true`），配合 `conversation.session.panel.activity.icon` 与 `activity.item.actions`。
- **约束**：
  - 按 `isTutorSessionId` 严格限定仅在 `learn-tutor` 会话生成条目，非导师会话一律返回空数组且不请求学习接口；
  - **严禁泄露 `resume.openQuestion` 隐藏线索**；
  - 有到期项时仅显示“有内容可以保鲜”和 `30 秒回访` 动作，**不显示到期数量、考点、节点名或答案**。

### F4 动手终端（P1）

- **依据**：#9 Papert 建构主义；#2 刻意练习；#16 直接练习。
- **原生能力**：DSH 默认 Web 组合内置 `ctx.terminalController` 与侧栏 `terminal` 标签页，通过 `controller.list()` 的 `control: 'user' | 'agent'` 区分学习者亲自控制与 Agent 控制的终端。
- **实现**：仅在 `tools` 与 `terminalController` 同时存在时动态注册只读工具 `learn_terminal_list` 与 `learn_terminal_read`，拒绝子代理与 `control !== 'user'` 的终端，并将输出标记为不可信纯数据（`operator=learner`）；学习面板工具栏在检测到 `terminal` 标签类型时提供快捷打开按钮。

### F5 长材料预读（P1）

- **依据**：#20 检视阅读；#5 先搭框架再填细节。
- **原生能力**：`ctx.subagents`（`spawn` 提供方）的受管子代理调用，要求调用 `structured_output`。
- **实测机制校准**：`dsh-subagent` 以 `parentDepth + 1`（根会话为 `1`）校验 `maxDepth`，因此在调用 `startActivation` 时传 `maxDepth: Math.max(1, parentDepth + 1)`、不写死 `agentPreset`、只在受控文本范围（`<= 18,000` 字符目录+抽样）内分析，并在 `finally` 中始终调用 `activation.dispose()`；对子代理返回的块引用按 `meta.blocks` 严格过滤，不可用或超时时自动降级为确定性目录分阶段草稿。输出附带强制提醒：**讲解或引用前仍必须调用 `material_read` 读原文**。
- **已知限制**：DSH `0.3.0-rc.1` 的 `startActivation` 没有按工具裁剪子代理能力的选项，子代理沿用导师预设与当前权限预设（不会越权，但 shell/文件写入等工具仅靠提示词约束为“只读”）；本地子代理总会进入父会话目录，预读摘录（`<= 18,000` 字符）会保留在该子会话中。

### F6 阶段目标栏（P2，审计后改用公开 `input.dock` 插槽）

- **依据**：#1 逆向设计（仅挂当前滚动阶段目标）；#3 自主感。
- **审计结论（重要）**：查阅 `dsh-goal`、`dsh-goal-round-driver` 与 `dsh-client-ui-goal` 源码后确认，`dsh-goal` 的 `create`/`resume` 会始终把目标置为 `armed`，而 Host 平面的 `goal-round-driver` 会在空闲时自动排入 `<goal_round>` 催促 Agent 推进回合，并在被拒时阻塞目标，**不存在纯展示模式**。因此按本设计“确认能关掉自动推进之前不接入 `ctx.goals`”的底线，不调用也不写入 `ctx.goals`。
- **实现**：在 `computeLearnStats` / `learn-anything/stats` 投影增加当前章节摘要 `stats.stage`，并在公开列表插槽 `conversation.input.dock`（`order: 12`）挂载导师会话限定的 `StageGoalDock`，沿用 DSH `GoalBar` 视觉变量展示当前阶段标题与已证实进度，可点击跳转路线或本地收起，零自动推进、零写库。

## 四、分期状态

| 阶段 | 内容 | 状态 |
|---|---|---|
| A | F1 原文对读、F2 下一步卡片、F3 学习岛 | 已实现代码与客户端构件 |
| B | F4 动手终端、F5 长材料预读 | 已实现代码与降级兜底 |
| C | F6 阶段目标栏（公开 `input.dock` 只读展示） | 已实现，规避 `dsh-goal` 自动推进 |

## 五、验证要求

- 包内针对性测试：能力缺失时的降级、不泄露 `resume.openQuestion`、不显示到期数量、符号链接拒绝、子代理清理与回退、不写 `ctx.goals`。
- 真实 Cordis/Harness 加载与 Playwright 浏览器流程：使用合成模型与合成凭据在 DSH `0.3.0-rc.1` Web Profile 验证无报错并逐项验证 F1–F6。
- 记录结果时区分：插件函数、真实 Cordis 工具、Harness 启动、浏览器、真实模型、实体手机；验证记录写入 [交接与验证记录](../HANDOFF.md) 并关联提交。
