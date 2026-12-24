# Corilo 工作区快速开始

**简体中文** | [English](QUICKSTART.en.md)

笔记插件将 Files.md 完整前端接入 Harness，一个插件处理笔记、Markdown 待办与日记，只用于查看和编辑笔记。先保留原生菜单和功能。资料保存在主机普通目录，不需要 Git、Corilo 账号或模型密钥。

## 仅启动笔记

使用 Node.js `^24.22.3 || >=26.13.1`。从仓库根运行以下命令，实例目录使用仓库外的新绝对路径。需要同时启用 Todos 时，另按[组合启动指南](https://github.com/keanrain/corilo/blob/main/README.zh-CN.md#三步启动)在独立目录初始化。

```sh
npm --prefix plugins/notes ci --ignore-scripts
npm --prefix plugins/notes run build
node plugins/notes/cli.mjs init --directory /absolute/corilo-instance
node plugins/notes/cli.mjs start --config /absolute/corilo-instance/notes.patch.json
```

打开 Harness 打印的私有鉴权地址，关闭模型引导后选择笔记。

## 收到独立包

在新的安装目录：

```sh
npm init -y
npm install --ignore-scripts /absolute/corilo-dsh-notes-0.15.7.tgz
npx --no-install corilo-notes init --directory /absolute/corilo-instance
npx --no-install corilo-notes start --config /absolute/corilo-instance/notes.patch.json
```

已有 DSH 可按包内 notes.patch.example.yml 加载入口，指定主机 root。包升级后重启服务并刷新浏览器。固定 Harness 0.4.0-alpha.1，不独立升级宿主猜兼容。将已有 `0.3.0-rc.1` 实例升级至 `0.4.0-alpha.1` 会对 `workspace.json` 与 `schedule.json` 执行单向 v3 升级，升级前请先备份 `runtime/harness`。

若 DSH 由实例自己的 package.json 管理，依赖必须写为 `"@deepseek-ai/dsh": "0.4.0-alpha.1"`，不要保留 npm 默认生成的 `^0.4.0-alpha.1`。后续安装插件可能重新解析该范围并升级宿主；安装前后都用 `npm ls @deepseek-ai/dsh` 核对实际版本。新建隔离安装时使用 `npm install --save-exact --ignore-scripts @deepseek-ai/dsh@0.4.0-alpha.1`。已有不同版本的实例先备份并另建验证安装，不直接降级或改写真实实例。

## Agent 工作区与管家守则

笔记目录会自动登记为 DSH 工作区，Agent 会话可直接使用。可选：审阅 `templates/AGENTS.md` 后自行复制到笔记根目录并命名为 `AGENTS.md`，DSH 会自动加载；插件不会代你写入。

## 使用与升级

原生文件树、新建、查找、标题改名、分栏和清单按 Files.md 方式操作。笔记自动保存。保存有问题时，编辑器下方会显示提示。默认新建到 `inbox/`，在文件夹菜单中新建则使用所选目录。工作区按知识库恢复主编辑器的笔记、光标和滚动位置；不提供收集页和 Agent 按钮，Agent 从宿主侧栏进入，返回保留工作区。普通记录不调用模型。

冲突和未知保存结果保留输入，先核对文件或明确保存副本，不自动重发。关闭未保存页面时提醒；刷新／崩溃恢复不作承诺。

保留原有待办配置和数据库。如需把 v1 任务单向导出为 Markdown，先[按指南](README.zh-CN.md#已有安装与-sqlite-待办)停服、备份并预览。`interface: classic` 配置会提示并打开 Files.md。

Linux 常驻参考 [Linux 指南](LINUX.zh-CN.md)。目标设备、远程访问、自启与 NAS 仍需实际验收，示例不会自动安装服务。
