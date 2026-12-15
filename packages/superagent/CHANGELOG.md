# Changelog

## 0.6.4

- 暖白底搭配桑葚紫主操作，深色界面使用暗紫灰底色。减少分隔线与装饰，突出选中项和键盘焦点。
  Pair mulberry actions with warm white surfaces in light mode and charcoal plum in dark mode. Reduce decoration and distinguish selections from keyboard focus.
- 优先展示等待决定的事项、主会话入口和状态。优化键盘、弹窗、窄屏及空状态，学习进度标明「已证实」。
  Surface pending decisions, Main Session access and status. Refine keyboard navigation, dialogs, compact layouts and empty states. Label verified learning progress explicitly.

## 0.6.3

- 概览区分「创建主 Session」和「打开主 Session」。显示绑定状态、DSH 报告的工作区关联及可用的工作目录，沿用现有绑定规则。
  The overview distinguishes creating and opening a Main Session. It shows the binding, DSH workspace membership and available working directory. Binding rules stay the same.

## 0.6.2

- Corilo 新实例分别保存调度库和 Markdown 记忆。独立安装和显式配置的目录保持原样。打开 SQLite 前校验主文件和附属文件。
  New Corilo instances separate the task database from Markdown memory. Standalone and explicit roots retain their layout. SQLite files and sidecars are checked before opening.

## 0.6.1

- 搭配 Learn Anything `0.4.0-alpha.3` 时，已授权主会话可在每轮首次模型请求中使用学习工具。共享参与者的消息会停用当轮学习工具。执行工具和点击续学卡片时再次检查绑定和授权。
  With Learn Anything `0.4.0-alpha.3`, authorized Main Sessions can use learning tools on the first model request of each turn. A shared participant’s message disables them for that turn. Tool execution and the resume card recheck the binding and permissions.

## 0.6.0

- 启动不再为旧库补列。离线迁移工具可预览记录数并将数据复制到新库。
  Startup rejects outdated schemas. Use the offline command to preview row counts and copy data into a new database.
- 停服、备份后执行 `node src/host/migrate.js SOURCE` 预览，核对后追加 `--apply NEW_FILE`。
  Stop the service and back up first. Preview with `node src/host/migrate.js SOURCE`, then append `--apply NEW_FILE` to write a new copy.

## 0.5.1

- 安装指南现已说明如何在同一个 DSH Web profile 中从主会话继续 Learn Anything `0.4.0-alpha.1` 的学习主题。运行代码和依赖保持不变。
  Updated the bundled installation guide to explain how to resume Learn Anything `0.4.0-alpha.1` topics from the Main Session in the same DSH Web profile. Runtime code and dependencies are unchanged.

## 0.5.0

- 仅支持 DSH `0.3.0-rc.1` 和宿主提供的 React 19。需要 Node.js `^24.22.3 || >=26.13.1`。
  Requires DSH `0.3.0-rc.1`, host-provided React 19 and Node.js `^24.22.3 || >=26.13.1`.

## 0.4.0

- Adds learning-topic tools and an Enter learning card in the bound Main Session when Learn Anything 0.2.0 is installed. Supports resuming or opening a fresh tutor, progress and due counts, and explicit daily-reminder retargeting.

## 0.3.0

- Adds the standalone DSH coordinator plugin, durable task orchestration, role-routed workers, Maker-Checker, playbooks, memory, and the Forest control panel.
- Requires DSH 0.2.2-rc.5. Install separately in an existing DSH profile and follow README.md.
