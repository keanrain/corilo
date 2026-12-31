# SuperAgent · @corilo/superagent

个人协调插件，在 DSH 主对话中派发工作、接收汇报和处理决定。每项工作有独立的执行对话。[English quick start](#english-quick-start)

## 安装到已有 DSH

使用 DSH `0.4.1-alpha.1`、pnpm 和已有 Web profile。以下以本地构建的 `corilo-superagent-0.10.3.tgz` 为例。使用 [Corilo 预发布](https://github.com/keanrain/corilo/releases) 时请核对实际版本和校验和。替换下面的 profile 名和绝对路径，安装后重启对应 DSH 实例。

```sh
dsh plugin --profile web add /absolute/path/corilo-superagent-0.10.3.tgz
```

包内 `cordis.patch.yml` 注册主对话、执行和只读调研三个预设（均接入原生 `@deepseek-ai/dsh-progress-updates`）以及 `@deepseek-ai/dsh-auxiliary-model` 任务槽位 `corilo-superagent-decisions`（可在 DSH 原生插件设置页配置模型；`useDecisions` 默认关闭，开启且缺少 `geminiDecisions` 时回退至原生辅助模型 + `ctx.llm`）。插件适配多目录工作区环境 `workspaceRegistry.environments`。若手动配置 DSH，请保留整份补丁中的预设与槽位。源码的 `init:corilo` 只配置 Notes 与 Todos。

1. 在左侧 **SuperAgent** 面板首次点「创建主对话」，已有绑定时点「打开主对话」，也可直接在概览顶部的输入框交代任务并跳转主对话。面板保留「概览 / 定时 / 记忆」三个标签页，设置统一放在 DSH 原生设置中。
2. 试着说「派一个只读调研任务，梳理我最近关注的主题并整理摘要」，或添加一条「当前关注目标」。后台委派按「需要你处理 → 进行中 → 近期完成」分组，已取消记录默认折叠，也可直接打开执行对话。
3. 后台任务通过 `superagent_report` 汇报进展、结果、阻塞或失败。需要你决定时，直接在收件箱答复。失败项可重试或忽略。

快捷短语会追加到提问框，点击「发给主对话」才会发送。「在主对话继续推进」只发送目标及其备注，并在当前窗口保留未提交的提问。刷新页面会清空这份草稿。

取消任务、忽略失败项和完成目标均需确认。确认框默认选中「再想想」。用 Tab 或 Shift+Tab 切换选项，按 Esc 只关闭最上层弹窗。

在主对话输入 `/dispatch` 可查看状态，输入 `/dispatch 整理本周笔记` 可派发任务。执行对话和工作区内的产出文件会在所属主对话的右栏打开。任务详情支持打开 HTTP 或 HTTPS 链接，任务编号、用量与定时执行指令均可按需展开查看。

会话可用的文件、网络、Notes 和 Todos 工具受 DSH 预设与权限约束。分派的工作不会自动写成个人待办。

只有与当前主对话或当前执行对话关联的运行中任务会点亮顶栏。排队、待确认和失败的任务仍可在关联会话面板中查看。可以从概览处理所有待确认和失败项。

### 编辑个人记忆

「记忆」页成功读取完整文件后才会开放编辑。切换标签页、前往其他插件或打开主对话时，当前窗口按文件路径保留未保存草稿和原版本。返回后会等待正在进行的保存结束，再读取文件核对版本。草稿只保存在本次页面的内存中，请在刷新或关闭前保存。

若其他窗口或工具改动了文件，保存会停止。先复制草稿，再加载最新记忆并合并修改。加载失败时仍保留草稿。若更换了记忆文件，可选择「保留草稿并打开新文件」。在「查看其他文件的未保存草稿」里可找回原稿。要保存到原文件，请先在设置中切回原路径并核对版本。

通过 HTTP 更新文件时，将 `memory/read` 返回的 `revision` 作为 `expectedRevision` 和 `content` 一起传给 `memory/write`。首次创建也要先读取目标。缺失或过期的版本号都会返回 `superagent/409`，文件保持原状。请使用独立的 UTF-8 Markdown 文件，编辑上限为 128 KB。超过上限时，网页和 `superagent_memory_update` 的追加、替换操作都会拒绝写入。请先备份并在磁盘上精简文件。

### 更换或归档主对话

先等运行中的后台任务结束，再归档主对话。DSH 会拦截归档会话及其子代理的模型请求。新开主对话不会替换仍可用的绑定。

如果面板显示「主对话已归档」，点击「切换主对话」。插件会绑定唯一在线且未归档的顶层主对话，没有符合条件的主对话时会新建一个。若有多个候选，请从目标主对话发起派发或重试。也可以在已登录的 DSH 中向 `/api/corilo-superagent/master/bind` 发送 JSON 格式的 POST 请求，`sessionId` 填目标主对话的完整标识。通过 `POST /api/corilo-superagent/status`（请求体 `{}`）核对 `value.masterSessionId`。

改绑不会迁移旧后台任务，也不会自动重跑任务。确认进度后，对父会话已归档的任务点「重试」，插件会在新主对话下创建后台任务。若任务已有部分产出，可让主对话用 `superagent_retry` 的 `note` 注明已完成的步骤。DSH 拦截执行时任务记为失败，报告会显示 `blocked` 和可查到的原因。后台任务主动请求决定时仍进入决策收件箱。

永久删除主对话后，插件解除绑定，旧汇报保留为未送达。可以直接新建「SuperAgent 主对话」，也可从面板复用唯一在线的主对话。有多个候选时，从目标主对话派发或重试即可接管。执行对话被删除后，运行中和等待决定的任务会标为失败，确认进度后再手动重试。

## 接续学习

在同一 DSH Web profile 安装 Tutor `0.4.0-alpha.14` 后，已绑定且获准的主对话可以打开学习主题、续学和查看进度。学习工具需要 Tutor 同时提供会话与当前轮次的授权检查。

### 任务文件放在哪里

- 新主对话默认使用实例的 `workspace/`。独立安装默认使用宿主启动目录。在设置里指定的目录优先于插件 `defaultCwd`，清空设置后恢复配置值或默认值。已有会话保留原目录。
- `/dispatch 整理一份行业报告` 会在 Worker 开始执行时创建 `assistant/tasks/<任务编号>/`。独立安装使用 SuperAgent 数据目录下的 `tasks/<任务编号>/`。每个可写任务默认有自己的目录，主对话的默认目录不再决定独立任务的写入位置。
- `/dispatch --here 更新 README` 使用当前会话的工作目录。通过 `superagent_dispatch` 或 `tasks/dispatch` 指定已有项目时，传入绝对路径或已配置的别名 `cwd`。多个任务指定同一项目会共享文件。只读调研省略 `cwd` 时依次使用调用方、运行中的已绑定主会话、主助手默认目录。
- 追问和重试沿用原目录。目录丢失时，先恢复到原路径，再从「需要你处理」中重试。重试会带上明确未送达的追问。需要新建执行对话时，还会附上原任务说明。若提示无法确认是否送达，请先核对对话和文件，再决定是否补发。取消任务和清空记录都会保留磁盘文件。
- 通过 `schedules/create` 或 `schedules/playbook` 指定项目 `cwd` 时，绑定的主对话保留原目录。定时指令会写明项目绝对路径，并要求分派项目工作时传入该路径。
- 目录决定相对路径的起点，文件访问仍由 DSH 管理。实例备份会拒绝工作目录中的软链接、硬链接和特殊文件。请将带链接的依赖环境放在实例外，并另行备份外部项目。

## 调度与数据

- **概览**提供快速提问栏、当前关注目标（`superagent_goals`）以及按「需要你处理、进行中、近期完成」分组的后台任务（已取消记录默认折叠）。主对话可通过 `superagent_dispatch`、`superagent_list`、`superagent_read` 派发与查询，通过 `superagent_message`、`superagent_retry`、`superagent_cancel`、`superagent_pause` 干预执行。
- **定时**复用 DSH 调度，提供每日晨间简报、每周五周报与复盘和专题追踪雷达。并发上限、限额、工作目录、模型、暂停调度、定时心跳静音阀（`heartbeatMuteValve`，默认关闭）和宿主零唤醒感知（`heartbeatHostWatch`，默认关闭；`heartbeatPollMinutes` 默认 `15`，范围 `1–1440`）统一在 DSH 原生设置的 **SuperAgent** 分区管理。`maxConcurrent` 默认 3，范围 1–20。注意：`cordis.patch.yml` 中的 `maxConcurrent`、`heartbeatMuteValve`、`heartbeatHostWatch` 与 `heartbeatPollMinutes` 仅在首次初始化空 SQLite 数据库时写入默认值（`INSERT OR IGNORE`），后续修改以数据库及设置页／API 为准。
- **静音阀与宿主感知**：开启 `heartbeatMuteValve` 后会动态向绑定的主对话暴露 `superagent_heartbeat_check` 工具（关闭或宿主不支持工具集切换时自动隐藏；剧本仅在该工具可用时调用）。开启 `heartbeatHostWatch` 后，宿主在后台按间隔比对状态快照（运行中任务的 `updated_at` 用量刷新不会触发误唤醒，未变化的收件箱项受提醒冷却约束），仅在出现实质变更或待处理事项时通过 `sessionController.prompt`（`mode: "queue"`）向已绑定且未归档的主对话投递脱敏观察摘要，绝不自动新建会话或占用定时任务槽位。
- 新版 Corilo 启动器设置 `CORILO_INSTANCE_ROOT` 时，数据库位于实例的 `data/superagent/superagent.sqlite`，默认记忆位于 `assistant/memory.md`。显式 `root` 优先。旧实例按[启动器指南](https://github.com/keanrain/corilo/blob/main/launcher/README.md)离线迁移，主对话工作区关联规则保持原样。
- 独立安装默认在 `~/.dsh/corilo-superagent/`，`superagent.db` 保存队列、关注目标、报告和设置。`memory.md` 可用 `superagent_memory_read` 与 `superagent_memory_update`（支持 `append`、`correct`、`archive`、`replace`；`correct`/`archive` 会连同缩进续行一并移入 `## Archived`，且提示词摘要会自动忽略归档区）维护长期偏好。备份时还要包含自定义记忆路径、工作资料和 DSH 会话与调度数据。

### 旧库离线迁移

启动时只接受当前表结构。若提示数据库版本不支持，先停止服务并备份整个数据目录。在 SuperAgent 包目录执行第一行预览记录数。核对后再执行第二行，将记录写入独立目录的新文件。请预先创建目标目录。

```sh
node src/host/migrate.js /absolute/old/superagent.db
node src/host/migrate.js /absolute/old/superagent.db --apply /absolute/new/superagent.db
```

迁移工具只读源库，拒绝覆盖已有目标。核对新库后再将数据目录指向新位置。记忆文件、会话和调度数据需单独保留。

设计参考 [dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)。个人版未接入 GitHub 或飞书事件监听。

## English quick start

Startup refuses older database schemas. Stop the service and back up the entire data directory before using the two commands above from the package directory. Preview the counts first. The second command writes a new database in a separate, existing directory and refuses to overwrite a file. Verify the copy before selecting the new directory. Keep memory files, sessions and schedules separately.

Use an existing DSH `0.4.1-alpha.1` Web profile and pnpm. The example uses a local build (`corilo-superagent-0.10.3.tgz`). For a [release archive](https://github.com/keanrain/corilo/releases), verify its version and checksum. Run the `dsh plugin` command above with your own profile and absolute file path. Restart that profile. The bundle supplies the coordinator preset and hidden internal worker/researcher presets (`availability: hidden`, with `@deepseek-ai/dsh-progress-updates`), the `@deepseek-ai/dsh-auxiliary-model` slot `corilo-superagent-decisions` (configured in native DSH plugin settings as an opt-in fallback when `geminiDecisions` is absent), and multi-directory `workspaceRegistry.environments` support.

Choose **Create Main chat** on first use and **Open Main chat** once bound, or send a request straight from the top Quick Ask bar. The panel keeps three tabs (**Overview**, **Schedules**, **Memory**), while configuration lives in native DSH Settings (**SuperAgent**). Track stage-bound focus items under **Ongoing Goals**, while background delegations are grouped by priority (**Needs Your Action**, **In progress**, **Recent deliverables**) with **Cancelled** collapsed by default. Try asking a read-only researcher to summarize a topic or document. Check the Decision Inbox to answer questions, retry, or dismiss failed tasks.

Shortcuts append to the draft. Only **Ask Main chat** submits it. Continuing a goal preserves the draft until the page reloads. Cancelling a task, dismissing a failed task and completing a goal require confirmation. Use `/dispatch` for status or `/dispatch Summarize this week's notes` to assign work. Open a task to view its files in the right sidebar.

Only running tasks associated with the current Main chat or task chat activate the header indicator. Queued, blocked and failed tasks remain in the relevant session panel.

The Memory tab requires a complete read before editing. Drafts and their original versions stay in this window's memory when you change tabs, visit another plugin or open Main chat. Returning waits for any pending save and checks the current file again. Save before closing or refreshing the page.

If another editor changed the file, copy the draft before loading the latest version and merging your edits. A failed reload preserves your draft. After changing the configured path, choose **Keep draft and open new file**. Use **Review unsaved draft for another file** to recover your edits. Restore the original path in Settings to save them to that file.

HTTP clients must send the `revision` from `memory/read` as `expectedRevision` alongside `content` in `memory/write`. Read the target even before creating a file. A missing or stale revision returns `superagent/409` and leaves the target unchanged. Use a standalone UTF-8 Markdown file up to 128 KB. If the existing file exceeds that limit, both the editor and the memory update tool refuse writes, including appends and replacements. Back up and shorten the file on disk first.

Deleting Main clears its binding and marks queued reports undelivered. Create a coordinator or open Main from the panel to reuse the sole live candidate. With multiple candidates, dispatch or retry from the intended coordinator. Deleting a Worker fails running tasks and tasks awaiting a decision. Check progress before retrying.

Let running workers finish before archiving their Main chat. If the panel shows **Main chat archived**, choose **Switch Main chat**. SuperAgent reuses the sole live top-level coordinator or creates one if none is eligible. With multiple candidates, dispatch or retry from the intended coordinator. Switching leaves old workers and their history in place. Check prior progress and use **Retry** to run affected tasks in fresh worker sessions. A DSH admission failure appears as a failed task with a `blocked` report.

Install Tutor `0.4.0-alpha.14` in the same DSH Web profile to open topics, resume learning and check progress from the authorized, bound Main chat. Learning tools require Tutor to authorize both the session and the current turn.

With the new Corilo launcher's `CORILO_INSTANCE_ROOT`, the database lives in `data/superagent/superagent.sqlite` and default memory in `assistant/memory.md`. An explicit `root` takes precedence. See the [offline migration guide](https://github.com/keanrain/corilo/blob/main/launcher/README.en.md). Main chat workspace behavior is unchanged.

The standalone default data directory is `~/.dsh/corilo-superagent/`. Back up `superagent.db`, the configured Markdown memory file, workspaces and DSH state together.

`heartbeatMuteValve` (default `false`), `heartbeatHostWatch` (default `false`), and `heartbeatPollMinutes` (default `15`, range `1–1440`) are managed in native DSH Settings (**SuperAgent**). Values in `cordis.patch.yml` (`maxConcurrent`, `heartbeatMuteValve`, `heartbeatHostWatch`, `heartbeatPollMinutes`) only seed a fresh SQLite database on first startup (`INSERT OR IGNORE`); subsequent changes live in SQLite and are edited via Settings or the API. Enabling `heartbeatMuteValve` dynamically exposes `superagent_heartbeat_check` on the bound Main chat (playbooks call it only when available). Enabling `heartbeatHostWatch` runs background state snapshot diffs (ignoring worker `updated_at` usage churn and throttling unchanged inbox reminders) and delivers sanitized observations solely via `sessionController.prompt` (`mode: "queue"`) to the bound non-archived Main chat without creating sessions or occupying schedule slots. `superagent_memory_update` supports `append`, `correct`, `archive`, and `replace`; `correct` and `archive` move bullets together with indented continuation lines into `## Archived`, which prompt excerpts omit.

### Task files

New Main sessions use `workspace/` in a managed instance or the host startup directory in a standalone installation. A saved directory overrides the plugin's `defaultCwd`. Clear the setting to use the configured or built-in default. Existing sessions keep their directories.

- `/dispatch Write a market report` creates `assistant/tasks/<task-id>/` when the Worker starts. Standalone installations use `tasks/<task-id>/` inside the SuperAgent data directory. A new writable task gets its own directory even when you set a Main directory.
- `/dispatch --here Update README` targets the current session directory. Pass an absolute project path or configured alias as `cwd` to `superagent_dispatch` or `tasks/dispatch` for an existing project. Two tasks targeting that project share files. Read-only research without a target uses the caller's directory, the live bound Main directory, or the Main default, in that order.
- Follow-ups and retries keep the original directory. Restore a missing directory at the same path before retrying. Retry includes follow-ups confirmed undelivered. A new Worker session also receives the original brief. If delivery is uncertain, check the conversation and files before resending. Cancelling a task or clearing its record leaves its files on disk.
- A project `cwd` passed to `schedules/create` or `schedules/playbook` leaves the bound Main directory unchanged. The schedule prompt identifies the absolute project path and asks Main to pass it to Workers handling that project.
- DSH controls file access. Instance snapshots reject links and special files in working directories. Keep linked dependency trees outside the instance and back up external projects separately.

## 源码开发 / Development

从仓库根目录运行。Run from the repository root with Node.js `^24.22.3 || >=26.13.1`.

```sh
npm --prefix packages/superagent ci --ignore-scripts
npm --prefix packages/superagent run build
npm --prefix packages/superagent test
npm --prefix packages/superagent run test:boot
```

`test:boot` uses a headless DSH profile and a mock model. Set `SUPERAGENT_DSH` to a compatible DSH `lib/bin.js` to select the runtime explicitly. Check browser layout, mobile behavior and model quality separately.
