# Corilo 技术设计

**简体中文** | [English](TECHNICAL_DESIGN.en.md)

Notes、Todos 和 SuperAgent 仅支持 DSH `0.3.0-rc.1`。Learn Anything 仍需单独安装在 DSH `0.2.2-rc.5`。DSH 提供认证、会话、模型、工具权限和调度。四个插件各有入口、锁文件和发行包。[启动器](../launcher/corilo.mjs)为新实例组合 Notes 和 Todos，校验已知配置后委托 Harness 启动。SuperAgent 和 Learn Anything 分别使用对应版本的 DSH profile。

## 从界面到数据

| 插件 | 调用路径 | 持久化位置 |
|---|---|---|
| [Notes](../plugins/notes/index.mjs) | Files.md iframe → `workspace-api.mjs` → `WorkspaceStore` 和 `NotesStore` | 笔记根目录中的 Markdown、媒体和设置 |
| [Todos](../plugins/todos/index.mjs) | Planner 页面或 Agent 工具 → `ScheduleService` → Node SQLite | 独立目录下的 `todos.sqlite` |
| [SuperAgent](../packages/superagent/src/host/index.js) | 总管预设 → `SuperagentRuntime` → Worker 会话 → 异步汇报 | 默认 `~/.dsh/corilo-superagent/superagent.db`，另有可配置的 `memory.md` |
| [Learn Anything](../packages/learn-anything/cordis.patch.yml) | 导师、考官和检查员预设 → 学习工具与工作区 | `.learn/` 下的学习记录和教材，另有主题登记库 `topics.sqlite` |

## 文件与日程

Notes 界面与 Agent 共用文件写入队列，读写校验内容版本。固定的 Files.md 资源留在 `plugins/notes/vendor/filesmd/`，通过持久 iframe 加载。宿主鉴权、生命周期和文件访问由适配层处理，保留上游源码、许可与 CSP。

Todos 用 `planner: true` 选择 Planner v3。`schedule-schema.mjs` 定义任务、清单、提醒与通知。`task-service.mjs` 校验输入，`schedule-queries.mjs` 提供列表和日历查询。FullCalendar 展示任务时间段，Temporal 处理日期和时区。

**路由中的 v2 与库格式是两回事。** [HTTP 接口](../plugins/todos/schedule-api.mjs)沿用 `/api/corilo-todos/v2/`，`identity` 返回 `format: 3`。`tasks/create` 只接受 `{ value }`，`tasks/update` 接受 `{ id, patch }`。不要传 v2 的 `requestId` 或版本字段。旧 v1 分支单独使用 `TodoStore` 和 `core.mjs`。启动时不迁移旧库。

## 协调与学习

SuperAgent 的 [runtime.js](../packages/superagent/src/host/runtime.js) 绑定主会话，分派独立会话并处理执行、复核与汇报。队列和待投递消息可持久化。定时剧本交给 DSH，个人记忆保存在 Markdown 文件。

Learn Anything 通过 [topics.js](../packages/learn-anything/src/host/topics.js) 提供 `learningTopics` 服务。SuperAgent 仅向获准的绑定主会话开放主题工具。主题 ID、显示名、工作区和最近会话分别记录，改名或重开会话可以沿用原资料。

学习工作区首次写入时创建 `.learn/learner.sqlite`。验证、掌握度和复习排期在同一事务中提交，考官返回后再核对修订号。提交后单独安排 DSH 提醒，提醒失败不回滚成绩。旧 JSON／JSONL 后端保留到显式迁移，库身份不符时停止。恢复标记与步骤见[导师指南](../packages/learn-anything/README.md#学习记录存储与迁移)。

## 备份范围

先停相关服务，按上表备份完整目录，包括 SQLite 附属文件、外置记忆文件、所有主题引用的工作区和 `.learn/materials/`。另存 DSH 配置、会话、定时任务与插件版本。现有 [Notes 备份工具](../plugins/notes/BACKUP.zh-CN.md) 仅覆盖其指定目录。恢复到隔离目录后，用匹配版本逐项验证。
