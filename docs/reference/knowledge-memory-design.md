# Corilo 知识库、长期记忆与轻量决策设计决策

**简体中文** | [English](knowledge-memory-design.en.md)

本文记录 Corilo 在 DSH `0.4.0-alpha.2` 基础上，围绕**本地知识库检索、长期记忆治理、外部方案评估与轻量决策槽位**作出的架构决策（ADR），供后续开发与审查核对。相关代码变更位于 [`plugins/notes`](../../plugins/notes) 与 [`packages/superagent`](../../packages/superagent)，未引入新运行时依赖，也不改变“磁盘普通 Markdown 为真相源、复用 DSH 宿主能力、各插件独立维护锁文件与发行包”的原则。

## 背景与评估对象

近期评估了两个外部开源记忆/知识库项目，结论均为**不引入其存储/运行框架**，仅在适合 Corilo 约束处借鉴契约与设计：

| 评估对象 | 核心能力 | 为什么不直接集成 | 值得借鉴/保留的思路 |
|---|---|---|---|
| [`memvid/memvid`](https://github.com/memvid/memvid)（v2，Rust / `.mv2` 单文件） | 数据帧、内置 WAL、Tantivy 全文、HNSW 向量与时间索引打包进单一 `.mv2` 文件 | ① Tantivy 与内置回退分词偏向英文，缺原生中文分词；本地 ONNX 向量模型清单仅含英文模型；② `.mv2` 二进制容器与“普通 Markdown 可直接编辑/备份”冲突，只能作易失派生缓存；③ `@memvid/sdk` 绑定大批重型 AI/文档依赖与 ~26 MB 平台原生二进制；④ 自带模型/抽取栈与 DSH 宿主边界重叠。 | 时间线演进与可移植单文件归档：若未来有明确需求，优先使用 Node 内置 `node:sqlite` FTS5 + `Intl.Segmenter('zh-CN')` 做可重建派生索引，或用现有 `fflate` + manifest + SHA-256 导出标准归档包。 |
| [`garrytan/gbrain`](https://github.com/garrytan/gbrain)（MIT，TypeScript + PGLite / Postgres + pgvector） | Markdown + 索引同步、混合检索、单页结论+时间线、窗口化读取、来源信任分级、System One 决策槽位与纠错流程 | ① PGLite（单写锁且 JS 超时难以取消 WASM 查询）与外置 Postgres+pgvector 对个人本地插件体系过重；② 自带 OAuth MCP 网关、多人 RLS 权限、邮件/聊天连接器与 DSH 宿主职责重叠；③ 大规模 Skill 集与默认后台捕获违背低噪克制和显式授权原则。 | 单页「当前结论 + 时间线」结构、大文档窗口化/大纲读取、来源 `trust_tier` 防外部文本覆盖、按槽位控制轻量决策、纠错先溯源污染源。 |

### 来自 `gbrain` 公开负结果的实测警示

`gbrain` 在其 README 与 `docs/guides/what-youd-build.md` 中公开的基准负结果，印证了 Corilo 当前克制路线的合理性：

- **可放进窗口或中等规模语料，`grep + read` 经常不输甚至领先复杂 RAG**：BEAM-10M 长历史任务中，交互式 `grep + read` 文件代理在事件排序和摘要上明显领先；短历史直接粘贴准确率持平且成本更低；部分模型在个人笔记召回上未战胜 `grep + read`。
- **自动事实抽取边际收益有限**：在实体改名与事实变更场景下，即便启用付费向量、重排与事实抽取，仍显著落后并增加后台成本。
- **System One 决策槽位并非越多越好**：其公开评测显示 9 个候选槽位中仅 2 个（`triage` 与 `conflict`）带来稳定正收益，其余默认保持关闭。

因此 Corilo 不急于引入向量数据库、图数据库或默认开启的全自动后台抽取。

## 已采纳的架构决策（ADR）

### ADR-1：坚持普通 Markdown + 现有词法/SQLite 边界

- **决策**：Notes 继续以主机磁盘上的普通 Markdown 为唯一真相源，全文检索使用 `@vscode/ripgrep` + 流式读取；Learn Anything 继续使用 `Intl.Segmenter('zh-CN')` + BM25；Todos 与协调状态继续使用 Node 原生 `node:sqlite`。
- **后果**：零外部二进制/数据库服务运维，备份清晰可读。若未来大笔记库检索成为瓶颈，再考虑可丢弃、可重建的 `node:sqlite` FTS5 派生索引。

### ADR-2：Notes 长文档大纲与窗口化读取（`corilo_notes_read`）

- **动机**：整篇读取长笔记或长日记容易浪费上下文并增加“中段忽略”风险；`gbrain` 在冲突长文档上的按章节交付评测也验证了分段读取的价值。
- **决策**：在 [`plugins/notes/library.mjs`](../../plugins/notes/library.mjs) 新增纯函数 `splitNoteLines`、`buildNoteOutline`、`sliceNoteWindow`；扩展 [`plugins/notes/index.mjs`](../../plugins/notes/index.mjs) 的 `corilo_notes_read`：
  - `mode="full"`（未传窗口参数时的默认值）：保持原有 `{ path, text, version }` 返回结构，完全向后兼容。
  - `mode="outline"`：跳过 YAML frontmatter 与代码围栏，返回标题大纲（1-based `line` / `endLine` / `level` / `text`）、`hasTimeline` / `timelineLine`、`trustTier`、`status`、`totalLines`、`totalBytes` 与整文件 SHA-256 `version`。
  - `mode="window"`：按 `start_line`（默认 1）、`line_count`（1–1000，默认 200）和 `max_bytes`（256–262144，默认 32768，单超长行按 UTF-8 字符边界安全截断并标记 `lineClipped: true`）返回切片、`truncated`、`nextStartLine` 与整文件 SHA-256 `version`。
  - 冲突参数（如 `mode="outline"` 或 `mode="full"` 时附带 `start_line`/`line_count`/`max_bytes`）直接返回 `400`，不静默忽略。
- **安全边界**：`outline` 与 `window` 始终返回整文件 SHA-256 `version`；工具说明明确要求写回 `corilo_notes_save` 前必须先读取 `mode="full"`，禁止将窗口片段直接整篇保存覆盖原文件。

### ADR-3：来源信任分级（`trust_tier`）与单页演进时间线（`<!-- timeline -->`）

- **动机**：避免外部网页/剪藏或 Agent 整理草稿在后续会话中与用户亲笔结论混淆或静默替代；同时弥补“整篇 `supersedes` 替换”不适合持续演进主题页的缺口。
- **决策**：在 [`plugins/notes/ingestion.mjs`](../../plugins/notes/ingestion.mjs) 定义并导出：
  - `TRUST_TIERS = ['user', 'agent', 'external']` 与 `normalizeTrustTier`：`raw/` 目录无显式声明时默认视为 `external`；`stageDraft` 默认写入 `trust_tier: 'agent'`（可通过 `trust_tier` 参数显式指定并严格校验）；`promoteDraft` 支持校验并写入或保留 `trust_tier`。
  - 认知冲突雷达（`checkCognitiveConflicts`）透出 `proposedTrustTier` 与每条候选的 `candidateTrustTier`；当 `external` 或 `agent` 内容命中 `user` 正式笔记时，附加 `trustWarning`，提醒人工确认后再覆盖或替代。
  - [`plugins/notes/audit.mjs`](../../plugins/notes/audit.mjs) 的 `diagnoseLibrary` 在 `summary.trustTierCounts` 中统计 `user`、`agent`、`external`、`unspecified` 分布。
  - `TIMELINE_MARKER = '<!-- timeline -->'`、`formatTimelineEntry`、`appendTimelineEntry`：规范单页演进结构为「上半段当前结论 + `<!-- timeline -->` + `## Timeline` + 只追加 `- **YYYY-MM-DD** | 来源 — 摘要`」。该辅助函数仅作为纯函数与规范模板提供（见 [`plugins/notes/templates/AGENTS.md`](../../plugins/notes/templates/AGENTS.md)），不改写历史条目，也不新增默认工具数量。

### ADR-4：辅助决策按槽位细分开关（`decisionSlots`）

- **动机**：`useDecisions` 已统一接入宿主 `geminiDecisions`（优先）与 DSH 原生 `@deepseek-ai/dsh-auxiliary-model` + `ctx.llm` 回退，但单一总开关不利于按实测收益逐项启停。
- **决策**：保持 `useDecisions: false` 默认关闭；在其下新增可选 `decisionSlots` 配置（未指定时默认跟随总开关，保持向后兼容）：
  - **Notes**（[`plugins/notes/decision.mjs`](../../plugins/notes/decision.mjs)）：`rerank`、`conflict`。
  - **SuperAgent**（[`packages/superagent/src/host/decision-service.js`](../../packages/superagent/src/host/decision-service.js)）：`dispatchRole`、`silentTurn`、`readyAudit`、`heartbeat`。
- **边界**：`useDecisions: false` 时无条件阻断全部槽位；日志仍仅记录脱敏原因/耗时/状态码，不打印笔记正文、任务描述或私密信息。

### ADR-5：SuperAgent 纠错先溯源协议

- **动机**：用户指出事实错误时，若只追加一条新记忆，旧的错误记忆或笔记仍会在后续会话被再次注入或检索出来。
- **决策**：在 [`packages/superagent/src/host/prompts.js`](../../packages/superagent/src/host/prompts.js) 的主会话原则中加入 **Root-cause factual corrections** 纪律：遇到用户纠错（如“你说错了”“我没说过”），先排查污染源（`superagent_memory_read`、可用的 `corilo_notes_search`，还是本轮模型幻觉），再针对真实源头处理——记忆条目使用 `superagent_memory_update` 的 `mode="correct"` 或 `mode="archive"`，涉及 Notes 的改动须先经用户确认并携带版本读取后写回。

## 明确的非目标与未验证边界

- **非目标**：不引入 `.mv2`、PGLite、Postgres+pgvector、独立 OAuth MCP Server、多人 RLS 权限、邮件/IM 连接器或默认开启的自动后台记忆捕获；不在此轮修改包版本、锁文件或发布标签。
- **未验证边界**：上述改动针对 DSH `0.4.0-alpha.2` 的本地源码与自动化测试设计，不代表已通过真实线上模型下的决策槽位净收益 A/B 评测、实体手机验收或目标 NAS 部署验证；各槽位默认推荐开关需待真实语料评测后再调整。
