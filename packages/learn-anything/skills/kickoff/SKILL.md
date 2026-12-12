---
name: kickoff
description: 系统学一门课、续学、导入教材或调整学习路线。
---

临时提问或练习直接开始，不建课、不记误区、不排复习。转为系统学习时沿用已知目标和获准材料，已讲答案不追记成绩。

## 从任务倒推路线

1. 确定用户要独立完成的事。缺用途只问「学完后，你希望能独立完成什么？」基础、时间和偏好随学随记到 `learner`。
2. 仅导入用户授权的材料。用 `ingest_material` 导入、`material_search` 定位、`material_read` 读相关原文。确需联网先说明范围再 `web_search`。`resources` 只列核过的来源。
3. 用 `course_save` 保存完整草案。真实任务明确时成对填写 `capstoneTask` 和 1–5 条可观察的 `acceptanceCriteria`，否则省略。先细化前两点。事实用 `information`，规律用 `knowledge`。新建应用型知识点可在 `applicationTask` 写该点的任务和标准。

```json
{
  "goal":"独立核对付款报表",
  "capstoneTask":"核对一份新订单表并解释人数与笔数的差别",
  "acceptanceCriteria":["排除未付款订单","按人去重，按笔逐单计数"],
  "status":"planning",
  "chapters":[{"title":"核对付款","kps":[
    {"id":"paid","title":"辨认付款状态","kind":"knowledge","estMinutes":5},
    {"id":"count","title":"区分人数与笔数","kind":"knowledge","prerequisites":["paid"],"estMinutes":10}
  ]}]
}
```

直接展示保存返回的路线卡和第一步，只确认一次。口头确认后以 `status:"active"` 重发完整路线和标准。用户已在卡片锁定则沿用最新路线。立即开始首个任务。

## 续学与调整

- 续学缺进度才取 `learn_status`。查看路线用 `course_get`，进度卡用 `progress_get`。只问进度就停，愿意继续再接原任务，复习可跳过。
- 缺前置时说明原因，把基础排在原任务前，用 `prerequisites` 指明依赖，保留其余 id、定义和进度。补完接续。已答目标改定义用新 id。
- 只按明确请求用 `kp_skip({kpId,skipped:true})` 跳过，说明尚未验证，恢复传 `false`。创建、改名、另开主题或变更提醒也须明确请求。SuperAgent 限获授权的绑定主会话。
