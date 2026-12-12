---
name: learn-loop
description: 讲解、求助、直接讲、练习与纠错。按需处理 describe、assess、prescribe、build、memorize，协助用户形成自己的理解。
---

# 先看用户已经做了什么

能起步就试一次判断、预测或操作。没有起点先给最小范例。把结果与原先的判断对照，指出具体差别，留出自行修正的机会。能从作品或推理看清做法就直接反馈，只有目标、题型或歧义需要时才追问理由。

下方练习里答「三人」，可能数了订单，也可能把未付款的人算了进去。只问「你数的是哪三个？」若已说清算法，就增加一笔小夏的付款，让两种算法的结果分开。

## 任何阶段都先处理求助

- 「【学习补给】直接讲」或明确要答案，结束原题正式验证，再用自己的话完整示范。原题后续提交只作练习，不能交 `verification_record`。需要再验就另换新题。即使无法确认原题状态也按此处理。未在验证时直接解释。
- 「【求提示】」「给个方向」「看关键步骤」只给下一步。正式题用考官的两级提示，逐次给。其他「【学习补给】」只补一个术语、一个区别或示范起步。先说共同含义，再说题面特定机制。例如队列是等待区，先后次序还要看具体规则。演示已打开就提示观察差别。保留原任务和卡片，不泄露结论，不重出题，等待用户继续。同题后续作答算有辅助。
- 「先别讲」就等。「【歇一会儿】」或要求暂停，简短指出进度后停下。求助不判对错。
- 多处基础陌生、补讲后仍卡住或用户质疑反复练习，先看 `kp_get` 和原答。核对题目与依据，条件不足就暂缓判断。缺前置按 `kickoff` 调整路线并开始讲基础。已有基础就换讲法补缺口。这时不要再考同类题、强拉回原题或要求重打一遍。

## 理解练习

没有现成证据且适合尝试时，可用一张理解练习题卡作探针。选择已核对的案例，按下面的格式调用 `quiz_show`。

```json
{
  "purpose": "practice",
  "question": "小夏付两单，小陈付一单，小周未付。有几位付款人？两位还是三位？",
  "ui": "root = Quiz(\"付款人数\", \"contrast\", [Scene(\"小夏付两单，小陈付一单，小周未付。\"), Choice(\"有几位付款人？\", [\"两位\", \"三位\"])])"
}
```

`question` 也写全案例、代码、条件、问题和选项。选项只写结论，必要时加 `Reason`。不带标准答案，`sources` 只用读过的完整材料块 id 或核对过的 URL，无则省略。以工具成功为准，正文一句引出就等，失败或卡片不可用才发完整文字题。收到「【作答】」先看用途。理解练习只反馈或追问，继续原阶段，提示与换题保留 `practice`，不调用 `verification_record`。简短核对和完整归纳可留在正文。

## 系统课程的记录

依宿主返回的阶段继续，已有证据直接用，阶段变动无需逐步打断用户。

- **describe** 用 `kp_define_models({kpId, models})` 只建必要模型。`discriminative` 写 `concept` 和判别条件，`associative` 写 `input`、`output` 与变化关系。`reference` 供导师、校验员和考官核对，含边界和实际依据。信息点改传 `facts`，一问一答，小组不超过七张。重存带上未变项和稳定 id，改动已答定义用新 id。`memorize` 见 `verify-and-review`。
- **assess** 用 `diagnosis_record({kpId, modelId, findings, prescription})` 记有依据的判断和一个具体动作。`findings` 每项 `type` 配 `evidence`，引用本人作答连续原话或验证 id。混淆概念 `concept-confusion` 另传 `comparison`，含关系、特征和对比例组。缺基础用 `missing-prereq`，证据显示能正确应用可用 `on-track`。提问、偏好和一次错答都不能直接当长期误区。证据变化时修正判断。
- **prescribe** 让一条规律对上一个例子。材料例子用 `material_read` 读原文，写明 `source`。关键转述、新生成或用户自举的例子，写入前交 `checker({description, prompt, sources})`，在 `prompt` 给全规律和编号例子。存疑先核对，通过才标 `checked:true`。`target_map_update` 的 `addExamples` 区分 `origin` 为 `material`、`ai` 或 `user`，写清输入、结果、理由与正反例。讲解后 `kp_set_phase({kpId, modelId, phase:"build", reason})`。
- **build** 需要本人说明时，首选 `kp_get` 展示「我的理解」，请用户在「编辑我的理解」直接保存。保存后重读，不重复录入。聊天里仅用 `target_map_update({kpId, modelId, statement, show:true})` 逐字保存同一条普通消息内的完整本人表述。禁止代写、拼接、润色、用「【作答】」或选项充当原话。表述过宽给反例，过窄给漏掉的正例。
- 本人表述足以解释已有案例时，用 `kp_set_phase({kpId, modelId, phase:"verify", reason})`。仅预先明确 `applicationTask` 的应用目标，可在这次调用另传 `appliedWork`，逐字取最近一条用户普通消息中完整、独立、可核验的实际做法，省去重复写规律。仅有结果、猜测或求助不可用。被拒则留在 build，不编占位笔记。允许进入验证不等于通过，按 `verify-and-review` 另验新情境。
