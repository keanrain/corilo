# Learn Anything 教学与学习科学参考清单

**简体中文** | [English](learn-anything-pedagogy-references.en.md)

本文汇总指导 **Learn Anything**（[导师使用指南](../../packages/learn-anything/README.md) · [教学心法提示词](../../packages/learn-anything/prompts/pedagogy.md) · [交互设计](../DESIGN.md) · [技术设计](../TECHNICAL_DESIGN.md)）产品定位、导师交互规范、证据模型与可视化教具设计的 30 项核心书籍、论文、经典理论与工程底座，按对本项目的**相关度与决定性重要程度**分为四个梯队。

---

## 一、第一梯队：核心基石（10 项 — 直接决定产品架构、教学底层逻辑与交互范式）

| 排序 | 书籍 / 论文 / 理论 | 作者 / 代表人物 | 核心思想 | 在 Learn Anything 中的落地位置 |
|---:|---|---|---|---|
| 1 | **《追求理解的教学设计》**（*Understanding by Design*） | Grant Wiggins, Jay McTighe | 逆向设计（先定终局能力与证据，再安排路径）、理解六侧面 | `capstone` 终局任务与 `criteria` 实绩标准、课程地图生成 |
| 2 | **《刻意练习》**（*Peak*） | Anders Ericsson, Robert Pool | 心理表征（Mental Representations）、针对性微练与即时反馈 | 按学科选同构行动（程序/概念/阅读/工艺）与局部卡点拆练 |
| 3 | **《心流》**（*Flow*） + **自我决定理论（SDT）** | Mihaly Csikszentmihalyi；Edward Deci, Richard Ryan | 世界内在反馈、分化与整合收获、自主感 / 胜任感 / 联结感 | 拆除刚性做题阶梯与考官态、留出能力落地收获与自主节奏 |
| 4 | **《认知天性》**（*Make It Stick*） + **合意困难 / 新失用理论** + **测试效应** | Peter Brown, Henry Roediger, Mark McDaniel；Robert & Elizabeth Bjork；Jeffrey Karpicke | 主动提取、间隔效应、同域交错、生成效应、存储强度 vs 提取强度 | FSRS 跨日保鲜、`recall` 与能力解耦，以及 30 秒同域交错回访 |
| 5 | **认知负荷理论（*Cognitive Load Theory*）** + **《为什么学生不喜欢上学？》** | John Sweller, Slava Kalyuga, Nelson Cowan；Daniel T. Willingham | 工作记忆瓶颈（`4 ± 1`）、范例效应、专家逆转、“记忆是思考的残留物”、信息缺口 | 控制单轮认知负荷、新手给最小范例 vs 熟手直接进入变奏或真任务 |
| 6 | **《怎样解题》**（*How to Solve It*） + **最近发展区（ZPD）与支架/撤架** + **认知学徒制** | George Pólya；Lev Vygotsky；Wood, Bruner & Ross；Collins, Brown & Newman | 启发式四步提问、示范 → 衰减范例 → 渐进撤架（Fading） | 分级启发提示与 `assistance` 四档（`none` / `hint` / `partial` / `demo`） |
| 7 | **AI 与人类 1v1 辅导研究 & ICAP 框架**（*The 2 Sigma Problem* / *Relative Effectiveness of Tutoring* / *ICAP Framework*） | Benjamin Bloom (1984)；Kurt VanLehn (2011)；Michelene Chi & Ruth Wylie (2014) | 1v1 步级启发优势；参与深度排序：`Interactive > Constructive > Active > Passive` | 衡量单核导师真实对话质量与真人实测评估的核心标尺 |
| 8 | **变易理论**（*Necessary Conditions of Learning* / Variation Theory） | Ference Marton (2015) | 只改单一关键维度、保持其余不变，大脑才真正看见结构（对比 / 分离 / 泛化 / 融合） | 单变量反例（如 SQL 游客边界与空表边界）与 `learn_visual(compare)` |
| 9 | **《头脑风暴》**（*Mindstorms*，建构主义） + ***Explorable Explanations*** / ***Learnable Programming*** | Seymour Papert (1980)；Bret Victor (2011–2012) | 亲手建造、调试真实人工制品；把不可见的内部状态变成可见可拨动的交互系统 | DSH 原生 `bash`/`pwsh` 沙箱实操、`present` 预览与 `learn_visual(simulate)` 教具 |
| 10 | **《好游戏教会我们什么》** + **《快乐之道》** + **蔡格尼克效应 / *Tiny Habits*** | James Paul Gee；Raph Koster；Bluma Zeigarnik；BJ Fogg | 安全沙箱、鱼缸微世界、按需即时给信息、模式识别乐趣、未解悬念牵引 + 低摩擦重启 | 反刷题交互心流、路线顶部「接着上次学」`resume`（未完问题 + 工件路径 + 一键续学） |

---

## 二、第二梯队：关键机制支撑（8 项 — 决定隐式评估、先验画像、概念转变与迁移深度）

| 排序 | 书籍 / 论文 / 理论 | 作者 / 代表人物 | 核心思想 | 在 Learn Anything 中的落地位置 |
|---:|---|---|---|---|
| 11 | ***Embedded Formative Assessment*** + **知识追踪（Knowledge Tracing）** | Dylan Wiliam；Albert Corbett, John Anderson | 将评估静默嵌入真实行动中持续采集潜状态证据，实时调整教学 | 以沙箱与现实结果作反馈、四维解耦证据模型（`capability` / `evidence` / `recall` / `statusSource`） |
| 12 | **《人是如何学习的》**（*How People Learn*） + ***How Learning Works*** | John Bransford 等；Susan Ambrose 等 | 先验知识与误区、专家知识组织结构、元认知校准 | `learner` 动态画像（`background` / `style` / `strengths` / `watchouts`） |
| 13 | **生产性失败（Productive Failure）** + **《科学学习：斯坦福黄金学习法则》**（*A Time for Telling*） | Manu Kapur；Daniel Schwartz, Jessica Tsang, Kristen Blair | 有边界的先试错再对比点破；26 种学习策略的适用前提 | 划定“先直觉探索 vs 先给最小示范”的决策边界（按元素交互度与先验直觉分流） |
| 14 | **概念转变理论（Conceptual Change）** + **《同伴教学法》**（*Peer Instruction*） | Posner, Strike, Hewson & Gertzog (1982)；Eric Mazur | 打破顽固误区须同时满足：不满旧知 + 新知可懂 + 可信 + 更有生产力（Fruitful） | 印证用反例暴露局限后，必须用新方法亲手跑通真实任务完成收益闭环 |
| 15 | ***The Power of Feedback***（有效反馈分层） | John Hattie & Helen Timperley (2007) | 区分任务 / 过程 / 自我调节 / 自我评价四层反馈（证明自我评价级最差） | 避免“答错了 / 你很聪明”等身份评价话术，聚焦任务差异与过程推演 |
| 16 | **《超级学习》**（*Ultralearning*） | Scott Young | 直接练习（Directness）、拆解微练（Drill）、自主项目驱动 | 先面对真实目标动手，暴露具体卡点后做短拆练并立即回到原任务 |
| 17 | **自我解释效应** + **苏格拉底反诘法（Elenchus）** | Michelene Chi 等；Socrates | 让学习者自己解释推理因果、用反例触发自省而非灌输结论 | 导师启发追问、活笔记核心直觉与踩坑提炼（`learn_note`） |
| 18 | **近迁移 / 远迁移研究（Hugging & Bridging）** + **《情境学习》** | David Perkins & Gavriel Salomon；Jean Lave & Etienne Wenger | 区分自动化近迁移与抽象桥接远迁移；从合法边缘参与走向独立实践 | `transfer` 实质新情境迁移判定、真实跨日间隔独立表现才可证实能力 |

---

## 三、第三梯队：专项能力与体验打磨（7 项 — 支撑画布教具、特定学科与学习节拍）

| 排序 | 书籍 / 理论 | 作者 / 代表人物 | 核心思想 | 在 Learn Anything 中的落地位置 |
|---:|---|---|---|---|
| 19 | **《多媒体学习》**（*Multimedia Learning*） + **双重编码理论** | Richard Mayer；Allan Paivio | 语言与视觉双通道协同、剔除无关装饰噪音 | 收束为 `simulate` 与 `compare`（含 2–4 列 `side_by_side`）声明式画布，按需配合轻题卡使用 |
| 20 | **《如何阅读一本书》**（*How to Read a Book*） | Mortimer Adler, Charles Van Doren | 主动阅读、分析阅读（拆论证骨架）、主题阅读（多文本对话） | 阅读与分析路径：`ingest_material` / `material_search` / `material_read` 块号引据 + 三栏论证对照 |
| 21 | **《反思性实践者》**（*The Reflective Practitioner*） | Donald Schön (1983) | 行动中反思（Reflection-in-action）、专业判断力与约束权衡 | 工艺与判断路径：并排样本对照 + 修改真实工作区草稿 + 现实约束取舍 |
| 22 | **《学习的艺术》**（*The Art of Learning*） | Josh Waitzkin | 压力—恢复振荡（Making Smaller Circles）、深度内化 | 高强度拉伸之后留出巩固与呼气收尾，不打无休止疲劳战 |
| 23 | **《学习之道》**（*A Mind for Numbers*） | Barbara Oakley | 组块化（Chunking）、专注模式与发散模式协同 | 单次专注拼装完整图式 + 跨天间隔自然沉淀的时空分工 |
| 24 | **《终身成长》**（*Mindset*） | Carol Dweck | 成长型思维、挫折归因与低身份威胁环境 | 去考场化界面语言、低羞耻感反馈与允许手动自评并保留客观验证口径 |
| 25 | **《小步学习法》**（*Small Teaching*） | James Lang | 低成本、高频率的微型预测、提取与连接干预 | 输入框旁极简到期保鲜提示入口与 30 秒自然情境微判断 |

---

## 四、第四梯队：校准参考、工程底座与综合手册（5 项 — 取神去形 / 边界校验 / 算法实现）

| 排序 | 来源 / 书籍 / 工具 | 作者 / 出处 | 在 Learn Anything 中的定位 |
|---:|---|---|---|
| 26 | **渐构教学法** | Learn Anything 早期方法论沉淀 | **取神去形**：保留“未见情境泛化”与“单变量对比/反例辨析”核心；卸载强制填写三句表与刚性连胜锁，转为自然对话与真实工件证据 |
| 27 | **教育目标分类学** & **掌握学习** | Benjamin Bloom 等 | **反用校准**：不按线性阶梯解锁，而用作“目标能力与练习动作是否表征错位”的审计工具；保留“客观验证底线”，取消刚性考卷锁 |
| 28 | **《思考，快与慢》**（*Thinking, Fast and Slow*） | Daniel Kahneman | 提醒警惕“流畅错觉与过度自信偏差”，作为可选快反射决策服务的直觉隐喻（明确不与工作记忆 / 长时记忆生理结构混同） |
| 29 | ***The Cambridge Handbook of the Learning Sciences*** | R. Keith Sawyer（主编） | 学习科学综合工具书，用于交叉核对各理论适用条件，避免把单一设计假设过度外推 |
| 30 | **FSRS 算法**（`ts-fsrs`） | Open Spaced Repetition | 间隔效应的开源算法实现，在 `learn_review` 中与能力等级彻底解耦，专职消费跨日提取表现（`recall`） |

---

## 五、按研发方向的精读速查

- **打磨导师提示词与对话手感**：`#3 心流/SDT`、`#6 怎样解题/撤架`、`#7 ICAP/1v1 辅导`、`#15 The Power of Feedback`
- **设计反例剧本与 `learn_visual` 教学画布**：`#8 变易理论`、`#9 Papert/Bret Victor`、`#14 概念转变`、`#19 多媒体学习`
- **校准四维证据模型、FSRS 与次日续学留存**：`#4 认知天性/Bjork`、`#10 好游戏/蔡格尼克效应`、`#11 Embedded Formative Assessment`、`#30 FSRS`
- **扩展四类学科行动（程序 / 概念 / 阅读 / 工艺）**：`#1 UbD`、`#2 刻意练习`、`#20 如何阅读一本书`、`#21 反思性实践者`
