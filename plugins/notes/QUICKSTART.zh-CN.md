# Corilo 工作区快速开始

**简体中文** | [English](QUICKSTART.en.md)

笔记插件将 Files.md 完整前端接入 Harness，一个插件处理笔记、Markdown 待办与日记，只用于查看和编辑笔记。先保留原生菜单和功能。资料保存在主机普通目录，不需要 Git、Corilo 账号或模型密钥。

## 源码三步

准备 Node.js ≥24.9.0。在仓库根目录：

```sh
npm run setup:corilo
npm run init:corilo -- --directory /absolute/corilo-instance
npm run start:corilo -- --directory /absolute/corilo-instance
```

目录换成仓库外的绝对路径。初始化只创建配置，不覆盖已有实例。使用 Harness 打印的鉴权地址，不分享 token；关闭模型引导后点击“笔记”。仓库启动器的新实例加载 notes＋todos planner；下方独立 notes CLI 才创建单笔记实例。

## 收到独立包

在新的安装目录：

```sh
npm init -y
npm install --ignore-scripts /absolute/corilo-dsh-notes-0.12.0.tgz
npx --no-install corilo-notes init --directory /absolute/corilo-instance
npx --no-install corilo-notes start --config /absolute/corilo-instance/notes.patch.json
```

已有 DSH 可按包内 notes.patch.example.yml 加载入口，指定主机 root。包升级后重启服务并刷新浏览器。固定 Harness 0.2.2-rc.5，不独立升级宿主猜兼容。

若 DSH 由实例自己的 package.json 管理，依赖必须写为 `"@deepseek-ai/dsh": "0.2.2-rc.5"`，不要保留 npm 默认生成的 `^0.2.2-rc.5`。后续安装插件可能重新解析该范围并升级宿主；安装前后都用 `npm ls @deepseek-ai/dsh` 核对实际版本。新建隔离安装时使用 `npm install --save-exact --ignore-scripts @deepseek-ai/dsh@0.2.2-rc.5`。已有不同版本的实例先备份并另建验证安装，不直接降级或改写真实实例。

## Agent 工作区与管家守则

笔记目录会自动登记为 DSH 工作区，Agent 会话可直接使用。可选：审阅 `templates/AGENTS.md` 后自行复制到笔记根目录并命名为 `AGENTS.md`，DSH 会自动加载；插件不会代你写入。

## 使用与升级

原生文件树、新建、查找、标题改名、分栏和清单按 Files.md 方式操作。笔记自动保存。保存有问题时，编辑器下方会显示提示。默认新建到 `inbox/`，在文件夹菜单中新建则使用所选目录。工作区按知识库恢复主编辑器的笔记、光标和滚动位置；不提供收集页和 Agent 按钮，Agent 从宿主侧栏进入，返回保留工作区。普通记录不调用模型。

冲突和未知保存结果保留输入，先核对文件或明确保存副本，不自动重发。关闭未保存页面时提醒；刷新／崩溃恢复不作承诺。

旧双插件实例不自动改配置或迁移 SQLite。v0.34 已恢复独立任务／日程方向；保留待办插件和原库。只有明确选择以后用 Markdown 管理这些事项时，才按[可选导入说明](README.md#existing-installations-and-sqlite-todos)停服、备份、预览及显式导入；不再默认建议移除旧入口。旧笔记页已移除；现有配置中的 interface: classic 会记录一条警告并改用 Files.md。

Linux 常驻参考 [Linux 指南](LINUX.zh-CN.md)。目标设备、远程访问、自启与 NAS 仍需实际验收，示例不会自动安装服务。
