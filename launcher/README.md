# 源码启动器

**简体中文** | [English](README.en.md)

[三步启动](../README.zh-CN.md#三步启动)会为新实例加载 Notes 和 Todos Planner v3。已有 v1、v2 库请分别保留 Todos 0.12.0、0.10.1 和原数据目录。启动器只接受已知的单笔记或双插件配置。要添加 [SuperAgent 或学习导师](../plugins/README.md)，请使用已有 DSH Web profile。

## 检查已有实例

```sh
npm run check:corilo -- --directory /absolute/corilo-instance
npm run start:corilo -- --directory /absolute/corilo-instance --port 3000
```

- 实例目录与仓库必须分开，使用无符号链接的绝对路径。`init` 拒绝覆盖配置。`check` 核对路径、依赖和前端构建，SQLite 格式在启动时检查。
- `notes.patch.json` 是单笔记配置，`corilo.patch.json` 是组合配置。两者记录绝对路径。移动源码后先核对路径，保留原配置与资料。
- [corilo.mjs](corilo.mjs) 是主入口。`scripts/corilo.mjs` 保留旧命令转发。[systemd 示例](../deploy/systemd/README.md)需要手动审阅和安装。

## 一个实例里的四个插件

新实例由启动器向 DSH 传入 `CORILO_INSTANCE_ROOT`。插件各自维护表结构和事务，跨插件操作走宿主服务。目录分开便于管理，访问权限仍由 DSH 和操作系统控制。工作区关联规则保持原样。

| 所属 | 相对于实例根目录的路径 |
|---|---|
| Notes | `notes/` 的 Markdown 和附件是原件，旧配置还可能使用 `state/` |
| Todos | `data/todos/todos.sqlite`，仅 Planner v3 |
| SuperAgent 0.6.2 起 | `data/superagent/superagent.sqlite` 保存调度和主会话绑定，默认记忆为 `assistant/memory.md` |
| Learn Anything 0.4.0-alpha.4 起 | `data/learning/topics.sqlite` 登记主题，`data/learning/topics/<id>/learner.sqlite` 保存各主题的学习进度和笔记 |
| 教材、练习 | `learning/<id>/` 是原会话目录，教材在其 `.learn/materials/`。保留 `.learn/.corilo-topic` 与记录目录中的配对文件 |
| DSH | `runtime/harness/`、`runtime/agents/` 保存宿主状态，`workspace/` 是默认文档目录 |

`init` 只生成配置，不安装可选插件。要共用这套目录，先在该实例的 Web profile 中安装匹配版本的可选插件，再从启动器启动。用原生 DSH 管理同一实例时，保持上述实例变量、两处 DSH home 和 profile 一致。原有独立安装、显式 `root` 或外部 `topicsRoot` 仍走原配置。已登记的历史 `notes/` 主题保留原位。操作受管主题的离线工具时也要传入相同的实例变量。

## 检查、备份与恢复

下面假设实例位于 `/srv/corilo`，另有可写的 `/srv/backups`。使用无链接的绝对路径，输出目录必须尚不存在。除查看路径的 `status` 外，先停启动器、其他 DSH 进程和所有写入者。启动器和写操作共享 `.corilo-operation` 锁。异常退出后先根据锁中的 PID 核实进程，检查现场并保留副本，再手动处理遗留锁。

```sh
npm run data:corilo -- status --directory /srv/corilo
npm run data:corilo -- check --directory /srv/corilo
npm run data:corilo -- backup --directory /srv/corilo --output /srv/backups/snapshot-1
npm run data:corilo -- restore --from /srv/backups/snapshot-1 --directory /srv/restore-1 --preview
npm run data:corilo -- restore --from /srv/backups/snapshot-1 --directory /srv/restore-1 --apply
npm run data:corilo -- restore --from /srv/backups/snapshot-1 --directory /srv/inspect-todos --plugin todos --apply
```

- `status` 列出预期路径和是否存在。未启用或首次写入前的库可以缺省。`check` 在副本上连同 WAL 检查数据库完整性、表结构、外键和身份。两者范围限于实例布局，不扫描用户主目录或任意 DSH 配置。
- `backup` 复制整个实例树并复核 SHA-256 清单。备份可能含明文密钥、会话与个人资料，请限制访问。校验可发现文件变化，请只恢复可信备份。实例外的自定义库、项目、工作区和独立 profile 要另行备份。已识别的外置记忆或外置主题会阻止备份。普通链接、特殊文件和指向源码仓库的插件链接会被拒绝。已安装 profile 的 `node_modules` 只允许内部相对符号链接，包文件的硬链接会转为普通副本。
- `--plugin superagent` 提取包含 `assistant/tasks/` 下的任务文件和协调库。主对话的 `workspace/`、DSH 会话与调度只随完整实例恢复。任务记录保存绝对路径，异地提取仅供检查。带链接的依赖目录（如部分 Python 虚拟环境）会阻止整实例备份，请放在实例外。
- `restore` 默认只验证和预览。`--plugin notes|todos|superagent|learning` 只提取对应目录供检查，不覆盖或合并现有数据。自定义记忆、历史 Notes 主题和 DSH 会话可能分属其他目录。整实例恢复保留所有绝对路径。换目录的副本仅供检查。要重新运行，停服并另存现有目录后恢复到原路径，保持源码路径、版本和 profile 一致，执行 `check:corilo` 和 `data:corilo -- check` 后再启动。

## 旧实例离线迁移

旧配置仍可从原来的 `todos/` 读取。只有已知的 Notes + Planner v3 配置支持这次目录迁移。先升级可选插件、核实独立数据位置并另做离线备份。旧版 SuperAgent 表结构和旧版学习 JSON 请先按各插件指南处理。不要给已有数据直接切换环境变量。

```sh
npm run data:corilo -- migrate --directory /srv/corilo --preview
npm run data:corilo -- migrate --directory /srv/corilo --output /srv/backups/before-layout --apply
npm run data:corilo -- check --directory /srv/corilo
```

默认处理实例内的 `todos/`、`learning/` 和可选的 `superagent/`。如需导入独立的 SuperAgent，在预览和应用命令中都加 `--superagent-root /absolute/old-superagent`。该目录只接受 `superagent.db`、SQLite 附属文件和默认 `memory.md`，外部原件保留，回滚时仍需原目录。自定义插件配置仍然优先，请逐项核对。

应用需要同一文件系统上的新备份目录及可容纳实例副本的空间。工具先转换并检查副本，再将旧目录移到备份下的 `instance/`，最后把副本放回原路径。两次重命名之间若断电，请保持停服，检查备份目录、锁与相邻 `.corilo-stage-*` 暂存目录，优先用完整旧备份恢复。切勿在缺失的原路径重新初始化。
