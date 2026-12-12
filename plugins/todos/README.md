# Todos · 个人待办与日历

**简体中文** | [English](README.en.md)

`@corilo/dsh-todos` 0.12.0 使用 Node.js `^24.22.3 || >=26.13.1` 和 DSH `0.3.0-rc.1`。直接操作页面无需模型密钥。Agent 工具和页面使用同一个个人任务库，独立于 DSH 的执行计划和笔记里的 Markdown 清单。

## 先确认数据版本

| 你的情况 | 配置与数据目录 |
|---|---|
| 首次使用 Planner v3 | 设 `planner: true`，让 `root` 指向新的空目录。源码启动器会为新实例配置此模式 |
| 已有 Planner v2 数据 | **保留 Todos 0.10.1 和原目录**。v3 无法打开或迁移 v2 数据。另建配置和空目录试用 v3 |
| 已有 v1 实例 | 继续省略 `planner`，沿用原目录。随包的 `todos.patch.example.yml` 也使用此模式 |

## 安装与启动

从源码同时使用笔记和待办，请按[三步启动](https://github.com/keanrain/corilo/blob/main/README.zh-CN.md#三步启动)操作。只安装待办时，从 [GitHub 预发布](https://github.com/keanrain/corilo/releases) 下载并校验归档，在新安装目录执行以下命令。

```sh
npm init -y
npm install --save-exact --ignore-scripts @deepseek-ai/dsh@0.3.0-rc.1
npm install --save-exact --ignore-scripts /absolute/corilo-dsh-todos-0.12.0.tgz
```

把下面的 **v3 配置**保存到 `todos.patch.yml`，将入口和资料目录换成自己的绝对路径。待办目录应与笔记、历史、凭据和会话目录分开。若已使用 Notes，可在 `config` 中增加 `notesRoot` 指向笔记目录，防止目录嵌套。该设置不会限制宿主其他工具的权限。

```yaml
- insert:
    - id: corilo-todos
      name: /absolute/corilo-install/node_modules/@corilo/dsh-todos/index.mjs
      config:
        planner: true
        root: /absolute/corilo-instance/todos-v3
```

```sh
./node_modules/.bin/dsh web --patch /absolute/todos.patch.yml --no-open --port 3000
```

打开 Harness 输出的私有鉴权地址，在侧栏打开待办。常驻服务请固定工作目录、端口、`DSH_HOME` 和 `DSH_AGENTS_HOME`。

## Planner v3

- 快速输入可识别日期。任务支持清单、颜色标识、优先级、时间段、提醒、排序、移动、删除与恢复。只能删除没有未删除任务的清单。
- 日历显示有起点的任务，支持月、周、日和议程视图。修改日历中的安排会更新同一个任务。全天使用日期，定时使用明确时刻，结束时间不计入区间。
- 提醒持久保存。网页通知需要用户授权和打开的页面，认领只表示一次尝试。关闭页面后仍可从站内查看记录。
- Agent 使用 `corilo_todos_list`、`corilo_todos_read`、`corilo_todos_create`、`corilo_todos_update` 和 `corilo_todos_export`。`corilo_calendar_list` 只查询时间范围。v3 移除了旧写入版本检查和请求回执，写入结果未知时应先查询。

## 导出与备份

v3 导出包含 `format: 3`、库身份、时间、清单和任务。完整恢复还需数据库文件。更新前保存输入，停止使用该库的所有服务，备份**整个待办目录**，包括 `todos.sqlite` 及其 WAL 等附属文件。恢复到新目录并用匹配版本验证。Notes 备份不包含待办。

<details>
<summary>v1 兼容模式与旧数据</summary>

v1 可按标题和正文查找、编辑、完成与恢复任务，无日历或提醒。切换详情前先保存，冲突时保留输入。创建使用请求 UUID，修改检查版本，数据库保存回执。这些规则仅适用于 v1。

`corilo-todos-v1` JSON 导出最多 10,000 条或 8 MiB，含原有取消记录和关联字段，超限会失败。导出不包含凭据、会话或请求回执。旧浏览器草稿应交由原版本读取，更新前勿清除站点数据。

</details>

## 源码验证

从仓库根目录运行。浏览器检查需先安装 `requirements-dev.txt` 和 Playwright Chromium。最后一项覆盖 v1 兼容页面。

```sh
npm run setup:corilo
npm run test:todos
npm --prefix plugins/todos run test:planner:browser
npm --prefix plugins/todos run test:browser
```

第三方依赖及许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
