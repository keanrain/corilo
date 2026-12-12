# 开发工具与兼容入口

**简体中文** | [English](README.en.md)

[插件目录](../plugins/README.md)列出 `plugins/` 与 `packages/` 下的四个包。[源码启动器](../launcher/README.md)加载 Notes 和 Todos。

| 文件 | 用途 |
|---|---|
| `check-dsh-versions.mjs` | 检查 Notes、Todos、学习导师的 DSH 声明、锁文件、登记引用和导师市场索引。SuperAgent 需另查 |
| `prepare-release.mjs` | 独立构建、测试并打包指定产品，输出校验和与版本说明；不发布 npm |
| `assemble-package-release.mjs` | 汇总四个包的构建结果和校验和，生成发布附件 |
| `test/` | 开发检查与发版准备脚本的回归测试，不依赖根运行包 |
| `corilo.mjs` | 旧源码入口的兼容转发；规范入口为 `launcher/corilo.mjs`，两者读取同一实例配置 |
| `vendor-astryx.mjs` | 从固定版本、校验 SHA-256 的 Astryx CSS 选取局部设计 token，无网络/React 安装 |
| `p0.py`、`verify_delete_guard.py`、`verify_pinned.py` | 历史 Files.md P0 取证及回归工具，沿用原有路径 |

P0 工具按自身相对位置计算仓库根。旧仓库初始化记录见 [历史索引](../docs/history/README.md)。统一 systemd 示例在 [deploy/systemd/](../deploy/systemd/README.md)。

运行 `npm run check:dsh` 和 `npm run test:tooling` 检查开发约束；独立发版准备见 [分发指南](../docs/RELEASING.md)。
