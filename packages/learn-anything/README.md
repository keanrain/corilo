# Learn Anything · 学习导师

**简体中文** | [English](README.en.md)

在 DeepSeek Harness（DSH）中选「Tutor」，就可以从手头的问题开始。临时想弄懂一句 SQL，可以直接问。想学到能独立做一份报表，可以把样例和目标交给导师，自己改查询、比对结果，下次从未解决的地方接着做。

[安装](#安装) · [SQL 微实验](#sql-微实验) · [学习记录存储与迁移](#学习记录存储与迁移) · [从个人助理继续学习](#从个人助理继续学习) · [开发](#开发)

## 安装

这是 `@corilo/learn-anything@0.4.0-alpha.17` 的本地构建说明。使用已有的 **DSH `0.4.0-alpha.1` Web profile**、Node.js `^24.22.3 || >=26.13.1` 和 pnpm。需要跨插件操作时，请用同一提交的源码分别构建并安装对应插件。

升级前先停止访问工作区的服务，备份原 DSH profile、会话和完整工作区。旧版 DSH 及插件留在原处，在副本中先检查旧课、笔记与提醒。请勿让两个版本同时写同一工作区。若有自定义 profile 补丁，先核对是否仍引用旧考官、校验员、题卡或旧设置。

在 Corilo 仓库根目录构建。将最后一条命令中的 `web` 和绝对路径换成实际值。

```sh
npm run setup:learn-anything
npm run build:learn-anything
npm run pack:learn-anything
dsh plugin --profile web add /absolute/path/corilo-learn-anything-0.4.0-alpha.17.tgz
```

重启该 DSH 实例后，可直接在左侧栏打开「学习」总览面板新建或继续学习主题（有到期回访时左侧栏会显示待复习主题数），也可以在任意工作区新建会话并选择唯一的学习预设「Tutor」(`learn-tutor`)。模型、权限和会话沿用 DSH 的配置。插件不创建专用 profile，不改默认预设或会话日志。

启用插件后，切换对话时会收起顶部灵动岛的会话面板。点击灵动岛可手动展开。右侧 Tutor、文件和终端标签页保持原有行为。

## 怎么一起学

- **想先试试**，可以说「先让我写，只在我卡住时给一个方向」。想看做法就说「直接完整示范」。只有一个问题也可以说「这次只解释，不建课、不记笔记」。
- **准备下次接着做**，可以说「今天到这，记下做过的事、文件路径和下次要试的边界」。下次打开右侧「Tutor」顶部的「接着上次学」。先试再看折叠线索。展开后用按钮继续，导师会收到已查看线索的提示。
- **保留自己的发现**，点路线中的知识点查看「学习记录」与来源。「在对话中更正」只填入更正请求，补充内容后由你发送。学徒验证使用这里保存的讲解。未安装 Notes 时仍可复制、导出单篇或整课 Markdown。路线和各知识点记录分开校验版本，分别限 180,000 个 UTF-8 字节。
- **回访**，有到期项时可点输入框附近的入口，做一次约 30 秒的情境判断。也可以输入 `/review`，按名称选择知识点，在路线中点「30 秒回访」。未支持选择器的宿主会显示复习摘要。你也可以跳过回访。

输入框已有草稿或附件时，回访和续学按钮只会追加文字，保留原内容，等你检查后发送。行动卡会先预览要发的内容。收起右侧路线后，切换学习主题不会强制打开它。隐藏阶段栏只影响当前对话，本页切回来仍会保持隐藏。

关闭 DSH 的学习标签后，在同一网页重开同一导师会话，可继续编辑草稿。草稿只保存在当前页面内存中，刷新或离开网页前请保存或下载。其他窗口已保存修改时，先比对冲突再继续。

导师替换路线、修改状态或验收标准、改写已有笔记或删除条目时也会核对版本。追加笔记可以合并。请给新知识点分配新 ID。导师恢复已移除的节点需提供原 ID、原名和 `restore: true`。改写终局任务会重置全部标准的达成状态和备注，改写单条标准只重置该条。

试试说「围绕模型部署，给我出一道五选一」。在题卡上点选、改选再提交。选项获得焦点时，也可按 A–H 或 1–8 选择，按回车提交。可以看提示、直接听讲解或跳过。提示收起后仍标记为用过。展开作答记录可查看原题和自己的回答。未提交的题卡草稿只保留在当前网页中，刷新后会清空。

导师提供 10 个核心学习工具；当宿主提供子代理与终端能力时，还会注册 4 个扩展工具（共 14 个）。文件、命令、预览和原生问题面板由 DSH 提供。需要确认学习方向或题卡未能打开时，导师使用原生问题面板。

| 工具 | 用途 |
|---|---|
| `learn_map` | 查看或调整路线、终局任务和续学位置 |
| `learn_note` | 读写知识点的学习记录、导出 Markdown |
| `learn_review` | 查询到期项、记录表现、设置每日提醒 |
| `learn_question` | 让学习者单选、多选或自由作答，等候真实回答 |
| `learn_feedback` | 结合本轮实际回答讲解，可展开参考思路。提问、讲解本身不写进度 |
| `learn_visual` | 翻卡回想、先猜再看概念归类、逐步推演或并排对照 2–4 列。自评只在本地显示 |
| `ingest_material`、`material_list` | 导入教材或仓库，查看目录 |
| `material_search`、`material_read` | 按关键词检索，读取原文后引用块号 |
| `material_preread` | 借 DSH 子代理粗读长材料结构，起草起步小路线（只读，不替代 `material_read`） |
| `learn_apprentice` | 教回学徒：让只懂学习者讲解的子代理做新题并由专家分档指出缺口（只读，不写进度） |
| `learn_terminal_list`、`learn_terminal_read` | 查看学习者在右侧栏「终端」中自己运行的命令输出（只读） |

材料支持工作区的 PDF、EPUB、TXT、Markdown、本地仓库目录或无内嵌凭据的 HTTPS Git URL。远程仓库导入会联网浅克隆默认分支，记录提交，不运行仓库代码。重复导入时，内容改变会产生新材料 ID，旧引用保留。检索用 BM25 排序。引用如 `m-ab12#3` 会检查原文块存在，仍需对照原文判断结论是否成立。

## 安排下一次学习，保存学习记录

在同一 DSH Web profile 里安装对应插件后，学习面板会显示以下入口。两项操作都要手动确认。

- 在「接着上次学」或当前知识点卡片上点「加入待办」。修改标题，选今天、明天或其他日期，点「新建待办」。默认安排在本地时间的明天，属于全天任务。选「收集箱」或清空日期可暂不排期。提醒在 Todos 中另设。任务说明带上课程和知识点，折叠线索留在导师里。
- 在对话中点「查看与保存」，或在学习记录中点「存到笔记」。核对 Markdown 预览和文件名，再点「新建笔记」。只复制当前知识点的笔记和来源。若有同名文件，需要换名才能新建。保存成功后点「打开笔记面板」查看副本，以后直接在 Notes 里查找和编辑。修改不会回写导师。

修改目标或切换学习步骤后，可在学习路线里找回原来的待办草稿。核对标题、日期和原步骤，再选择「按原步骤新建待办」或取消。复习、纠错和学徒练习遇到同名知识点时，输入框会带上章节和章内序号。

若学习记录的来源在预览后发生变化，单篇转存会保留文件名并更新预览，重新确认后才写入。知识点移出路线后，从历史对话卡片仍能只读查看并下载原记录。尚未转存的草稿可在学习路线里下载备份或丢弃。

如需保留整课资料，请下载整课 Markdown。单篇和整课下载都包含历史归档和学习证据。导师不保存笔记文件的路径，也不会跟踪文件移动。已经转存的文件仍在原笔记库。

若结果未确认，请先去目标面板核对，再返回草稿。若文件已经生成，请直接在 Notes 中打开，取消原草稿。「加入待办」需要支持请求编号的 Planner v3。原样重试沿用草稿的请求编号，修改提交内容后使用新编号。服务只缓存最近 500 次带编号的创建，重启后缓存清空。切勿直接重试已成功的操作。升级前请先保存旧页面里未提交的内容，刷新会清空内存中的草稿。

## SQL 微实验

试着说「请用合成订单练习统计付费买家，注册用户按账号去重，游客每笔付款各算一人。让我先写查询」。下面是一个可在 SQLite 里单独运行的起点。

```sql
WITH orders(customer_id, status) AS (
  VALUES ('A','paid'), ('A','paid'), ('B','paid'), (NULL,'paid'),
         (NULL,'paid'), ('C','refunded')
)
SELECT COUNT(DISTINCT COALESCE(customer_id, 'guest')) AS buyers
FROM orders WHERE status = 'paid';
```

去掉第二笔游客付款再加回来。为什么结果两次都是 3？试着让查询在一位游客、两位游客和没有付款记录时分别返回 3、4、0。

<details>
<summary>展开一个参考解法</summary>

将上面的聚合表达式换成 `COUNT(DISTINCT customer_id) + COUNT(*) - COUNT(customer_id)`。第一项统计注册账号，后两项的差统计游客订单。空表时三个计数都是 0。把所有游客填成同一个值会把多笔游客单合并。

</details>

实作文件放在 `playground/` 等普通目录。导师使用 DSH 的 Bash 或 PowerShell 沙箱，执行取决于宿主权限和可用的系统后端。部分容器会限制嵌套沙箱，DSH 无法隔离命令时会拒绝执行。遇到这种情况，请保留现有权限设置，用本地 SQLite 核对合成样例，并区分本地结果与导师实际运行的结果。

导师工具会拦截直接指向 `.learn/` 的 `write`、`edit` 和一些明显的 Shell 写入。此版沙箱没有针对 `.learn/` 的子目录禁写规则，命令文本检查无法覆盖间接脚本或子进程。使用受信任的工作区，检查 DSH 权限和审批，定期备份。

## 怎样看进度

「用得顺」可由你自评。SuperAgent 的已证实数量只统计未跳过且 `capability.verified` 为真的节点。新证据由导师根据会话或作品报告谁做了什么、得到多少帮助和回忆难度。宿主据此更新记录，无法独立核实作品作者或新情境的难度，导师也可能误判。

- 独立解决实质不同的新问题，当天就可证实迁移。通过间隔回访首次证实时，需要已有独立表现、相隔至少 24 小时、近期没有受助或遗忘，且本次独立成功。
- 自述、提示后完成和完整示范都不能新增独立验证。后续求助保留已达到的能力峰值。完整示范不计回忆成绩。若先实际尝试却忘了，再看示范，前一次遗忘单独记入间隔复习（FSRS）。
- 首次独立完成或迁移通常会建立复习卡。到期项显示在学习面板中，不触发顶栏运行提示。**只有明确要求每日提醒并指定时间，导师才会通过 DSH Schedule 创建或恢复提醒。** 例如「每天 19:15 提醒我复习」。新提醒使用宿主本地时区。已有提醒可在 DSH 中暂停或删除，日常学习不会更改或重建提醒。

每个知识点最多保留 30 条可见证据。移出列表后，另保留最多 256 个请求 ID 的哈希和最多 256 个五分钟内的内容哈希。重试时复用原请求 ID。超出保留范围后不能保证去重。

## 可选的辅助决策（Gemini Decisions / DSH 原生辅助模型）

[顶层插件](cordis.patch.yml) `learn-anything-ui`（`@corilo/learn-anything`）的默认配置是 `useDecisions: false`、`decisionsIncludeRepoBlocks: false`、`decisionTimeoutMs: 3000`。也可以直接在左侧「学习」面板的辅助决策设置中切换开关、调整超时并查看最近调用状态；更改会保存到主题根目录旁的 `decisions.json`。关闭时插件不向该辅助服务发送数据。正常导师对话、工具结果、联网检索和远程仓库下载仍遵循各自的 DSH 与网络配置。

显式开启后，优先使用宿主提供的 `geminiDecisions`；若宿主未提供，则回退至原生 `@deepseek-ai/dsh-auxiliary-model`（槽位 `corilo-learn-decisions`，可在 DSH 插件设置页选择模型）+ `ctx.llm`。该能力用于候选材料重排、独立表现复核和易混节点筛选。查询、非仓库教材片段、节点直觉、表现摘要、作品路径和近期对话可能含手动粘贴的源码或敏感信息。导入的仓库块还需单独开启 `decisionsIncludeRepoBlocks`。**私有或敏感项目建议保持关闭。**

插件不存储该服务的密钥。服务缺失、结果异常或超时会记录警告日志并回到本地排序与导师记录。标准安装未发现伴生服务，本次仅用模拟服务测试接口，未验证真实 Gemini 的效果。

## 从个人助理继续学习

在同一 DSH Web profile 安装 [SuperAgent](https://github.com/keanrain/corilo/tree/main/packages/superagent) `0.9.1`，绑定并授权主对话。在主对话说「建立统计学学习主题」「继续统计学」或「统计学学到哪了」，与左侧栏「学习」总览面板共用同一套主题登记库。点「进入学习」或「30 秒回访」打开导师。默认继续原会话，也可选择「新开对话」。到期复习优先显示，续学位置单独保留。在 Agent 侧，只有获授权并绑定的主对话可以使用这组主题工具。共享参与者发言后，该轮停用学习工具。

未设置 `CORILO_INSTANCE_ROOT` 或 `topicsRoot` 时，统一默认使用 `$DSH_HOME/corilo-learn-anything/topics`（未设 `DSH_HOME` 时为 `~/.dsh/corilo-learn-anything/topics`）。`topics.sqlite` 保存登记和请求回执，新主题各用 `<topicId>/`，改名保留原目录。备份登记及所引用的工作区。也可显式指定绝对路径 `topicsRoot`，或使用 `corilo-learn-store import-topic --from <dir> --name <title> [--apply]` 将旧工作区 `.learn/` 迁入独立主题。默认部署允许管理员在 profile 补丁中登记历史笔记工作区，保留原有课程和材料。

```yaml
- id: learn-anything-ui
  config:
    existingTopics:
      - name: 统计学
        cwd: /absolute/path/to/legacy/notes
        # sessionId: 已有导师会话的 ID，可省略
```

只有明确要求把现有每日提醒转到 SuperAgent 主对话时，才会更新其目标。暂停状态保留，删除或自定义的提醒不改，到期或正在投递时暂缓。学习数据与 Notes、Todos 分开，Markdown 由你决定是否复制到其他地方。

## 学习记录存储与迁移

经新版 Corilo 启动器管理时，`CORILO_INSTANCE_ROOT` 指向实例根目录。主题索引在 `data/learning/topics.sqlite`，学习记录在 `data/learning/topics/<id>/learner.sqlite`，练习和教材仍在 `learning/<id>/`。保留两边的 `.corilo-topic` 配对文件。运行下方离线工具时，传入相同的环境变量和原工作目录。先停服并按[实例指南](https://github.com/keanrain/corilo/blob/main/launcher/README.md)备份两边。已有独立主题目录请先按原配置使用。

独立安装的空工作区首次写入学习记录时创建 `.learn/learner.sqlite`。沿用 v0.3 的 SQLite 版本 1，启动不升级表结构。旧模型和记忆卡保留在原记录里，可在学习记录中展开只读档案。旧版熟练度按兼容规则映射，已有新版记录直接读取保存的验证标志。

学习记录仅使用 SQLite。若工作区只有旧 JSON／JSONL 记录，插件和评测工具都会停止访问。请先按下方步骤预览并显式迁移。`.learn/.backend.json` 标识 SQLite 实例，数据库缺失、身份不符、损坏或版本不兼容会停止访问。SQLite 按修订号校验并在一次事务中提交学习记录与复习排期。

**迁移、导出、恢复或还原前停止所有使用该工作区的服务，备份完整工作区及所需的 DSH 数据。** 保留 `.backend.json`、数据库和仍存在的 `-wal`、`-shm`、`-journal` 文件。运行中不要只复制主库。教材位于 `.learn/materials/`。以下备份与导出仅覆盖学习记录，不含教材、练习作品、DSH 会话、凭据或外部提醒任务。

### 显式迁移

以下命令在源码的 `packages/learn-anything/` 运行。已安装时也可以在 profile 目录用 `pnpm exec corilo-learn-store` 替代 `npm run store --`。先预览，核对后再决定是否执行带 `--apply` 的命令。

```sh
npm run store -- migrate --workspace /absolute/learning-workspace
npm run store -- migrate --workspace /absolute/learning-workspace --apply
```

工具校验临时库完整性和导入导出一致性，拒绝覆盖现有库。原 JSON／JSONL 保持不变，另存于 `.learn/migrations/<id>/legacy/`，同级 `manifest.json` 和 `receipt.json` 记录摘要与完成情况。迁移后只更新 SQLite，旧文件不再同步。

### 导出、首次建库与迁移恢复

把当前 SQLite 学习记录导出到全新目录，得到 `.learn/` 形式的 JSON／JSONL 和 `learner-export.json`。需回退时先保留当前库，在独立工作区核验导出并另行还原教材。不要删除数据库来回退到过时的旧文件。

```sh
npm run store -- export --workspace /absolute/learning-workspace --output /absolute/new-export
```

仅在建库或迁移中断时使用 `recover`。先只读预览，确认后再应用。

```sh
npm run store -- recover --workspace /absolute/learning-workspace
npm run store -- recover --workspace /absolute/learning-workspace --apply
```

- `.learn/.initialization.json` 标识首次建库。恢复会校验并发布完整候选库或确认已发布库，二者均不存在时仅清理标记。若后来出现旧版记录，保留现场人工核查。
- `.learn/.migration.lock` 标识旧数据迁移。未发布则中止并归档暂存库及日志，已发布则核对完整性、快照和源文件摘要后确认。
- 应用时持有跨进程互斥锁，进程退出后释放。不要删除或替换 `.learn/.recovery-lock.sqlite`。若进程仍在运行、标记重叠、文件别名未知或数据已变化，保留全部文件人工检查。

## 开发

在源码 `packages/learn-anything/` 中运行。改动客户端后执行 `npm run build` 更新提交的 Web 包。宿主测试需 pnpm 和指定版本 DSH，可设置 `LEARN_ANYTHING_DSH` 指向其 `lib/bin.js`。浏览器测试还需仓库 `requirements-dev.txt` 中的 Python 依赖和 Playwright Chromium。

| 命令 | 用途 |
|---|---|
| `npm test` | 工具、存储、客户端、语言包和构建一致性 |
| `npm run test:boot` | 真实 DSH、模拟模型和模拟辅助服务，覆盖默认关闭与显式开启 |
| `npm run test:browser` | 真实 DSH Web、模拟模型的浏览器回归 |
| `npm run eval:mock` | 用合成数据和模拟模型检查教学协议 |
| `npm run eval` | 用真实 `DEEPSEEK_API_KEY` 向模型发送合成对话，可能产生费用 |
| `npm run eval:outcomes` | 本地汇总经审核的脱敏事件。输入格式和 `--as-of` 见源码 `eval/README.md`，不自动采集或上传遥测 |

设置 `LEARN_ANYTHING_ARCHIVE` 为本地安装包的绝对路径，启动和浏览器测试就会安装该包。四插件浏览器测试还可同时指定 `SUPERAGENT_ARCHIVE` 的绝对路径。设置 `LEARN_REQUIRE_SANDBOX=1` 可要求 SQL 在 DSH 沙箱内成功运行。模拟结果不能证明真实模型教学质量、跨周学习效果或用户回访率。
