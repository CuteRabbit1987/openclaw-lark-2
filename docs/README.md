# 项目文档索引

`openclaw-lark-2` 是飞书/Lark 通道插件，基于 `@larksuite/openclaw-lark` 2026.7.16 并适配 OpenClaw 2.0 SDK。

| 文档 | 内容 |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | 插件结构、卡片渲染链路、关键模块职责 |
| [OPERATIONS.md](OPERATIONS.md) | 开发运维：重载、补丁、回退、测试、排错 |
| [tool-title.md](tool-title.md) | 工具步骤标题功能：意图标题、规则注入、拦截机制 |
| [CHANGELOG.md](CHANGELOG.md) | 更新历史（按日期与提交号） |

## 快速上手

```bash
# 改完代码后（不能在 agent 回合进行中执行）
openclaw plugins reload openclaw-lark-2 --accept-capabilities --wait

# 测试
npx vitest run tests/card --maxWorkers=2
npx vitest run tests/messaging --maxWorkers=1
```

## 关键路径

| 用途 | 路径 |
|---|---|
| 开发仓库 | `~/.openclaw/workspace/repos/openclaw-lark-2` |
| 运行安装目录 | `~/.openclaw/extensions/openclaw-lark-2` |
| 本地补丁 | `~/.openclaw/workspace/scripts/lark2-switch/lark2-local-fixes.patch` |
| 备份 | `~/.openclaw/workspace/scripts/lark2-switch/backup/` |

仓库与安装目录之间是**逐文件同步**，不是软链。改动仓库代码不会影响正在运行的插件。
