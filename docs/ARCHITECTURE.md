# 插件结构

## 形态

- 包名/插件 ID：`openclaw-lark-2`
- 通道：`feishu`（飞书/Lark），多账号，一个账号对应一个飞书应用
- 入口：`index.js` 的 `register(api)`，注册通道、工具、钩子和 CLI 命令
- 清单：`openclaw.plugin.json`，声明 `channels`、`skills`、`contracts`

## 目录

| 目录 | 职责 |
|---|---|
| `index.js` | 插件入口：注册通道、`feishu_auth` 工具、各种钩子、诊断命令 |
| `src/channel` | 通道适配层：连接（WebSocket/Webhook）、事件入口、账号生命周期 |
| `src/card` | 交互式卡片：构造、流式更新、工具面板、思考面板、页脚 |
| `src/messaging` | 消息收发：入站解析（文本/图片/文件/卡片）、出站投递、动作（置顶、表情等） |
| `src/tools` | 飞书业务工具（文档、表格、日历、任务等，部分经 `lark-cli`） |
| `src/core` | 配置 schema、日志、安全告警、目标解析等基础能力 |
| `src/larkcli` | `lark-cli` 封装 |
| `src/commands` | 聊天内斜杠命令 |

## 卡片渲染链路

一轮对话的卡片由三个模块协作：

1. **`reply-dispatcher.js`**：把 OpenClaw 的回调（正文流、思考流、工具开始/结束）转成控制器调用；决定这一轮用流式卡还是普通投递。
2. **`streaming-card-controller.js`**：一轮对话的状态机。管理卡片创建、文本累积、思考内容、工具步骤刷新、终态收尾、错误与中止。
3. **`builder.js`**：纯函数式构造卡片 JSON。工具面板、思考面板、页脚都在这里组装。

辅助模块：

| 模块 | 职责 |
|---|---|
| `cardkit.js` | CardKit API 封装：创建卡片、按序号 partial update |
| `flush-controller.js` | 更新节流与串行化，避免与回答流抢序号 |
| `tool-use-trace-store.js` | 按会话记录工具步骤（名称、参数、时长、状态），带 TTL 与上限 |
| `tool-use-display.js` | 把步骤转成可显示的标题、详情、图标、状态 |
| `tool-use-config.js` | 解析 verbose 档位，决定是否显示工具面板、是否显示结果详情 |
| `markdown-style.js` | Markdown 样式优化（标题降级、表格空行等） |
| `reply-mode.js` | 决定流式/静态投递（私聊、群聊、话题） |

## 工具面板的结构

面板是**一个**可折叠容器（`collapsible_panel`），内部每个工具步骤占 1 至 3 个元素：标题行、详情行、结果块。

- 标题：意图或中文动作名 + 时长，右侧状态文字（成功/失败）
- 详情：命令文本、文件路径、搜索词等
- 元素总数受预算限制，超出后折叠为「还有 N 步未显示」，避免卡片超出飞书上限（错误码 300305）

## 配置

配置位于 `channels.feishu`，支持多账号（`accounts.<appId>` 覆盖）。常用项：

| 配置 | 说明 |
|---|---|
| `messageFormat` | `card` 或 `post`：插件主动发送的文本用卡片还是富文本 |
| `streaming.mode` | 流式模式：`partial` 等 |
| `replyMode` | 私聊/群聊用流式还是静态回复 |
| `footer` | 页脚显示项（状态、耗时、模型、token、缓存、上下文） |
| `toolUseDisplay.showFullPaths` | 详情里显示完整路径还是仅文件名 |
| `execTitlePrompt` | 工具步骤标题规则注入与拦截的开关，默认开启 |
| `hideBackgroundToolNotices` | 后台回合的纯文本工具提示是否隐藏，默认开启 |
| `typingIndicator` | 文档评论回复时加打字中表情 |

完整字段见 `src/core/config-schema.js`。

## 钩子

| 钩子 | 用途 |
|---|---|
| `before_tool_call` | 记录工具开始；执行工具标题拦截；发送 message 前先发卡片 |
| `after_tool_call` | 记录工具结束与结果 |
| `before_prompt_build` | 飞书会话每轮追加一行 exec 标题规则 |
| `reply_payload_sending` | 取消后台回合的纯文本工具提示 |

`before_tool_call` 在 OpenClaw 里是 fail-closed 的：钩子抛错会阻断工具调用。所有钩子体都必须自带 try/catch。
