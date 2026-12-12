# 插件版本与分发

**简体中文** | [English](RELEASING.en.md)

从 [GitHub Releases](https://github.com/keanrain/corilo/releases) 选择预发布，下载所需 `.tgz` 和同一版本的 `SHA256SUMS`。Notes、Todos 和 SuperAgent 仅支持 DSH `0.3.0-rc.1`。Learn Anything 仍需单独安装在 DSH `0.2.2-rc.5`。下表对应本次源码，历史下载请以该次 `release-manifest.json` 为准。

| 产品参数 | 包目录与安装指南 | 版本 | 安装前确认 |
|---|---|---|---|
| `notes` | [plugins/notes](../plugins/notes/README.zh-CN.md) | 0.13.0 | 单包 CLI 创建单笔记实例 |
| `todos` | [plugins/todos](../plugins/todos/README.md) | 0.12.0 | Planner v3 使用全新目录，已有 v2 库保留 0.10.1 |
| `superagent` | [packages/superagent](../packages/superagent/README.md) | 0.5.0 | 需要已有 DSH profile |
| `learn-anything` | [packages/learn-anything](../packages/learn-anything/README.md) | 0.3.0-beta.4.2 | 使用单独的 DSH 安装 |

## 校验与安装

在下载目录执行 `sha256sum -c SHA256SUMS` 校验全部附件。如果只下载单包，用 `sha256sum 文件名.tgz` 计算摘要并与对应行逐字比较。校验失败时停止安装。升级前保存输入、停服并[分别备份](TECHNICAL_DESIGN.md#备份范围)。按上表的包内指南启用插件。根包与启动器只在源码中使用。

## 在本地准备一个包

在仓库根目录使用 Node.js `^24.22.3 || >=26.13.1`。先按所选目录安装独立锁文件，再传入表中产品参数。例如准备 SuperAgent 时运行以下命令。

```sh
npm --prefix packages/superagent ci --ignore-scripts
npm run prepare:release -- superagent
```

[准备脚本](../scripts/prepare-release.mjs)核对清单、锁文件、版本、`CHANGELOG.md` 的同版本标题和 DSH 声明，然后构建、测试并检查包内容。Notes 的完整备份恢复测试需要 restic。默认写入 `dist/releases/<产品>/<版本>/`，也可追加 `--output /absolute/new-directory` 指定不存在的目录。输出含归档、校验和、`release.json` 和 `RELEASE_NOTES.md`。也可通过[手动构建工作流](../.github/workflows/prepare-release.yml)生成候选包。

## 维护与预发布

1. 仅更新变动包的版本、锁文件和变更记录。导师还需维护 `market/index.json`。已分发的包内容有变时使用新版本。新增插件时同步核对 [产品映射](../scripts/prepare-release.mjs)、[发布矩阵](../.github/workflows/publish-packages.yml)、[兼容性检查](../scripts/check-dsh-versions.mjs) 与双语文档。
2. 经发布授权后，在已合入 `main` 的提交上推送 `packages-YYYYMMDD` 标签，同日再发可加 `.1`。普通分支推送和 PR 不发布。
3. 发布矩阵分别构建并验证四包，Notes 强制执行 restic 恢复。全部成功后创建草稿，上传四个归档、各包变更记录、安装说明、版本清单和校验和，再下载复核后公开为预发布。同名 Release 不覆盖。若留下草稿，先查失败原因。

只有发布作业具备仓库写权限。上述流程不执行 `npm publish`，不改 `private`，不自动迁移或部署实例。模型、手机和目标部署需分别验证。
