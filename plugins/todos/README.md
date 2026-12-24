# Todos · 个人待办与日历

**简体中文** | [English](README.en.md)

`@corilo/dsh-todos` 0.15.0 使用 Node.js `^24.22.3 || >=26.13.1` 和 DSH `0.4.0-alpha.1`。直接操作页面无需模型密钥。Agent 工具和页面使用同一个个人任务库，独立于 DSH 的执行计划和笔记里的 Markdown 清单。

## 先确认数据版本

| 你的情况 | 配置与数据目录 |
|---|---|
| 首次使用 Planner v3 | 将 `root` 指向空目录。随包示例与启动器均默认使用 Planner v3 |
| 已有 Planner v3 实例 | 沿用原目录。已有的 `planner: true` 可保留 |
| 已有 Planner v2 数据 | **保留 Todos 0.10.1 和原目录**。v3 无法打开或迁移 v2 数据。另建配置和空目录试用 v3 |
| 已有 v1 实例 | 保留 Todos 0.12.0、原目录和未设置 `planner` 的原配置。0.15.0 拒绝打开或迁移 v1。保留浏览器草稿，另建空目录使用 v3 |

## 安装与启动

从源码同时使用笔记和待办，请按[三步启动](https://github.com/keanrain/corilo/blob/main/README.zh-CN.md#三步启动)操作。只安装待办时，从 [GitHub 预发布](https://github.com/keanrain/corilo/releases) 下载并校验归档，在新安装目录执行以下命令。

```sh
npm init -y
npm install --save-exact --ignore-scripts @deepseek-ai/dsh@0.4.0-alpha.1
npm install --save-exact --ignore-scripts /absolute/corilo-dsh-todos-0.15.0.tgz
```

把下面的 **v3 配置**保存到 `todos.patch.yml`，将入口和资料目录换成自己的绝对路径。待办目录应与笔记、历史、凭据和会话目录分开。若已使用 Notes，可在 `config` 中增加 `notesRoot` 指向笔记目录，防止目录嵌套。该设置不会限制宿主其他工具的权限。

```yaml
- insert:
    - id: corilo-todos
      name: /absolute/corilo-install/node_modules/@corilo/dsh-todos/index.mjs
      config:
        root: /absolute/corilo-instance/todos-v3
```

```sh
./node_modules/.bin/dsh web --patch /absolute/todos.patch.yml --no-open --port 3000
```

打开 Harness 输出的私有鉴权地址，在侧栏打开待办。常驻服务请固定工作目录、端口、`DSH_HOME` 和 `DSH_AGENTS_HOME`。

## Planner v3

- 在对话中输入 `/todo` 可查看今日与逾期待办。输入 `/todo 明天下午3点 交报告` 可直接添加带日期的任务。
- 快速输入可识别日期。任务支持清单、颜色标识、优先级、时间段、提醒、排序、移动、删除与恢复。删除清单前，需先移出或删除其中所有任务，包括已完成的任务。界面会在删除清单、彻底删除单项任务或清空回收站前要求确认。
- 快速添加期间仍可编辑其他任务。创建完成后，如果已经切换视图或编辑器，页面会保留当前选择和输入。
- 只有未筛选的回收站显示清空按钮。确认框固定显示打开时的数量。如果期间有任务新增、恢复或再次删除，服务会拒绝旧确认。关闭确认框，核对刷新后的列表再决定是否清空。
- 日历显示有起点的任务，支持月、周、日和议程视图。修改日历中的安排会更新同一个任务。全天使用日期，定时使用明确时刻，结束时间不计入区间。
- 提醒持久保存。网页通知需要用户授权和打开的页面，认领只表示一次尝试。同一轮到期的提醒合并为一条站内提示和至多一条网页通知。打开汇总即可在提醒列表逐条查看。
- Agent 使用 `corilo_todos_list`、`corilo_todos_read`、`corilo_todos_create`、`corilo_todos_update` 和 `corilo_todos_export`。`corilo_calendar_list` 只查询时间范围。v3 不提供持久化写入回执。

### 写入与重试

HTTP 接口 `tasks/create` 要求同时提交 `value` 和 `requestId`，缺少请求编号时返回 `schedule/400` 并拒绝创建。快速添加、新建编辑器和每条原待办的副本分别保留待确认的请求编号。等待快速添加或创建副本时，仍可编辑并自动保存其他待办。原样重试沿用同一个编号，修改提交内容或成功后重新创建会生成新编号。服务进程仅缓存最近 500 次带编号的创建结果。回包丢失时先核对任务列表，刷新页面、服务重启或缓存淘汰后重试仍可能重复创建。

未筛选的 `tasks/list` 回收站结果带有 `trashSnapshot`。调用 `tasks/empty-trash` 时必须将该值作为 `snapshot` 提交，服务在同一写事务内校验和清空。内容变化返回 `schedule/409`，缺少或传入无效快照返回 `schedule/400`，两种情况均保留全部任务。升级后请先保存草稿并刷新旧页面。

## 导出与备份

v3 导出包含 `format: 3`、库身份、时间、清单和任务。完整恢复还需数据库文件。更新前保存输入，停止使用该库的所有服务，备份**整个待办目录**，包括 `todos.sqlite` 及其 WAL 等附属文件。恢复到新目录并用匹配版本验证。Notes 备份不包含待办。

## 源码验证

从仓库根目录运行。浏览器检查需先安装 `requirements-dev.txt` 和 Playwright Chromium。最后一项覆盖中英文切换。

```sh
npm run setup:corilo
npm run test:todos
npm --prefix plugins/todos run test:planner:browser
npm --prefix plugins/todos run test:browser
```

第三方依赖及许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
