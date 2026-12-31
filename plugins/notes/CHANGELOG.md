# @corilo/dsh-notes 变更记录 / Changelog

此文件记录当前可分发代码，不代表已经发布 npm。后续每个版本单独记录变更与兼容边界。

This records currently distributable code, not an npm publication. Maintain changes and compatibility boundaries separately for each future version.

## 0.16.3

- 适配 DSH `0.4.1-alpha.1`。浏览器侧 `workspaceFiles.readBytes` 适配 `Blob` 返回并保留 1 MiB 预读校验与取消传播。同步更新 Cordis `4.3.1-alpha.1` 和 Schemastery `3.21.1-alpha.1`。
  Target DSH `0.4.1-alpha.1`. Adapt browser `workspaceFiles.readBytes` handling to `Blob` payloads with pre-read 1 MiB checks and `AbortSignal` propagation. Update Cordis to `4.3.1-alpha.1` and Schemastery to `3.21.1-alpha.1`.

## 0.16.2

- 适配 DSH `0.4.0-rc.1`。笔记编辑器直接跟随宿主的主题设置，包括自定义主题的明暗模式。
  Target DSH `0.4.0-rc.1`. The editor follows the color scheme reported by DSH, including custom themes.

## 0.16.1

- 适配 DSH `0.4.0-alpha.2`。从文件菜单或预览保存到笔记时保留绝对路径和执行主机。新增笔记引用图标，可从 `/note` 打开笔记设置。
  Target DSH `0.4.0-alpha.2`. Save files from menus and previews using their absolute path and execution host. Show a note icon on references and open Notes settings from `/note`.

## 0.16.0

- 升级固定宿主至 DSH `0.4.0-alpha.1`（Node.js `^24.22.3 || >=26.13.1`），并将关联服务注入键从 `'remote.workspaceFiles'` 迁移至 `'remote:workspaceFiles'`。
  Upgrade pinned host to DSH `0.4.0-alpha.1` (Node.js `^24.22.3 || >=26.13.1`) and migrate the associated service inject key from `'remote.workspaceFiles'` to `'remote:workspaceFiles'`.
- 绑定 DSH 原生 `@deepseek-ai/dsh-auxiliary-model` 任务槽位 `corilo-notes-rerank`；在默认关闭的 `useDecisions` 启用且宿主缺少 `geminiDecisions` 时，回退至原生辅助模型 + `ctx.llm` 执行笔记搜索重排。
  Bind the native `@deepseek-ai/dsh-auxiliary-model` slot `corilo-notes-rerank`; when opt-in `useDecisions` is enabled and `geminiDecisions` is absent, fall back to the native auxiliary model + `ctx.llm` for note search reranking.
- 兼容说明：将已有 `0.3.0-rc.1` DSH 实例升级至 `0.4.0-alpha.1` 会对 `workspace.json` 与 `schedule.json` 执行单向 v3 升级，升级前请先备份 `runtime/harness`。
  Compatibility note: upgrading an existing `0.3.0-rc.1` DSH instance to `0.4.0-alpha.1` performs a one-way v3 migration of `workspace.json` and `schedule.json`; back up `runtime/harness` first.

## 0.15.7

- 新增两阶段知识入库与认知冲突雷达（`corilo_notes_stage_draft` 暂存 `inbox/`、`corilo_notes_check_conflicts` 冲突检测、`corilo_notes_promote_draft` 带预览、版本校验、frontmatter 合并与可选 `archive_superseded` 归档转正），并在客户端增加快速入口。
  Add two-stage knowledge ingestion and a cognitive conflict radar (`corilo_notes_stage_draft` into `inbox/`, `corilo_notes_check_conflicts`, and `corilo_notes_promote_draft` with preview, version checks, frontmatter merge, and optional `archive_superseded` archival), plus client quick actions.
- 新增引用核查与笔记库体检工具（`corilo_notes_verify_citations` 支持精确/多行归一化匹配与越界行号全文搜索；`corilo_notes_diagnose` 支持字节预算检测），并为 `corilo_notes_search` 增加单文件去重多样性与边缘加权排序（未改变顺序时返回 `ordering: "diversified"`）。
  Add citation verification and library health diagnostics (`corilo_notes_verify_citations` with multiline normalized matching and out-of-range fallback; `corilo_notes_diagnose` with byte budget caps) and per-file search diversity plus edge-weighted ordering (returning `ordering: "diversified"` unless reranking changes order).
- 为可选的 `geminiDecisions` 接入增加发送前确定性脱敏（`redactForDecisions`，移除私钥、令牌、凭据、邮箱、手机号与本机主目录路径）。
  Add deterministic pre-send redaction (`redactForDecisions`) to the opt-in `geminiDecisions` adapter to strip private keys, tokens, credentials, emails, phone numbers, and local home paths.

## 0.15.6

- 新增带版本校验的 `corilo_notes_move`（支持跨目录移动）与 `corilo_notes_trash`（默认移入可恢复 `.corilo-trash/`），打通 `inbox → wiki/archive` 闭环。
  Add version-checked `corilo_notes_move` (including cross-directory moves) and `corilo_notes_trash` (recoverable `.corilo-trash/` by default) to complete the `inbox → wiki/archive` workflow.
- 接入可选（默认关闭）的宿主 `geminiDecisions` 语义重排，在 `corilo_notes_search` 释放读锁后最多重排前 20 条命中，带 3000ms 默认超时、冷却熔断与脱敏日志。
  Add opt-in (disabled by default) host `geminiDecisions` semantic reranking for up to the top 20 `corilo_notes_search` hits after releasing the read lock, with a 3000ms default timeout, cooldown circuit-breaker and sanitized logging.

## 0.15.5

- 在导师对话中精读整篇笔记时，先将内容追加到草稿，确认后再发送。支持从 Tutor 转存独立 Markdown 文件，保留已有同名文件。
  Add a full note to the tutor chat draft for review before sending. Save a learning record as a separate Markdown file without overwriting existing notes.
- 改进双语提示、复选框显示、键盘操作和窄屏布局。
  Improve bilingual prompts, checkbox rendering, keyboard navigation and narrow layouts.

## 0.15.4

- 全面融入 DSH `0.3.0-rc.1` 主对话流与设置中心：新增 `/note` 零 token 快速记录至 `Later.md` 与近期笔记选择弹窗、`@` 笔记引用（支持 `@note:`/`@笔记:` 前缀与 2 层目录钻取）、右侧边栏窗口化笔记预览（含刷新/重试与一键跳转编辑）、划词与文件右键/文档工具栏「存入笔记」、iframe `openNote(path, line)` 冷启动深链，以及并入 DSH 原生设置弹窗的笔记工作区状态页。
  Integrate deeply into DSH `0.3.0-rc.1` chat and Settings: add zero-token `/note` quick capture to `Later.md` and recent-notes picker, `@` note references (with `@note:` prefix filtering and 2-level folder drill-down), windowed right-sidebar note preview (with refresh/retry and jump-to-edit), chat selection and file/document "Save to Notes", cold-start iframe `openNote(path, line)` deep-linking, and a native DSH Settings section.
- 将 `NotesStore`/`WorkspaceStore` 升级为写优先公平读写锁（读/搜并发、写互斥），将 `searchNotes` 改为流式背压喂入 `@vscode/ripgrep` 并修复早退流与 Node 24 异步异常边界，保持 `vendor/filesmd` 与 CSP 零改动。
  Upgrade `NotesStore`/`WorkspaceStore` to a writer-fair reader-writer lock (concurrent reads/searches, exclusive writes) and stream files with backpressure into `@vscode/ripgrep` with hardened early-close and Node 24 error teardown while keeping `vendor/filesmd` and CSP unchanged.

## 0.15.3

- 采用与 DeepSeek Harness `--dsw-*` 及其他 Corilo 插件统一的 shadcn/ui (New York) 界面语言重构 Files.md 适配器样式（保持上游 `vendor/filesmd` 零改动），移除纸纹与外框间隙，采用平铺侧栏、1px 发丝边界、52px 粘性工具栏、圆角方框任务勾选框与中性内联代码胶囊。
  Restyle the Files.md adapter layer to the unified shadcn/ui (New York) × DeepSeek Harness `--dsw-*` design grammar without modifying upstream `vendor/filesmd`, replacing paper grain and outer gaps with a flush sidebar, 1px hairlines, a 52px sticky toolbar, rounded-square task checkboxes and neutral inline-code chips.
- 实时将宿主 `body[data-ds-dark-theme]` 亮/暗主题同步至独立工作区 iframe，并在系统深色、DSH 手动浅色下隔离上游暗色变量，保持亮/暗双色高对比度。
  Sync the host `body[data-ds-dark-theme]` light/dark state into the isolated workspace iframe and isolate upstream dark-mode CSS variables when the OS is dark while DSH is explicitly light.

## 0.15.2

- 恢复 0.15.0 的灰绿文件树、图标工具栏和正文排版。保留自适应分栏、冲突时的草稿保护和清晰的已完成项，窄屏工具栏为关闭按钮留出独立的触控区域。
  Restore the grey-green file tree, icon toolbar and reading layout from 0.15.0. Keep responsive split panes, draft protection on save conflicts and legible completed items. Give the close button its own space on narrow screens.

## 0.15.1

- 界面以黑白灰为主，淡蓝色强调选中项和进度。减少重复的分隔线与底色，保留清晰的键盘焦点。
  Use monochrome surfaces and actions with light blue highlights for selection and progress. Reduce dividers and keep keyboard focus visible.
- 提高正文与已完成项的可读性，按可用宽度排列双栏。优化新建、文件树与移动抽屉，副栏遇到保存冲突时保留草稿并对准原笔记。
  Improve text and completed-item contrast and fit both panes to the available space. Refine note creation, tree selection and mobile navigation. A conflict in the secondary pane keeps its draft open against the correct note.

## 0.15.0

- 其他面板可通过工作区接口在根目录新建指定名称的 Markdown 副本。复用笔记写入队列，遇到同名文件要求改名。
  Panels can create named Markdown copies in the workspace root. The shared Notes queue rejects existing filenames.

## 0.14.0

- 仅支持 Files.md。旧界面配置在启动前须移除。保留显式待办导入和备份恢复工具。
  Files.md is the only interface. Remove obsolete interface settings before startup. Explicit task import and backup recovery remain available.

## 0.13.0

- 仅支持 DSH `0.3.0-rc.1` 和宿主提供的 React 19。需要 Node.js `^24.22.3 || >=26.13.1`。
  Requires DSH `0.3.0-rc.1`, host-provided React 19 and Node.js `^24.22.3 || >=26.13.1`.

## 0.12.0

- 编辑页默认在 `inbox/` 新建笔记，文件夹菜单仍在所选目录新建。重新打开知识库时恢复主编辑器的笔记、光标和滚动位置。手机文件列表在笔记成功打开后收起。
  New notes default to `inbox/`. The folder menu uses the selected directory. Reopening a library restores the main note, cursor, and scroll position. The mobile drawer closes after the selected note opens.

## 0.11.1

- 移除窄屏编辑页顶部的「文件」按钮和对应留白。文件树可从左侧边缘打开。
  Removes the Files button and its reserved space above the editor on narrow screens. Open the file tree from the left edge.

## 0.11.0

- DSH 宿主及其共享库（`@deepseek-ai/dsh`、`dsh-tools`、`schemastery`、`dsh-home-paths`）改为 peer 依赖：装进已有的 DSH 时复用宿主，不再嵌套一份；版本不符时 npm 直接报错。单独安装时 npm 仍会自动装上固定版本的宿主，安装步骤不变。
  DSH and its shared libraries (`@deepseek-ai/dsh`, `dsh-tools`, `schemastery`, `dsh-home-paths`) are now peer dependencies: installed next to an existing DSH they reuse the host instead of nesting a second copy, and a version mismatch fails at install. A standalone install still gets the pinned host from npm, so the steps are unchanged.
- 移除经典笔记页（破坏性变更）：`interface: classic` 不再有效，启动时记录一条警告并改用 Files.md；仅为经典页服务的 HTTP 接口（list/browse/search/read/create/save/rename）一并删除，`identity`、工作区接口和 Agent 工具保持不变。客户端不再打包 CodeMirror 6 和 markdown-it，客户端包由约 1.3 MB 降到约 25 KB（已压缩）；安装包去掉了从不加载的 Files.md 演示图片、欢迎页、离线页等；工作区静态资源带版本号并可被浏览器长期缓存，重新加载不再重复下载。
  Removed the classic notes page (breaking): `interface: classic` no longer selects it; the plugin logs one warning at startup and uses Files.md. HTTP endpoints that only served the classic page (list/browse/search/read/create/save/rename) are gone; `identity`, the workspace API and the Agent tools are unchanged. The client bundle no longer includes CodeMirror 6 or markdown-it and is minified (about 1.3 MB down to about 25 KB). The package no longer ships Files.md demo images, the welcome page, offline files and other assets that are never loaded. Workspace assets are versioned and cached by the browser (`immutable` when the version matches, ETag/304 otherwise), so reloading no longer downloads them again.

## 0.10.7

- 文件树顶部工具栏不再遮住外壳颗粒；所有文件显示文件图标，根目录文件与同级文件夹对齐；任务清单的勾选框改用 Forest 样式，不再显示 Files.md 自带的蓝色和橙色。
  The file tree toolbar no longer covers the shell grain. Every file shows a file icon, and root files line up with folders at the same level. Task checkboxes use the Forest style instead of Files.md's blue and orange.

## 0.10.6

- 采用 Forest 视觉语言。文件树位于灰绿外壳，Files.md 编辑区、分栏和经典界面使用统一的颜色、圆角和排版，跟随 DSH 明暗设置。Markdown 和附件继续使用原有格式。
  Adopts the Forest visual language. The grey-green shell surrounds the file tree, and the Files.md editor, split panes, and classic interface share the new palette, corners, and typography. The theme follows DSH. Existing Markdown and attachments keep their formats.

## 0.10.5

- 笔记文件树使用目录元数据。首屏读取当前笔记的正文，附件按引用加载。保存继续核对读到的文件版本，移动和删除也会检查所选文件是否已变化。
  The note tree uses directory metadata. The first view reads the current note, and attachments load when referenced. Saves check the version read from disk, and moves and deletions check for changes to the selected file.

## 0.10.4

- 笔记面板在首次打开较慢时持续显示加载提示，直到文件列表和当前笔记加载完成。移除常驻保存提示，保存失败或冲突时在编辑器下方显示处理操作。
  The Notes panel shows a loading message during slow starts until the file list and current note load. Save failures and conflicts show resolution actions below the editor.

## 0.10.3

- 手机上打开文件列表时，列表改为盖在笔记上的抽屉，点外侧或打开一个文件即收起；此前文件列表与正文并排，正文被挤到约 100 像素宽。
  On phones the file list is now a drawer over the note that closes when you tap outside it or open a file; it used to sit beside the note and squeeze it to about 100 px.
- 进入笔记页不再在左上角闪一行“正在打开工作区…”：页面加载时就提前确认界面模式并记住，之后每次进入直接显示，后台再核对一次；首次确实较慢时（超过 0.4 秒）才显示带样式的提示。Files.md 状态栏的“正在打开工作区…”同样延后 0.4 秒出现。知识库切换等错误照常提示。
  Opening Notes no longer flashes "Opening workspace…" in the top-left corner: the interface mode is checked as soon as the page loads and remembered, so later visits render at once while it is re-checked in the background. A styled hint appears only if the first load takes longer than 0.4 s; the Files.md status bar waits 0.4 s too. Errors such as a changed library still show.

## 0.10.2

- 改为固定兼容 DSH 0.2.2-rc.5（Node.js ≥24.9.0 不变）。rc.3→rc.5 的宿主改动集中在网页搜索、DeepSeek 模型接入和新增的内容拒绝错误码，本包用到的接口未变；锁文件只更新 DSH 包。在 rc.5 上不再因版本要求被宿主拒绝。数据格式不变，无需迁移；rc.3 实例请继续使用上一版本。
  Now pinned to DSH 0.2.2-rc.5 (Node.js ≥24.9.0 unchanged). Host changes from rc.3 to rc.5 are in web search, DeepSeek model access and a new content-refused error code; the interfaces this package uses are unchanged, and the lockfile only updates DSH packages. The host no longer rejects it on rc.5. Data formats are unchanged, so no migration; rc.3 instances should stay on the previous version.

## 0.10.1

- 更新中英文管家守则，允许在 `raw/` 中新增外部资料的原文副本。在确认原文副本和 wiki 文章均已保存后，再移除已获准归档的收件箱条目。
  The bilingual steward templates allow adding source copies to `raw/`. Remove an approved inbox item after verifying that both the source copy and the wiki article were saved.
- 仓库新增中英文外脑试用指南，涵盖模板、固定版本的 wiki 技能、早间简报和晚间回顾。
  The repository adds bilingual trial guides for the template, the pinned wiki skill, the morning brief and the evening review.

## 0.10.0

- 启动时把笔记根目录登记为 DSH 工作区（可选的宿主 `workspaceController` 服务；幂等，失败仅警告，缺失时行为不变；两种界面均登记）。新增 `templates/AGENTS.md` / `AGENTS.en.md` 管家守则模板，需用户审阅后自行复制到笔记根目录，插件不会自动写入。
  On apply, the notes root is registered as a DSH workspace (optional host `workspaceController` service; idempotent, failure only warns, unchanged when absent; both interfaces). Added `templates/AGENTS.md` / `AGENTS.en.md` steward-rules templates to review and copy into the notes root yourself; the plugin never writes them.

## 0.9.0

- 笔记面板只用于查看和编辑笔记：不再显示收集页和侧栏「收集」入口，去掉工作区顶部的 Agent 按钮。上游打开收集页的各条路径（启动、空闲计时、快捷键、删除当前笔记）改为保持或打开笔记。磁盘上已有的 `Chat.md` 不删除、不改动。
  The notes panel is for reading and editing only: no capture page or capture tree entry, and no Agent button in the workspace. Upstream paths that opened the capture page keep or open a note instead. An existing `Chat.md` is left untouched on disk.
- 移除 Agent 的 `corilo_notes_capture`（收集）工具、`capture` 接口和存储方法，工具由八个减为七个；磁盘上的 `Chat.md` 与已有收集内容不受影响。
  Removed the Agent `corilo_notes_capture` tool, the `capture` route and store method (eight tools become seven); an existing `Chat.md` and its contents are untouched.
- 工作区打开上次查看的笔记，没有则打开最近修改的笔记；资料为空时显示「新建笔记」。
  The workspace opens the last note read, else the most recently changed one; an empty library offers "New note".
- 配色与待办统一：暖灰侧栏、白色正文、单一蓝色强调，替换原主题的高对比蓝／橙／荧光绿；浅深色均适配。
  Colours match the task planner (warm grey sidebar, white page, one blue accent), replacing the high-contrast blue/orange/lime accents, in light and dark.

## 0.8.0

- 修复 Files.md 图片资源被当作文本转码、浏览器无法解码的问题（如收集页空状态图标）。图片、字体等二进制资源现在原样返回。
  Fix Files.md images being re-encoded as text and failing to decode (for example the capture empty-state icon). Binary assets are now served byte for byte.
- Files.md 界面文案跟随 DSH 语言：工具栏提示、收集输入框与空状态、收集条目操作、右键菜单、原生对话框，以及侧栏的「收集」「日记」系统项。vendor 文件保持原样，笔记名与正文不翻译。收集条目操作按钮补充无障碍名称。
  Files.md interface strings follow the DSH language at runtime; vendor files are unchanged and note names/contents are never translated. Capture actions gain accessible names.
- 工作区默认打开收集页。新笔记按界面语言命名为「未命名」/「Untitled」，并选中占位标题，直接输入即可命名。
  The workspace opens on the capture page. New notes are named 未命名/Untitled with the title selected, so typing names the note.

## 0.7.1

- 将 CodeMirror、Lezer、DOMPurify 与 markdown-it 移为构建依赖，移除未使用的 `uuid`。生产安装继续使用已构建的客户端。
  Move CodeMirror, Lezer, DOMPurify and markdown-it to build dependencies and remove the unused `uuid` dependency. Production installs use the bundled client.
- 整理中英文安装指引，保留 DSH 版本、Files.md 与 classic 兼容性。
  Refresh both installation guides with the same DSH pin and Files.md/classic compatibility.

## 0.7.0

- 自有工作区与 classic 界面跟随 DSH 中英文设置，语言切换保留草稿及编辑器状态；补齐双语安装文档与英文 CLI。
  Owned workspace/classic UI follows DSH Chinese/English settings while preserving drafts and editor state; add bilingual installation docs and English CLI output.

- 提供固定 Files.md 工作区、宿主文件适配、版本冲突保护及原生 Agent 接入。
  Provides the pinned Files.md workspace, host file adaptation, version-conflict protection, and native Agent integration.
- 保留 classic 界面与现有配置兼容，不自动迁移用户数据。
  Retains the classic interface and existing configuration compatibility without automatically migrating user data.
- 当前构建固定兼容 DSH 0.2.2-rc.3，Node.js ≥24.9.0。
  The current build is pinned to DSH 0.2.2-rc.3 and Node.js ≥24.9.0.
- 当前分发渠道为本地 tgz；包保持 private，尚未公开发布 npm。
  Distributed as a local tgz; the package remains private and has not been publicly published to npm.
