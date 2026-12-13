# 插件更新历史

本文件记录 `openclaw-lark-2` 这个飞书通道插件在本仓库（`integrated` 分支）上的全部改动。

- 分支：`integrated`
- 上游基线：`d9bab4a`（Mirr0ch1/openclaw-lark-2 的 main，包版本 2026.11.1）
- 相对基线的提交数：26
- 插件标识：`openclaw-lark-2`，飞书通道 `feishu`

---

## 2026-12-13：模型选择器改为下拉

| 提交 | 内容 |
|---|---|
| — | `/model` 与 `/models` 的提供商、模型列表从按钮行改为单个下拉框（卡片 2.0 + `nativeCard`）。选项值编码为 `cmd:<命令>`，回调里复用按钮的注入路径执行 |

## 2026-12-13：模型选择器修复

| 提交 | 内容 |
|---|---|
| `cd0ac9c` | `/model` 面板里，模型 id 本身含斜杠时（如 `kiro/claude-opus-5.5`），按钮把提供商前缀丢掉，点击后报 `Unknown provider kiro`。改为只有模型 id 已带提供商前缀时才不补，否则补上 |

## 2026-12-13：工具步骤标题与规则注入

这一天的改动都围绕同一件事：让卡片工具面板里的每一步显示**可读的意图标题**，而不是「Run command」这类通用名。

### 让标题显示意图

| 提交 | 内容 |
|---|---|
| `ff1abf0` | 每步标题按「参数 `description` → 参数 `title` → 中文动作名 → 工具名」取值。意图文本走通用清洗并做密钥脱敏，截断后显示；详情行不再重复意图 |
| `58fa8d9` | 映射表补齐 OpenClaw 后期新增的 15 个工具（查找工具、列出目录、更新进度卡、收发消息、检索记忆、定时任务等）；`dispatch_action` 按其参数显示为实际转发的工具；映射表外的工具统一显示「调用工具」 |

### 让模型稳定写出标题

| 提交 | 内容 |
|---|---|
| `f725d66` | 注册 `before_prompt_build` 钩子，对飞书会话在每轮系统上下文追加一行规则，要求 exec 填 `title`；插件清单声明 `contracts.conversationAccess: ["read"]`；新增配置 `channels.feishu.execTitlePrompt`（默认开启） |
| `4d7e4f6` | 规则文本放宽到 80 字上限，可写清限制条件和反例 |
| `e0e9c7e` | `before_tool_call` 增加拦截：飞书会话里 exec 缺 `title` 时拒绝一次并提示模型重试；同一条命令 2 分钟内放行，避免死循环。规则文本改为「必填」并给出示例 |

### 其它

| 提交 | 内容 |
|---|---|
| `ee7f1e4` | 临时探针日志，记录工具名、参数键名、`title` 长度，用于确认 `title` 是否到达插件 |
| `6c64bd7` | 撤销上一条探针日志 |

### 文档

| 提交 | 内容 |
|---|---|
| `7d0f651` | 新建 `docs/`，写入本更新历史 |
| `bf3e802` | 补充文档索引、架构说明、运维手册 |
| `be80b8a` | 把单独的功能文档拆入架构与运维文档 |

### 相关配置

| 配置项 | 位置 | 默认值 | 说明 |
|---|---|---|---|
| `execTitlePrompt` | `channels.feishu` | `true` | 关闭后不再注入规则，也不再拦截缺标题的调用 |

### 验证方式

- 单元测试：`tests/card` 共 16 个文件、164 项；`tests/messaging` 共 27 个文件。
- 实机验证：飞书私聊里执行一次命令行操作，展开工具面板，exec 步骤应显示意图标题；故意漏写 `title` 的调用会被拒绝一次，重试放行。

---

## 2026-12-12：卡片体验与出站修复

| 提交 | 内容 |
|---|---|
| `df2ed7f` | 答案文本开始流式输出后，工具面板保持刷新（此前会冻结） |
| `cecbc93` | 修复多 agent 且无默认 agent 时工具面板不显示的问题 |
| `4f176bc` | `channels.feishu.messageFormat` 支持 `card` / `post`，插件主动发送的文本可用 Markdown 卡片 |
| `94b739e` | 主动文本默认使用 Markdown 卡片，页脚默认显示全部字段 |
| `d87f85d` | 调用 message 工具发送前，先把本轮流式卡片发出去，避免卡片插在分片中间 |
| `7794cca` | 发送过消息的回合，答案移动到卡片末尾 |
| `b836a8f` | 回复锚点只认原生 `om_` 消息 ID（修复错误码 99992354） |
| `1060dfc` | `dispatchToAgent` 的聊天模式记录改为尽力而为，失败不影响主流程 |
| `bea35c0` | 没有流式卡片的回合（如 exec 完成唤醒），不再把纯文本工具提示当成一条消息发出 |
| `97603c3` | 流式过程中工具面板默认折叠，由用户手动展开 |

## 2026-12-09：会话命令与队列隔离（PR#3 / PR#4）

| 提交 | 内容 |
|---|---|
| `8b3ddb6` | 保留文本命令的来源信息，适配 OpenClaw 12.4 |
| `abdf8fe` | 释放回合前先等回复分发器清理完成 |
| `cf5891d` | 命令与停止队列同普通回复隔离，避免互相阻塞 |
| `726e0f9` | 合并 PR#4 到 `merged-pr3-pr4` |

## 2026-11-15：SDK 兼容

| 提交 | 内容 |
|---|---|
| `058fe9b` | 适配 OpenClaw 2026.11：增加 plugin-SDK 接口存在性检查，修正测试夹具 |

---

## 日常维护说明

### 改代码后的生效方式

插件代码改动不会自动生效，必须重新加载：

```bash
openclaw plugins reload openclaw-lark-2 --accept-capabilities --wait
```

注意事项：

- 不能在 agent 回合进行中执行，本回合持有的插件会让 drain 超时（报错 `plugin admitted work did not settle`）。
- `plugins enable` 不支持 `--wait`，`plugins reload` 支持。
- 仓库到安装目录是**逐文件同步**，不是软链。改完要复制到 `~/.openclaw/extensions/openclaw-lark-2`。

### 本地补丁

安装目录上的全部本地改动可导出为补丁：

```bash
scripts/lark2-switch/lark2-local-fixes.patch
```

当前补丁覆盖 46 个文件。重装或升级插件后需要重新应用。

### 测试

```bash
npx vitest run tests/card --maxWorkers=2
npx vitest run tests/messaging --maxWorkers=1
```

两个目录分开跑。合并跑会超过本机命令的内存上限。

---

## 未合并的上游改动

`fix/verbose-tool-panel` 分支上的 6 个提交（工具面板显示相关）没有并入 `integrated`，因为与 PR#3/#4 的改动有交叉。如需向上游提 PR，用该分支。
