# SuperAgent · @corilo/superagent

个人协调插件，在 DSH 主会话中派发工作、接收汇报和处理决定。每项工作有自己的 Worker 会话。[English quick start](#english-quick-start)

## 安装到已有 DSH

使用 DSH `0.3.0-rc.1`、pnpm 和已有 Web profile。以下以本地构建的 `corilo-superagent-0.7.0.tgz` 为例。使用 [Corilo 预发布](https://github.com/keanrain/corilo/releases) 时请核对实际版本和校验和。替换下面的 profile 名和绝对路径，安装后重启对应 DSH 实例。

```sh
dsh plugin --profile web add /absolute/path/corilo-superagent-0.7.0.tgz
```

包内 `cordis.patch.yml` 注册总管、执行和只读调研三个预设。若手动配置 DSH，请保留整份补丁中的预设。源码的 `init:corilo` 只配置 Notes 与 Todos。

1. 在左侧 **Superagent** 面板首次点「创建主 Session」，已有绑定时点「打开主 Session」，也可直接在概览顶部的输入框交代任务并跳转主对话。面板保留「概览 / 定时 / 记忆」三个标签页，设置统一放在 DSH 原生设置中。
2. 试着说「派一个只读调研任务，梳理我最近关注的主题并整理摘要」，或添加一条「当前关注目标」。后台委派按「需要你处理 → 进行中 → 近期完成」分组，已取消记录默认折叠，也可直接打开 Worker 会话。
3. Worker 通过 `superagent_report` 汇报进展、结果、阻塞或失败。需要你决定时，直接在收件箱一键答复；失败项可重试或忽略。

会话可用的文件、网络、Notes 和 Todos 工具受 DSH 预设与权限约束。分派的工作不会自动写成个人待办。

只有与当前主会话或当前 Worker 关联的运行中任务会点亮顶栏。排队、待确认和失败的任务仍可在关联会话面板中查看。可以从概览处理所有待确认和失败项。

### 编辑个人记忆

「记忆」页成功读取完整文件后才会开放编辑。切换本面板的标签页会保留未保存草稿，刷新或关闭页面前请先保存。若文件或路径已更改，保存会停止。先复制草稿，再加载最新记忆并合并修改。加载失败时仍保留草稿。

通过 HTTP 更新文件时，将 `memory/read` 返回的 `revision` 作为 `expectedRevision` 和 `content` 一起传给 `memory/write`。省略版本只允许新建缺失的文件。请使用独立的 UTF-8 Markdown 文件，编辑上限为 128 KB。

### 更换或归档主会话

先等运行中的 Worker 结束，再归档主会话。DSH 会拦截归档会话及其子代理的模型请求。新开总管会话不会替换仍可用的绑定。

如果面板显示「主会话已归档」，点击「切换主 Session」。插件会绑定唯一在线且未归档的顶层总管，没有符合条件的总管时会新建一个。若有多个候选，请从目标总管发起派发或重试。也可以在已登录的 DSH 中向 `/api/corilo-superagent/master/bind` 发送 JSON 格式的 POST 请求，`sessionId` 填目标总管的完整会话 ID。通过 `POST /api/corilo-superagent/status`（请求体 `{}`）核对 `value.masterSessionId`。

改绑不会迁移旧 Worker，也不会自动重跑任务。确认进度后，对父会话已归档的任务点「重试」，插件会在新主会话下创建 Worker。若任务已有部分产出，可让总管用 `superagent_retry` 的 `note` 注明已完成的步骤。DSH 拦截执行时任务记为失败，报告会显示 `blocked` 和可查到的原因。Worker 主动请求决定时仍进入决策收件箱。

## 接续学习

在同一 DSH Web profile 安装 Learn Anything `0.4.0-alpha.9` 后，已绑定且获准的主会话可以打开学习主题、续学和查看进度。旧版导师包请按各自的 DSH 版本要求安装。

## 调度与数据

- **概览**提供快速提问栏、当前关注目标（`superagent_goals`）以及按「需要你处理、进行中、近期完成」分组的后台任务（已取消记录默认折叠）。主会话可通过 `superagent_dispatch`、`superagent_list`、`superagent_read` 派发与查询，通过 `superagent_message`、`superagent_retry`、`superagent_cancel`、`superagent_pause` 干预执行。
- **定时**复用 DSH 调度，提供每日晨间简报、每周五周报与复盘和专题追踪雷达。并发上限、限额、工作目录、模型和暂停调度统一在 DSH 原生设置的 **SuperAgent** 分区管理。`maxConcurrent` 默认 3，范围 1–20。
- 新版 Corilo 启动器设置 `CORILO_INSTANCE_ROOT` 时，数据库位于实例的 `data/superagent/superagent.sqlite`，默认记忆位于 `assistant/memory.md`。显式 `root` 优先。旧实例按[启动器指南](https://github.com/keanrain/corilo/blob/main/launcher/README.md)离线迁移，主会话工作区关联规则保持原样。
- 独立安装默认在 `~/.dsh/corilo-superagent/`，`superagent.db` 保存队列、关注目标、报告和设置。`memory.md` 可用 `superagent_memory_read` 与 `superagent_memory_update` 维护长期偏好。备份时还要包含自定义记忆路径、工作资料和 DSH 会话与调度数据。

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

Use an existing DSH `0.3.0-rc.1` Web profile and pnpm. The example uses a local build. For a [release archive](https://github.com/keanrain/corilo/releases), verify its version and checksum. Run the `dsh plugin` command above with your own profile and absolute file path. Restart that profile. The bundle supplies the coordinator, worker and researcher presets.

Choose **Create Main Session** on first use and **Open Main Session** once bound, or send a request straight from the top Quick Ask bar. The panel keeps three tabs (**Overview**, **Schedules**, **Memory**), while configuration lives in native DSH Settings (**SuperAgent**). Track stage-bound focus items under **Ongoing Goals**, while background delegations are grouped by priority (**Needs Your Action**, **In progress**, **Recent deliverables**) with **Cancelled** collapsed by default. Try asking a read-only researcher to summarize a topic or document. Check the Decision Inbox to answer questions, retry, or dismiss failed tasks.

Only running tasks associated with the current Main Session or Worker activate the header indicator. Queued, blocked and failed tasks remain in the relevant session panel.

The Memory tab requires a complete read before editing. Unsaved drafts survive tab changes in this panel. Save before closing or refreshing. If the file or its path changes, copy the draft before loading the latest version and merging your edits. A failed reload preserves your draft. HTTP clients should send the `revision` from `memory/read` as `expectedRevision` alongside `content` in `memory/write`. Unversioned writes can only create a missing file. Use a standalone UTF-8 Markdown file up to 128 KB.

Let running workers finish before archiving their Main Session. If the panel shows **Main Session archived**, choose **Switch Main Session**. SuperAgent reuses the sole live top-level coordinator or creates one if none is eligible. With multiple candidates, dispatch or retry from the intended coordinator. Switching leaves old workers and their history in place. Check prior progress and use **Retry** to run affected tasks in fresh worker sessions. A DSH admission failure appears as a failed task with a `blocked` report.

Install Learn Anything `0.4.0-alpha.9` in the same DSH Web profile to open topics, resume learning and check progress from the authorized, bound Main Session. For older tutor packages, check their DSH requirements.

With the new Corilo launcher's `CORILO_INSTANCE_ROOT`, the database lives in `data/superagent/superagent.sqlite` and default memory in `assistant/memory.md`. An explicit `root` takes precedence. See the [offline migration guide](https://github.com/keanrain/corilo/blob/main/launcher/README.en.md). Main Session workspace behavior is unchanged.

The standalone default data directory is `~/.dsh/corilo-superagent/`. Back up `superagent.db`, the configured Markdown memory file, workspaces and DSH state together.

## 源码开发 / Development

从仓库根目录运行。Run from the repository root with Node.js `^24.22.3 || >=26.13.1`.

```sh
npm --prefix packages/superagent ci --ignore-scripts
npm --prefix packages/superagent run build
npm --prefix packages/superagent test
npm --prefix packages/superagent run test:boot
```

`test:boot` uses a headless DSH profile and a mock model. Set `SUPERAGENT_DSH` to a compatible DSH `lib/bin.js` to select the runtime explicitly. Check browser layout, mobile behavior and model quality separately.
