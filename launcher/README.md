# 源码启动器

**简体中文** | [English](README.en.md)

[三步启动](../README.zh-CN.md#三步启动)会为新实例加载 Notes 和 Todos Planner v3。已有 v2 库请保留 Todos 0.10.1 和原数据目录。省略 `planner` 的旧配置使用 v1。启动器只接受已知的单笔记或双插件配置。要添加 [SuperAgent 或学习导师](../plugins/README.md)，请使用已有 DSH Web profile。

## 检查已有实例

```sh
npm run check:corilo -- --directory /absolute/corilo-instance
npm run start:corilo -- --directory /absolute/corilo-instance --port 3000
```

- 实例目录与仓库必须分开，使用无符号链接的绝对路径。`init` 拒绝覆盖配置。`check` 核对路径、依赖和前端构建，SQLite 格式在启动时检查。
- `notes.patch.json` 是单笔记配置，`corilo.patch.json` 是组合配置。两者记录绝对路径。移动源码后先核对路径，保留原配置与资料。
- `notes/` 保存文件，`todos/` 保存任务，`runtime/` 保存宿主状态，`workspace/` 用于工作区。鉴权链接仅供自己使用。
- [corilo.mjs](corilo.mjs) 是主入口。`scripts/corilo.mjs` 保留旧命令转发。[systemd 示例](../deploy/systemd/README.md)需要手动审阅和安装。
