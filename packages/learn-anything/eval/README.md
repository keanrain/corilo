# Learn Anything 评测

## 对话和工具

在插件目录使用 Node.js 24.22.3 和 pnpm。安装好仓库的 Notes 依赖，或将 `LEARN_ANYTHING_DSH` 指向 DSH 0.4.0-alpha.1 的 `lib/bin.js`。每个场景启动独立的临时 Web profile，结束后清除工作区、会话和请求。只使用合成学习者和合成材料。

- `npm run eval:mock` 用本地模拟模型跑真实宿主，检查工具、可见回答及实际落库。固定剧本能发现协议回归，无法衡量教学水平。
- `npm run eval:mock -- --case interpretive` 单跑一个剧本。可选名称为 `choice`、`answer`、`direction`、`learner`、`skilled`、`demo`、`stop`、`forgot`、`copied`、`conceptual`、`interpretive`、`craft`。
- `npm run eval` 通过环境中的 `DEEPSEEK_API_KEY` 固定请求 DeepSeek V4.1 Flash（`deepseek-flash`），会产生费用。首次使用可加 `-- --case demo`。带上 `-- --companion /absolute/path/to/trusted-service.mjs` 会在隔离进程中额外加载指定的 Cordis 服务，开启 `useDecisions`。只使用受信任、可自行取得授权的本地服务。DSH 标准包未附带该服务。真实模型的生成存在随机性，请重复采样并人工核对。
- `LEARN_REQUIRE_SANDBOX=1 npm run eval:mock` 要求 DSH 成功运行命令。未开启严格模式时，只有宿主明确拒绝无沙箱执行才允许标为 `unavailable`。真实模型的 SQL 实作检查始终要求沙箱输出。独立的 `node:sqlite` 对照只运行固定的合成查询。
- `node eval/material-search.mjs` 在合成教材上检查本地检索结果和耗时。
- `npm run eval:apprentice` 用 `eval/apprentice-cases.json` 的 20 个合成案例（程序 11、概念 4、手艺 5）评估教回学徒：每例分别给“删掉一条关键规则”和“完整”两版讲解，走产品里的 `runApprentice`（同一提示词、引用核对与 must/consider 分档），再由同一模型按标准答案评分。固定使用 DeepSeek V4.1 Flash（`deepseek-flash`）、1 轮，约 40 次试验，会产生费用。它用直连 API 替代 DSH spawn，只衡量提示词质量；真实子代理链路由 `native_abc_browser.py` 验证。可加 `-- --domain craft`、`-- --repeats 2`、`-- --out result.json`。

程序场景覆盖两笔游客单、熟手、完整示范、中止、忘记和照抄。隔日回访用预置的历史时间。其他场景检查概念模拟、原文块引用和真实改稿。追问次数和术语检查只供筛查，需人工判断引导是否合适。验收还应检查导师是否过早透露答案、是否真的理解学习者做过什么。

### 提问与直接作答

同样涉及权重量化和算子融合，检查导师能否根据学习者的要求选择正确的交互方式。

- `choice` 要求导师出五选一。检查一次 `learn_question`，合成学习者选择「计算与优化层」后，`learn_feedback` 必须引用同一题。聊天正文不能重复排列选项或让学习者手打字母。
- `answer` 由学习者提供题目，要求导师仅回复一个字母。检查回复为 B，且没有反向出题。
- `direction` 让学习者选择学习起点。检查 DSH 原生 `ask_user_question` 返回了学习者选择的「工程视角」。

命令行评测通过 DSH 原生提问服务模拟选择，未打开网页时也能完成等待。没有预设回答的普通问题会被跳过，评测驱动不处理审批。固定剧本仅验证交互协议。要检验真实模型能否自主选择工具，可在具备授权和凭据时执行 `npm run eval -- --case choice`，并分别复测 `answer` 和 `direction`。界面操作由 `npm run test:browser` 独立验证。

## 线下观察

`npm run eval:outcomes` 只展示合成样例。使用经同意、已脱敏的 JSON 数组或 JSONL 事件，可执行以下命令。插件不会自动收集观察资料。

```sh
npm run eval:outcomes -- /path/to/audit.jsonl --as-of 2026-02-09T00:00:00Z
```

同一学习者和主题用稳定的匿名 `scope`。每个事件使用该范围内唯一的 `id` 和带时区的 ISO 时间 `at`。所有标识符只用英文字母、数字、点、下划线、冒号和短横线，最多 120 字符。禁止写入姓名、原话、教材文本、私有路径或密钥。

```jsonl
{"scope":"a","id":"1","at":"2026-02-01T00:00:00Z","type":"start","useDecisions":false}
{"scope":"a","id":"2","at":"2026-02-01T00:01:10Z","type":"action","turn":2}
{"scope":"a","id":"3","at":"2026-02-01T00:10:00Z","type":"attempt","kpId":"k","taskId":"x","transfer":true,"novel":true,"assisted":false,"passed":true,"loggedKind":"transfer"}
{"scope":"a","id":"4","at":"2026-02-02T01:00:00Z","type":"return","voluntary":true,"resumedAt":"2026-02-02T01:00:40Z"}
{"scope":"a","id":"5","at":"2026-02-08T00:10:00Z","type":"attempt","kpId":"k","taskId":"y","transfer":true,"novel":true,"assisted":true,"passed":true,"loggedKind":"guided"}
```

| 指标 | 定义 |
|---|---|
| 首次动手 | `action.turn` 是学习者从进入会话到首次有效操作、改稿或判断的轮数，从 1 计。报告有观察值的均值和数量。 |
| 求助后误记独立 | 人工标注为受助且完成的尝试中，存为 `independent` 或 `transfer` 的比例。`loggedKind` 来自落库记录，也可为 `guided`、`recall` 或 `unrecorded`。 |
| 延迟独立迁移 | 每个节点从首次独立尝试新迁移任务开始计时，满 168 小时后取首个未见过的迁移任务。仅独立完成算成功，重做不能覆盖首次结果。另报缺测和覆盖率。 |
| 次日恢复耗时 | 从第二天首次打开续学卡到重新动手的秒数，缺少 `resumedAt` 则不计入均值。 |
| 主动回访 | 从 `start` 起 24 小时至不足 48 小时内，至少有一次主动返回该主题的比例。只有完整观察窗结束后才计入分母。由提醒带来的访问应标 `voluntary: false`。 |

`novel`、`transfer`、`assisted`、`passed` 由独立观察者判断。相同任务重做时复用 `taskId`。每个范围只使用一次 `start` 并固定决策组。未指定截止时间时取最后一条有效事件。报告分组统计并列出排除数，空分母给出 `null`。这些描述性指标无法证明因果关系，也不能把模拟结果当作真人试验。
