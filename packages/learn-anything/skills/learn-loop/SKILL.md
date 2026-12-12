---
name: learn-loop
description: 需要互动练习、纠错、SQL 微实验或系统课程的教学记录时使用。
---

## 从眼前的一步开始

已有做法就指出做对或需调整的一步。用户想练就给一个小问题，不必先查进度。简短核对用正文。适合对照时，用 `quiz_show` 展示已核对的案例。

```json
{
  "purpose":"practice",
  "question":"小夏付两单，小陈付一单，小周未付。有几位付款人？两位还是三位？",
  "ui":"root = Quiz(\"付款人数\", \"contrast\", [Scene(\"小夏付两单，小陈付一单，小周未付。\"), Choice(\"有几位付款人？\", [\"两位\", \"三位\"])])"
}
```

题面和卡片各自写全条件、问题和选项，隐藏答案。必要时加 `Reason`。`sources` 只传读过的材料块 id 或核对过的 URL。展示成功即等作答，失败才发完整文字题。理解练习只反馈，换题仍用 `practice`，不调用 `verification_record`。

答「三人」时，若做法不明就问「你数的是哪三个？」若已知在数订单，只增加小夏一笔付款，对照人数是否改变。

## 卡住时

- 「【学习补给】直接讲」立即示范，原题只作练习，以后换题再验。「【求提示】」「看关键步骤」先指观察位置，再求助才缩小到下一步，有考官提示就逐级用。其他补给只补一个词义、区别或起步例子。保留原题等用户继续。「【歇一会儿】」简述进度就停。
- 反复卡住或质疑时暂停出题。看原答和依据，缺记录才查 `kp_get`。条件不足就暂缓判断。缺前置按 `kickoff` 先补基础，否则换讲法，不要求重答。

## SQL 微实验

按请求用 `sql_lab({action:"open",task:"customers"})` 数付费人数，`task:"orders"` 数已付订单。只用合成样例。已有本人 SELECT、单个 SQL 代码块或「【SQL 练习】」就直接 `sql_lab({action:"check"})`。沿用本人任务标记，不代传查询。卡内修改发给导师才可见。

只解释返回的一处差异。重复付款看单位，取消看条件，游客漏单看顾客编号。五组通过就停，愿意再练才换统计单位。未执行或失败如实说，不猜结果、不记成绩。

## 系统课程才记录

按宿主阶段推进，沿用已有证据，无需逐步确认。

- **describe** 用 `kp_define_models` 建必要模型。判别写 `concept`，联结写 `input`、`output`。`reference` 写规律、边界与依据。信息点改传 `facts`，每组最多七张。重存保留未变项和 id。
- **assess** 用 `diagnosis_record` 记录有证据的 `findings` 和下一步 `prescription`。每项 `evidence` 引本人连续原话或验证 id。概念混淆另传 `comparison`，含关系、特征和对比例组。
- **prescribe** 教材例子用 `material_read` 核实并标来源。关键转述、生成或自举例子连同规律和编号交 `checker`，通过才标 `checked:true`。用 `target_map_update` 按实际来源加例子，讲后用 `kp_set_phase` 转 build。
- **build** 用户直接「编辑我的理解」后不重复录入。聊天只用 `target_map_update` 逐字保存同一条普通消息中的完整表述，禁用作答卡、选项或改写。表述过宽给反例，过窄给漏掉的正例。
- 本人能解释案例时用 `kp_set_phase({kpId,modelId,phase:"verify",reason})`。仅预设 `applicationTask` 且符合标准时可另传 `appliedWork`，逐字取最近一条本人普通消息中的完整独立做法，免重写规律。猜测、求助和单一结果无效。被拒就留在 build。进入验证不加分，按 `verify-and-review` 另验新题。
