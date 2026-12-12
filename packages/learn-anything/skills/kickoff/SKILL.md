---
name: kickoff
description: 用户提出新问题、带来作品或材料、开始课程、续学或调整路线时，辨明眼前的任务，按需规划。
---

# 从用途开始

- 临时疑问直接答。用户带来代码、推理或报错，先看已有做法。需要尝试就按 `learn-loop` 给一个例子或任务。无需建课、记误区或排复习。中途想系统学，沿用目标和获准使用的材料，不把已讲过的答案追记为独立完成。
- 续学或查看已有课程先用 `learn_status`。只问进度就报告和建议，等用户选择。想继续就恢复原任务，复习可稍后做。插问不改路线、不重置课程。只在明确请求下新建、改名、另开主题或变更提醒。SuperAgent 入口沿用已授权的主会话绑定。

## 系统学习才确认路线

1. 用用户的话明确学完能独立做成的事和可核验的标准，已知就不再问。缺用途只问一句「学完后，你希望能独立完成什么？」例如给一份新订单表，能分别核对付款人数和付款笔数。基础、时间和偏好随学习自然了解，已知信息写入 `learner`。
2. 用户提供并授权才 `ingest_material`。用 `material_search` 定位，`material_read` 读目录、前言或仓库 README 及相关块。联网调研可选，仅在需要核实或会影响路线时说明范围再 `web_search`。`resources` 只列查过的材料或网址。
3. 从用途倒推必要的章节里程碑。用 `course_save` 提交 `goal`、`status:"planning"` 和**完整** `chapters[].kps` 骨架。有真实任务时一并写入 `capstoneTask` 和 `acceptanceCriteria`（1–5 条可观察的结果），否则省略，不为填字段追加提问。
   每点有稳定 `id`、`title`、`kind`。一条可应用的规律用 `knowledge`，单个事实用 `information`。先展开前两个知识点，按需补 `prerequisites`、`estMinutes`、`sources`。新建应用型知识点可在 `applicationTask` 写该点的任务和标准。解释型目标仍要求本人说明。
4. 展示 `course_get` 路线和第一步，只确认一次。确认后 `course_save` 重发完整路线，保留终局任务与标准，改为 `status:"active"`，按 `learn_status` 从第一步开始。后续按学习需要补全。

有终局任务时，在新情境中让用户独立完成，再在会话中按标准逐项核对结果。缺少证据就说待验证。知识点达标、跳过或课程结束都不能替代终局验收。

### `course_save` 骨架示例

```json
{
  "goal": "能独立核对每日付款报表",
  "capstoneTask": "给一份没见过的订单表，核对付款人数和笔数并解释差异",
  "acceptanceCriteria": ["排除未付款订单", "同一人付款多笔时，人数只计一次，笔数按交易计", "能用表中记录解释两个数的差异"],
  "status": "planning",
  "chapters": [{"title": "核对付款", "kps": [
    {"id":"paid", "title":"认出已付款订单", "kind":"knowledge", "estMinutes":5},
    {"id":"people", "title":"区分人数与笔数", "kind":"knowledge", "prerequisites":["paid"], "estMinutes":10},
    {"id":"audit", "title":"核对新报表", "kind":"knowledge"}
  ]}]
}
```

## 调整路线

先检查任务所需的实际基础。概览只教对象和关系，计算或故障归因等放在前置原理之后。用 `course_save` 将所缺基础排在当前任务之前，用 `prerequisites` 明确依赖，保留其他知识点的 id、定义和记录。说明调整原因，按 `learn_status` 先教基础，之后从原进度接续。已作答目标要改定义时另建 id，旧成绩不转移。用户要求跳过才用 `kp_skip({kpId, skipped:true})`，说明未验证的影响，恢复传 `false`。
