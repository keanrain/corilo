# Corilo 技术设计

**简体中文** | [English](TECHNICAL_DESIGN.en.md)

当前源码中的 Notes、Todos、SuperAgent 和 Learn Anything 均适配 DSH `0.4.1-alpha.1`。DSH 提供认证、会话、模型、工具权限和调度。四个插件各有入口、锁文件和发行包。[启动器](../launcher/corilo.mjs)为新实例组合 Notes 和 Todos，校验已知配置后委托 Harness 启动。在同一 Web profile 加载 SuperAgent 和 Learn Anything 即可使用学习主题联动。

## 从界面到数据

| 插件 | 调用路径 | 持久化位置 |
|---|---|---|
| [Notes](../plugins/notes/index.mjs) | Files.md iframe → `workspace-api.mjs` → `WorkspaceStore` 和 `NotesStore` | 笔记根目录中的 Markdown、媒体和设置 |
| [Todos](../plugins/todos/index.mjs) | Planner 页面或 Agent 工具 → `ScheduleService` → Node SQLite | 独立目录下的 `todos.sqlite` |
| [SuperAgent](../packages/superagent/src/host/index.js) | 总管预设 → `SuperagentRuntime` → Worker 会话 → 异步汇报 | 独立安装默认 `~/.dsh/corilo-superagent/superagent.db`，另有可配置的 `memory.md` |
| [Learn Anything](../packages/learn-anything/cordis.patch.yml) | 左侧主题总览（`/api/learn-anything/topics/*`）或单一 `learn-tutor` 预设（10 个核心 + 4 个可选工具）→ 课程工作区 | 每主题一个学习库，教材在 `.learn/materials/`，另有主题登记库 `topics.sqlite`（独立安装默认 `~/.dsh/corilo-learn-anything/topics` 或沿用已有实例目录） |

[新版启动器](../launcher/README.md)通过 `CORILO_INSTANCE_ROOT` 统一定位 `data/todos/`、`data/superagent/` 和 `data/learning/`。各插件独立维护 SQLite 表结构。宿主根据实例与主题 ID 定位学习库，校验工作区与库目录的配对标记。笔记、教材、记忆和 DSH 状态独立存放。

## 文件与日程

Notes 界面与 Agent 共用文件写入队列，读写校验内容版本。固定的 Files.md 资源留在 `plugins/notes/vendor/filesmd/`，通过持久 iframe 加载。编辑器通过 DSH 的 `theme.getTheme()` 和 `theme/change` 获取 `active.colorScheme`，自定义主题也按实际明暗模式显示。宿主鉴权、生命周期和文件访问由适配层处理，保留上游源码、许可与 CSP。`corilo_notes_read` 的大纲/窗口读取、来源 `trust_tier`、单页 `<!-- timeline -->` 演进约定及决策槽位见[知识库与记忆设计决策](reference/knowledge-memory-design.md)。

从文件菜单或文档预览保存到 Notes 时，客户端把绝对路径和可选的 `hostId` 一起传给 DSH 的 `workspaceFiles.readBytes`。DSH 按会话授权读取并在浏览器端返回 `Blob`（预读校验 1 MiB 上限并响应取消信号），Notes 在自己的工作区保存副本。Learn 的精读入口只接受本机文档。

Todos 仅支持 Planner v3。`schedule-schema.mjs` 定义任务、清单、提醒与通知。`task-service.mjs` 校验输入，`schedule-queries.mjs` 提供列表和日历查询。FullCalendar 展示任务时间段，Temporal 处理日期和时区。后台提醒扫描交给 Cordis 的 `fiber.task()` 跟踪，并在启动前校验 `fiber.isLive` 与 `fiber.signal.aborted`。卸载开始时 `fiber.signal` 同步中止，运行中的扫描结束后再关闭数据库。

**路由中的 v2 与库格式是两回事。** [HTTP 接口](../plugins/todos/schedule-api.mjs)沿用 `/api/corilo-todos/v2/`，`identity` 返回 `format: 3`。`tasks/create` 要求 `{ value, requestId }`，`tasks/update` 接受 `{ id, patch }`。缺少请求编号的创建返回 `schedule/400`。同一编号对应不同内容时返回 `schedule/409`。清空回收站时必须提交未筛选列表返回的快照。身份检查失败时显示错误，不回退到 v1。启动时不迁移旧库。

## 协调与学习

SuperAgent 的 [runtime.js](../packages/superagent/src/host/runtime.js) 绑定主会话，维护当前关注目标，分派独立会话并处理执行与汇报。内部的 `superagent-worker` 和 `superagent-researcher` 预设声明原生 `availability: hidden`，不在模式选择器中展示。队列和待投递消息可持久化。定时剧本交给 DSH，个人记忆保存在 Markdown 文件。辅助决策支持按槽位（`decisionSlots`）控制，主会话纠错遵循先溯源再修正的纪律（见[知识库与记忆设计决策](reference/knowledge-memory-design.md)）。

DSH 可能只删除会话树的一部分。SuperAgent 只将 `workspace/session-deleted` 确认删除的 Worker 所属的运行中或等待决定的任务标为失败。主会话被删除时，插件解除绑定，并将待发汇报标为未送达。下次打开主会话或新建定时任务时，插件复用唯一在线的候选主会话，没有候选时才新建。停止或归档不会触发删除处理。学习会话被删除后，下一次续学会在原主题目录创建新会话，保留学习记录。

Learn Anything 通过 [topics.js](../packages/learn-anything/src/host/topics.js) 提供 `learningTopics` 服务，供左侧栏「学习」总览路由（`/api/learn-anything/topics/*`）使用；在 Agent 侧，SuperAgent 仅向获准的绑定主会话开放主题工具。主题 ID、显示名、工作区和最近会话分别记录，改名或重开会话可以沿用原资料。

独立安装的学习工作区首次写入时创建 `.learn/learner.sqlite`。路线和各节点的笔记分别校验修订号，更新续学位置不影响两者。记录学习表现时在事务内复查请求是否重复，再一并提交证据、能力和 FSRS 排期。仅在用户明确要求并给出时间后，才由 DSH 设置每日提醒。首次记录复习卡不创建日程。网页只读取和导出学习记录，对话工具负责纠错。转存时重新核对当前路线、记录版本和完整 Markdown，再由 Notes 在指定工作区用 `namedCopy` 创建文件。保存后不写回学习记录。旧 JSON／JSONL 记录须先显式迁移，库身份不符时停止。恢复标记与步骤见[导师指南](../packages/learn-anything/README.md#学习记录存储与迁移)。

DSH 负责鉴权与沙箱。导师工具拦截直接写入 `.learn/` 和可识别的 Shell 命令，但宿主没有针对工作区子目录的硬隔离。保留备份，沙箱不可用时停止执行。附加决策服务默认关闭，启用后可能发送检索词、材料摘录、近期对话与笔记片段。导入仓库的代码块另需显式开启。

## 备份范围

先停相关服务，按上表备份完整目录，包括 SQLite 附属文件、外置记忆文件、所有主题引用的工作区和 `.learn/materials/`。另存 DSH 配置、会话、定时任务与插件版本。现有 [Notes 备份工具](../plugins/notes/BACKUP.zh-CN.md) 仅覆盖其指定目录。恢复到隔离目录后，用匹配版本逐项验证。
