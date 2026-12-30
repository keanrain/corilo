# @corilo/dsh-todos 变更记录 / Changelog

此文件记录当前可分发代码，不代表已经发布 npm。后续每个版本单独记录变更与兼容边界。

This records currently distributable code, not an npm publication. Maintain changes and compatibility boundaries separately for each future version.

## 0.15.3

- 适配 DSH `0.4.1-alpha.1`。后台提醒扫描增加 Cordis `fiber.isLive` 守卫以对齐同步 `fiber.signal` 中止语义。同步更新 Cordis `4.3.1-alpha.1` 和 Schemastery `3.21.1-alpha.1`。
  Target DSH `0.4.1-alpha.1`. Guard background reminder scans with Cordis `fiber.isLive` alongside synchronous `fiber.signal` abort. Update Cordis to `4.3.1-alpha.1` and Schemastery to `3.21.1-alpha.1`.

## 0.15.2

- 适配 DSH `0.4.0-rc.1`。使用 Cordis 跟踪提醒扫描，插件卸载时等待扫描结束再关闭数据库。
  Target DSH `0.4.0-rc.1`. Cordis tracks reminder scans so the database stays open until a running scan finishes during unload.

## 0.15.1

- 适配 DSH `0.4.0-alpha.2`。使用独立的输入触发服务，给待办引用显示任务图标。可从待办的更多菜单直达提醒权限与备份设置。
  Target DSH `0.4.0-alpha.2`. Use the input trigger service and show a task icon on references. Open alert permissions and backup settings from the Todos menu.

## 0.15.0

- 升级固定宿主与 peerDependencies 至 DSH `0.4.0-alpha.1`（Node.js `^24.22.3 || >=26.13.1`），保持 Planner v3 SQLite 数据库规则不变。
  Upgrade pinned host and peer dependencies to DSH `0.4.0-alpha.1` (Node.js `^24.22.3 || >=26.13.1`) while keeping Planner v3 SQLite database rules unchanged.
- 兼容说明：将已有 `0.3.0-rc.1` DSH 实例升级至 `0.4.0-alpha.1` 会对 `workspace.json` 与 `schedule.json` 执行单向 v3 升级，升级前请先备份 `runtime/harness`。
  Compatibility note: upgrading an existing `0.3.0-rc.1` DSH instance to `0.4.0-alpha.1` performs a one-way v3 migration of `workspace.json` and `schedule.json`; back up `runtime/harness` first.

## 0.14.2

- 灵动岛及其会话面板不再显示待办提醒和逾期任务。到期提醒仍可在待办页查看，站内提示和已授权的浏览器通知继续生效。
  Remove task reminders and overdue items from the session panel and its island. Reminders remain available in Todos, with in-app alerts and browser notifications when permitted.

## 0.14.1

- 移除左侧栏待办角标，会话面板仍可查看逾期任务和未读提醒。修正提醒样式使用的主题颜色。
  Remove the Todos sidebar badge while keeping overdue tasks and unread reminders in the session panel. Correct the theme colors used for reminders.

## 0.14.0

- 修复取消后立即重开新建清单时，旧名称短暂出现或新输入被清空的问题。
  Start each new list with a fresh form so reopening after cancellation cannot show a stale name or clear new input.
- HTTP 接口 `tasks/create` 必须提供 `requestId`。快速录入和创建副本重试时复用编号，等待期间仍可编辑其他任务。
  HTTP `tasks/create` now requires a `requestId`. Quick entry and duplication reuse the ID on retry while other tasks remain editable.
- `tasks/empty-trash` 必须携带未筛选回收站返回的快照。内容变更后需重新确认。合并同一轮到期的提醒，减少重复通知。
  Pass the unfiltered trash snapshot to `tasks/empty-trash` and confirm again if the contents change. Group reminders due in the same cycle.

- 快速添加、新建任务和清空回收站时阻止重复提交。清空期间无法误关确认框，失败后可在框内核对错误。逾期任务和未读提醒仍可在会话面板处理，不再触发顶栏动画。
  Prevent repeated submissions while adding tasks or emptying the trash. Keep the confirmation dialog open during the request and show errors in place. Overdue tasks and unread reminders remain actionable in the session panel without animating the header.

## 0.13.4

- 将 DSH 顶栏灵动岛待办提醒折叠行尾部的「完成」「明天」双文字按钮精简为单个原生 `24×24` 槽位 `✓` 图标按钮，修复宿主 `session-panel` 样式覆盖导致的文字粘连与标题挤压问题，悬停/聚焦高亮并保留完整无障碍标签与点击完成撤销能力。
  Replace the cramped "Done" / "Tomorrow" text buttons on collapsed DSH session-panel activity rows with a single native `24×24` checkmark icon button, fixing host `session-panel` style collision and title truncation while preserving hover/focus highlights, accessible labels, and one-click completion with Undo.

## 0.13.3

- 将提醒扫描与状态轮询迁至插件根控制器，切换聊天/笔记页面后提醒持续生效；接入 DSH 顶栏灵动岛（支持快速完成/延至明天与撤销）、侧栏去重角标、跨页通知吐司以及 DSH 原生设置页（提醒权限管理与一键导出 JSON），同步精简空闲与面板回灌请求。
  Move reminder claiming and status polling to a persistent root controller so alerts keep running across panels; add DSH topbar session activities (with quick Done/Tomorrow and Undo), deduplicated sidebar badge, cross-page toast notices and a native DSH Settings section (notification permission and JSON export), while eliminating redundant idle and mutation polls.
- 新增共享智能日期解析（支持中文口语时间与英文 12 小时制）接入 `/todo` 命令、`@` 任务引用（支持 `@task:`/`@待办:` 前缀与 4KB 正文序列化）、划词加入待办、显式确认的 `corilo_propose_todos` 原生提案卡与按需 Skill；在不改动 Planner v3 SQLite 表结构前提下补齐 7 个清单/提醒/逾期顺延 Agent 工具及带内容指纹校验的 `requestId` 幂等护栏。
  Add shared smart-date parsing (colloquial Chinese and English 12h times) for `/todo`, `@` task references (with `@task:` prefix filtering and 4KB body serialization), chat selection capture, explicit-confirmation `corilo_propose_todos` Action Card with on-demand skill, 7 missing list/reminder/reschedule-overdue Agent tools and payload-fingerprinted `requestId` idempotency without modifying the Planner v3 SQLite schema.

## 0.13.2

- 接入共享 `design/shadcn-dsh.css` 令牌层，将侧栏、52px 顶栏、分段优先级切换、发丝分隔任务行、圆角方框 Checkbox（保留 44×44 触控热区）与右侧平铺详情抽屉统一至 DeepSeek Harness `--dsw-*` 亮/暗双色视觉体系。
  Adopt the shared `design/shadcn-dsh.css` token layer mapped 1:1 to DeepSeek Harness `--dsw-*` light/dark tokens across the flush sidebar, 52px header, segmented priority pills, hairline task rows, rounded-square checkboxes (preserving 44×44 touch targets) and flush detail sheet.

## 0.13.1

- 界面以黑白灰为主，淡蓝色强调选中项和进度。减少重复的分隔线与底色，保留清晰的键盘焦点。
  Use monochrome surfaces and actions with light blue highlights for selection and progress. Reduce dividers and keep keyboard focus visible.
- 在窄屏和分栏里优先显示任务标题。改进触控、键盘焦点和可暂停的撤销提示，减少连续操作的动画。保留跨午夜任务的结束日期。
  Give titles more room in compact lists and split views. Improve touch targets, keyboard focus and the pausable undo countdown. Reduce motion during frequent actions and preserve end dates across midnight.

## 0.13.0

- 修复任务详情保存失败时关闭编辑器导致输入丢失的问题。
  The editor keeps unsaved changes visible when a save fails.

- 默认启用 Planner v3，移除 v1 页面、工具和接口。连接失败时显示错误，不再切换到旧界面。
  Todos always loads Planner v3. Removed the v1 UI, tools and routes. Initial connection failures display an error.
- 已有 v3 目录与 `planner: true` 配置可沿用。v1、v2 数据库不会自动迁移，请分别保留 Todos 0.12.0、0.10.1 及原目录。
  Keep existing v3 directories and configurations. Use Todos 0.12.0 for v1 and 0.10.1 for v2 in their original directories. No automatic migration.
- `./store` 入口改为导出 `ScheduleService`。
  The `./store` entry now exports `ScheduleService`.

## 0.12.0

- 仅支持 DSH `0.3.0-rc.1` 和宿主提供的 React 19。需要 Node.js `^24.22.3 || >=26.13.1`。
  Requires DSH `0.3.0-rc.1`, host-provided React 19 and Node.js `^24.22.3 || >=26.13.1`.

## 0.11.1

- Updates Planner task editing, calendar, reminders, list management and date recognition included in the merged branches. Planner v3 still requires its compatible database directory.

## 0.11.0

- **兼容性：Planner v3 需要新的空资料目录。** 已有 v2 资料库继续使用 0.10.1；本版没有 v2 迁移工具。v3 将独立日程和任务统一为带时间段的任务，更改了 API、Agent 工具和导出格式，移除了 v2 写入版本检查及请求回执。
  **Planner v3 requires a new empty data directory.** Keep 0.10.1 for existing v2 libraries. There is no v2 migration tool. Calendar entries are scheduled tasks, with changed APIs, Agent tools and exports. The v2 write-version checks and request receipts have been removed.
- 增加快速输入日期识别、时间段、任务排序与移动、删除与撤销、清单改名和颜色。
  Adds date recognition in quick entry, time ranges, task sorting and moving, deletion and undo, and list names and colors.

## 0.10.1

- 快速新建后可直接填写描述。任务详情支持勾选完成和恢复，遇到版本冲突会读取最新记录并保留正在输入的内容。
  Quick entry opens the description editor. Complete or reopen a task from its details. A status conflict refreshes the record and preserves in-progress edits.
- 日程详情支持删除（标记为已取消）。任务列表支持用 / 打开搜索，用 Esc 清除搜索。
  Delete an event from its details to mark it cancelled. In the task list, press / to search and Esc to clear the search.

## 0.10.0

- 桌面清单支持快速输入，任务日期可通过月历和快捷按钮选择，移动端新建表单更紧凑。
  Desktop lists support quick entry. A month grid and shortcuts select task dates, and the mobile task composer uses a compact layout.
- 已知问题：切换优先级会丢失尚未应用的日期。请先点击「应用日期」。
  Switching priority can discard a pending date selection. Apply the date first.

## 0.9.0

- Planner 恢复未提交的编辑与光标位置，分别显示计划和截止时间，支持点选清单和就地建清单。
  Planner restores unfinished edits and the text selection, distinguishes planned dates from deadlines, and supports choosing or creating a list from the editor.

- 任务详情的日期面板可安排时间，顶部「×」关闭详情。侧栏「更多」收纳刷新和导出。
  Schedule a task from its date settings, close details with the top ×, and find Refresh and Export in the sidebar’s More menu.

- 精简侧栏，日期自动按设备时区显示。任务和日历各用右下角「＋」新建。
  The sidebar is simpler and dates follow the device time zone. Use + to create a task in a list or an event in Calendar.

- Planner 更新桌面清单与手机抽屉，支持创建空清单，用「＋」录入标题和多段描述。收集箱按清单归属筛选，已安排日期的事项也能留在收集箱。
  Planner supports persistent empty lists and a responsive task composer with a multiline description. Scheduled tasks stay in Inbox until assigned to a named list.

## 0.8.6

- DSH 宿主及其共享库（`@deepseek-ai/dsh`、`dsh-tools`、`schemastery`）改为 peer 依赖：装进已有的 DSH 时复用宿主，不再嵌套一份；版本不符时 npm 直接报错。单独安装时 npm 仍会自动装上固定版本的宿主，安装步骤不变。
  DSH and its shared libraries (`@deepseek-ai/dsh`, `dsh-tools`, `schemastery`) are now peer dependencies: installed next to an existing DSH they reuse the host instead of nesting a second copy, and a version mismatch fails at install. A standalone install still gets the pinned host from npm, so the steps are unchanged.
- 客户端体积更小：构建产物压缩，并移除 luxon，改用基于已内置 Temporal 的日历时区实现；各时区下的日历显示保持不变。
  Smaller client: the bundle is minified and luxon is removed in favour of a calendar time-zone implementation built on the bundled Temporal polyfill; calendar views in every time zone are unchanged.

## 0.8.5

- 日历中“今天”的日期标记改为胶囊形，中文“29日”不再被挤压换行。
  The calendar's today marker is a pill, so a Chinese date such as “29日” no longer wraps inside a small circle.

## 0.8.4

- 采用 Forest 视觉语言，统一任务列表、侧栏、日历和详情。宽屏详情与内容并排，窄屏详情从底部打开。任务、日程、提醒及现有配置继续使用原有格式。
  Adopts the Forest visual language across the task list, sidebar, calendar, and details. Details sit beside the content on wide screens and open from the bottom in narrow layouts. Tasks, events, reminders, and existing configuration keep their formats.

## 0.8.3

- 设了提醒的任务在列表行上显示铃铛和提醒时间；“提醒”页新增“即将到来”一组（新接口 `reminders/upcoming`），设好但未到点的提醒不再显示成“还没有提醒”。
  Tasks with a reminder show a bell and its time on the row; the Reminders page adds an Upcoming group (new `reminders/upcoming` endpoint), so reminders that are set but not yet due no longer read as "No reminders yet".
- 编辑器的“保存”按钮文字恢复为白色。一条按位置选择按钮的样式误把它设成了灰色，对比度约 1.4:1。
  The editor's Save label is white again; a position-based style rule had turned it grey (about 1.4:1 contrast).
- 进入待办页不再在左上角闪一行“正在连接任务服务…”：页面加载时就提前确认服务模式并记住，之后每次进入直接显示，后台再核对一次；首次确实较慢时（超过 0.4 秒）才显示带样式的提示。
  Opening To-dos no longer flashes "Connecting to the task service…" in the top-left corner: the service mode is checked as soon as the page loads and remembered, so later visits render at once while it is re-checked in the background. A styled hint appears only if the first load takes longer than 0.4 s.

## 0.8.2

- 改为固定兼容 DSH 0.2.2-rc.5（Node.js ≥24.9.0 不变）。rc.3→rc.5 的宿主改动集中在网页搜索、DeepSeek 模型接入和新增的内容拒绝错误码，本包用到的接口未变；锁文件只更新 DSH 包。在 rc.5 上不再因版本要求被宿主拒绝。数据格式不变，无需迁移；rc.3 实例请继续使用上一版本。
  Now pinned to DSH 0.2.2-rc.5 (Node.js ≥24.9.0 unchanged). Host changes from rc.3 to rc.5 are in web search, DeepSeek model access and a new content-refused error code; the interfaces this package uses are unchanged, and the lockfile only updates DSH packages. The host no longer rejects it on rc.5. Data formats are unchanged, so no migration; rc.3 instances should stay on the previous version.

## 0.8.1

- 「已添加」「已保存」「任务已完成」「任务已恢复」这类成功提示 3 秒后自动消失；错误、版本冲突、结果未知和未保存提示保持到处理完成。
  Success notices (added, saved, completed, restored) disappear after 3 seconds; errors, conflicts, unknown outcomes and unsaved notices stay until handled.
- 取消勾选「全天」不再跳到今天：保留事件当前日期，按日程自己的时区设为 09:00–09:30；改回全天时取该时区的日期。时间不存在时报错，不做猜测。
  Unchecking all-day keeps the event's date (09:00–09:30 in the event's own zone) instead of jumping to today; the reverse uses the date in that zone. A nonexistent time is an error, never a guess.
- 全天日程的表单与冲突预览显示包含当天的「结束」日期（最后一天），存储和 API 仍为不含当天的结束日期；结束早于开始时显示校验错误并禁用保存。
  All-day events show an inclusive "End" date (last day) in the form and conflict preview; storage and API keep the exclusive end. An end before the start shows a validation error and disables Save.
- 编辑表单默认只显示常用字段，其余收进「更多」；已有非默认内容（说明、清单、优先级、状态、地点、关联任务、不同时区）时自动展开。
  The editor shows common fields by default and folds the rest into "More", which opens automatically when any folded field holds non-default data.
- 「新建日程」只在「今天」和「日历」视图显示，其他视图看不到已保存的日程。
  "New event" appears only in Today and Calendar, the views where saved events are visible.

## 0.8.0

- 改为侧边栏布局：左侧列出今天、未来、收集箱、全部（带未完成计数）、日历、提醒、各个清单（带计数）和已完成／已取消；刷新、导出和显示时区也在侧栏。窄屏时侧栏收为抽屉，标题左侧的菜单按钮打开。
  Sidebar layout: Today, Future, Inbox and All with open-task counts, Calendar, Reminders, every named list with its count, and Done/Cancelled; refresh, export and the display zone live there too. On narrow screens the sidebar is a drawer opened from the menu button.
- 从侧栏选中的清单作为一个独立位置显示（清单名作标题），不再显示为“已筛选”。
  A list picked in the sidebar is shown as its own place, not as an active filter.
- 每个任务视图顶部新增快速添加：输入标题回车即创建，沿用当前视图的日期／清单预填和回执处理；「添加任务」按钮打开完整详情并带上已输入的标题。
  Inline quick add at the top of each task view; Enter creates the task with the view's defaults and the usual receipt handling. "添加任务" opens the full editor prefilled with the typed title.
- 新增只读接口 `tasks/summary`，按与各视图相同的规则返回侧栏计数。
  New read-only `tasks/summary` API returning sidebar counts computed with the same rules as the views.

## 0.7.0

- 显示时区直接采用本机时区并按浏览器记住，不再每次打开都要先点「确认时区」。在时区弹层中可以明确改用其他时区。
  The display zone applies immediately and is remembered per browser; the "Confirm time zone" gate is gone. Choose another zone explicitly in the time-zone popover.
- 在「今天」「未来」或某个清单筛选下新建任务，会预填对应的计划日期或清单，保存后仍留在当前视图。
  Tasks added from Today, Future or a list filter get the matching planned date or list, so they stay in the view they were added from.
- 提醒、定时日程的开始／结束和精确截止改为「日期 + 时间」控件，按记录所属时区理解，存储格式不变。夏令时切换造成的不存在或重复时刻不做猜测，改为列出带 UTC 偏移的候选让用户选择。提醒提供快捷时间，选择已过的时间会就地提示不会提醒。冲突预览显示本地时间加偏移。
  Reminders, timed event start/end and exact deadlines use date + time controls in the record's zone; stored instants are unchanged. Daylight-saving gaps and overlaps are never guessed: candidates with explicit UTC offsets are offered. Reminder shortcuts and an inline note for past reminder times. Conflict previews show wall-clock time plus offset.
- 「今天」顶部列出当天的日程与任务时间块。周／日视图从 8:00 开始显示。窄屏头部更紧凑，「今天」「日历」排在标签最前。状态文案改为「未完成」，「已取消」改用禁止图标；时区与本机相同时只显示图标。
  Today lists the day's events and task time blocks. Week/day grids open at 8:00. Compact phone heading with Today and Calendar first. Status reads "Open"; Cancelled uses a ban icon; the zone name shows only when it differs from the device.

## 0.6.6

- 将 FullCalendar 和 Luxon 移为构建依赖，生产安装继续使用已构建的客户端。Temporal 仍供宿主处理日期。
  Move FullCalendar and Luxon to build dependencies. Production installs use the bundled client, and the host continues to use Temporal for dates.
- 文档按 planner v2 和 v1 兼容模式组织，更新安装包示例。
  Organize documentation around planner v2 and v1 compatibility, and update the install examples.

## 0.6.5

- 待办面板切走再返回时，保存和回执核对仍可完成，草稿保留。列表刷新超时后恢复保存与关闭操作。
  Finish saves and receipt checks across host panel switches while preserving drafts. Restore save and close controls if a list refresh times out.
- 冲突预览只采用最近一次请求的结果。日程按记录 ID 显示已完成或尚未分页加载的关联任务，采用服务器版本时保留可见关联。
  Apply only the latest conflict preview request. Look up event links by task ID so completed and off-page tasks remain visible after adopting the server version.

## 0.6.4

- 冲突预览完整列出任务与日程可编辑字段，包括已清空的值、截止时区、关联任务与提醒；保留输入前提示核对全部字段。
  Show every editable task/event field in conflict previews, including cleared values, deadline zones, linked tasks, and reminders; explain full-form replacement before keeping local input.
- 冲突恢复入口不再随继续编辑消失；采用服务器内容、保留输入或成功保存后清除冲突状态。
  Keep conflict recovery available while editing; clear it after adopting the server version, rebasing local input, or saving successfully.
- 保存和回执核对在刷新完成后同时释放提交锁与按钮状态；刷新期间的新输入继续保留。
  Release the submission lock and busy controls together after save/receipt refresh; preserve input entered during refresh.
- 增加真实 DSH 冲突与延迟刷新回归测试。保持 v1、配置和 SQLite 数据格式兼容，不自动迁移资料。
  Add real DSH conflict and delayed-refresh regressions. Preserve v1, configuration, and SQLite formats without automatic data migration.

## 0.6.3

- 使用紧凑导航、容器宽度自适应列表／详情与统一的 planner／兼容版清单视觉；日期更易读，存储时区不变。
  Use compact navigation, container-aware list/details layout, consistent planner/v1 styling, and readable dates without changing stored zones.
- 任务可直接完成与恢复，保留版本校验、未知结果核对和原请求重试；冲突后刷新，不自动重复写入。
  Complete/reopen tasks directly with version checks, unknown-result reconciliation, original-request retries, and conflict refresh without automatic repeated writes.
- 精修伸缩标题／说明、干净关闭、草稿确认、Esc／键盘焦点、筛选收起、可读冲突预览和提醒状态；不迁移既有资料。
  Refine growing titles/descriptions, clean and dirty close, Escape/focus handling, filter dismissal, readable conflict previews, and reminder states without migrating data.

## 0.6.2

- 重做 planner 侧栏、任务分组、筛选、日历与详情布局，增加浅深色、窄屏和键盘交互的真实 DSH 浏览器检查。
  Redesign planner navigation, grouped tasks, filters, calendar, and details; validate light/dark, narrow layouts, and keyboard interactions in real DSH.
- 保留日期、提醒、保存快照、冲突与回执流程，不迁移既有数据库或配置。
  Preserve date/reminder behavior, submitted snapshots, conflicts, and operation receipts without migrating databases or configurations.

- planner 与 v1 界面、日历和校验提示支持 DSH 中英文热切换，保留未保存输入及用户原文；增加双语文档。
  Planner/v1 UI, calendars, and validation messages follow live DSH Chinese/English switching, preserving drafts and user text; add bilingual documentation.

## 0.6.1

- 修复普通编辑丢弃已到期但尚未扫描提醒的问题，保留原待处理提醒并更新版本快照。
  Fixes ordinary edits dropping already-due reminders before scanning; retains pending reminders and updates their version snapshots.
- 跨日时间块按日期区间重叠进入今天／未来视图；全天和定时结束均采用排他边界。
  Time blocks spanning days appear in Today/Future by date-range overlap; all-day and timed ends are exclusive.
- 日历任务选择支持超过 100 条记录的续页，轮询保留已展开页数。
  Calendar task selection supports pagination beyond 100 records, retaining expanded pages during polling.
- 拆分 planner 页面模块，将普通列表筛选、计数和分页放入查询层，保持现有 v2 schema 与数据。
  Splits planner UI modules and moves ordinary list filtering, counting, and pagination into the query layer while preserving the v2 schema and data.
- 保留 v1 兼容模式；planner v2 使用新目录，不自动迁移旧库。
  Retains v1 compatibility; planner v2 uses a new directory without automatic old-database migration.
- 当前构建固定兼容 DSH 0.2.2-rc.3，Node.js ≥24.9.0；仅提供本地 tgz，包保持 private。
  The current build is pinned to DSH 0.2.2-rc.3 and Node.js ≥24.9.0; local tgz only, with the package remaining private.
