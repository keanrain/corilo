# Corilo 能做什么

**简体中文** | [English](PRODUCT.en.md)

Corilo 把个人资料、日程、学习和委派工作带到同一个 DSH 环境中。四个插件按需安装，DSH 负责会话、模型、登录和权限。[源码启动器](../launcher/README.md)只预装笔记和待办。

## 按场景选插件

| 场景 | 从哪里开始 | 结果保存在何处 |
|---|---|---|
| 记录研究过程，在两篇笔记间对照 | [Notes](../plugins/notes/README.zh-CN.md) 的 Files.md 文件树与分栏 | 主机上的 Markdown、日记和附件 |
| 安排下次实验，在日历上调整时间 | [Todos](../plugins/todos/README.md) 的 Planner v3 | 待办专用 SQLite 库 |
| 委派调研，把需要拍板的问题带回主会话 | [SuperAgent](../packages/superagent/README.md) 的总管预设 | 协调库保存任务、汇报和待投递消息，个人记忆另存 Markdown |
| 学习一个主题，几天后继续原课程 | [Learn Anything](../packages/learn-anything/README.md) 的学习导师预设 | 工作区的 `.learn/`，另有持久主题登记 |

直接编辑笔记和任务无需模型。Markdown 清单、个人日程和 Agent 的执行任务各自独立。例如在日记中勾选「复习统计学」，不会完成日历中的任务，也不会改变导师记录的掌握度。

## 两个可选插件如何配合

在同一 DSH Web profile 启用 SuperAgent 与 Learn Anything。从已绑定的主会话查看某个学习主题的进度和到期复习数量，点「进入学习」继续原会话。如需换一个导师会话，可以保留同一主题的材料与进度。已有每日复习提醒只在用户明确要求时调整。

## 使用边界

- 先用主机本地磁盘和浏览器。手机可访问 DSH 网页。具体设备、远程网络和 NAS 存储需单独验证。
- 网页提醒依赖授权和打开的页面。重复任务、CalDAV／ICS、后台推送和笔记自动关联尚未提供。
- 升级前分别备份已用插件和 DSH。已有 Planner v2 库继续使用 Todos 0.10.1。切换到 v3 要另建空目录。

[数据与行为规则](PRODUCT-SPEC.md) · [安装与兼容](../plugins/README.md) · [验证记录](HANDOFF.md)
