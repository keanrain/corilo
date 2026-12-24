# 开发与验证

**简体中文** | [English](DEVELOPMENT.en.md)

在仓库根使用 Node.js `^24.22.3 || >=26.13.1`。四个插件各有锁文件。当前源码中的 Notes、Todos、SuperAgent 和 Learn Anything 均适配 DSH `0.4.0-alpha.1`。根目录第五份锁文件供旧应用使用。插件开发无需先安装根依赖。

## 选择工作范围

| 改动 | 安装与构建 | 验证 |
|---|---|---|
| [Notes](../plugins/notes/README.zh-CN.md) | `npm --prefix plugins/notes ci --ignore-scripts` | `npm run test:notes`，测试前自动构建 |
| [Todos](../plugins/todos/README.md) | `npm --prefix plugins/todos ci --ignore-scripts` | `npm run test:todos`，测试前自动构建 |
| [组合启动器](../launcher/README.md) | `npm run setup:corilo` | `npm run test:startup` |
| [SuperAgent](../packages/superagent/README.md) | `npm --prefix packages/superagent ci --ignore-scripts`，再执行 `npm --prefix packages/superagent run build` | `npm --prefix packages/superagent test` |
| [Learn Anything](../packages/learn-anything/README.md) | `npm run setup:learn-anything` | 先 `npm run test:learn-anything` 检查已提交产物，再 `npm run build:learn-anything` |
| [仓库工具](../scripts/README.md) | 只需 Node.js | `npm run check:dsh` 和 `npm run test:tooling` |

运行实例见[三步启动](../README.zh-CN.md#三步启动)。使用仓库外的临时目录、合成资料和隔离的 DSH home。不要提交笔记、数据库、鉴权链接、token 或模型密钥。已有 Planner v2 数据请继续使用 Todos 0.10.1。

## 选择验证层次

- **文档**。检查相对路径、标题锚点、脚本名和示例参数。产品清单对照 [PRODUCTS](../scripts/prepare-release.mjs) 与[发布矩阵](../.github/workflows/publish-packages.yml)。`check:dsh` 覆盖四个插件的清单、锁文件、登记项及导师市场索引。
- **宿主**。插件变动需验证真实 Cordis 与 DSH 加载和工具调用。安装 pnpm 后执行 `npm --prefix packages/superagent run test:boot` 或 `npm run test:boot:learn-anything`。可用 `SUPERAGENT_DSH` 或 `LEARN_ANYTHING_DSH` 指向兼容 DSH 的 `lib/bin.js`。这两项使用模拟模型。
- **浏览器**。安装 `requirements-dev.txt` 和 Playwright Chromium，使用上表已构建的插件。变更共用入口或界面时核对对应真实页面。真实模型、物理手机和 NAS 另行验证。

| 浏览器范围 | 命令或工作流 |
|---|---|
| Files.md、接口范围及语言切换 | `npm --prefix plugins/notes run test:browser` |
| Planner v3 与语言切换 | 先 `npm run setup:corilo`，再分别运行 `npm --prefix plugins/todos run test:planner:browser` 和 `npm --prefix plugins/todos run test:browser` |
| SuperAgent 概览与键盘操作 | `python3 packages/superagent/test/overview_browser.py` |
| 导师互动卡与 DSH 学习流程 | `npm --prefix packages/learn-anything run test:browser`。另跑 `npm --prefix packages/learn-anything run eval:mock` 核对四学科剧本，见[评测说明](../packages/learn-anything/eval/README.md) |
| Notes、Todos、SuperAgent 和 Learn Anything 联合验证 | 按上表构建四个插件，安装 pnpm 和 Playwright 后运行 `python3 launcher/test/plugins_browser.py` |
| SuperAgent | 在测试 profile 中检查主会话、派发、汇报与决策收件箱 |

## 升级与发行

[分发指南](RELEASING.md)列出四包版本、打包命令和校验步骤。验证 Notes 升级时，准备两个已构建且前端资源不同的归档，执行 `node plugins/notes/test/upgrade.mjs /absolute/previous.tgz /absolute/next.tgz`。该脚本在临时目录启动 DSH，核对配置、合成资料、鉴权和前端资源，页面操作另测。

## 维护旧应用

只有维护 `app/` 时才需要根 `npm ci --ignore-scripts`。`npm start`、`npm test` 运行旧应用。按 [AGENTS](../AGENTS.zh-CN.md) 对文件接口和 UI 变更补跑旧浏览器回归。云端和 Worker 测试仅使用可丢弃数据库，详见 [旧云服务](../app/cloud/README.md) 和 [历史档案](history/README.md)。
