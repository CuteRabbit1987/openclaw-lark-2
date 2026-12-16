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
| `src/tools` | 工具注册：`feishu_auth` 授权工具与辅助函数；飞书业务操作经 `lark-cli` 与 `skills/` 提供 |
| `src/core` | 配置 schema、日志、安全告警、目标解析等基础能力 |
| `src/larkcli` | `lark-cli` 封装 |
| `src/commands` | 聊天内斜杠命令 |

## 卡片渲染链路

一轮对话的卡片由三个模块协作：

1. **`reply-dispatcher.js`**：把 OpenClaw 的回调（正文流、思考流、工具开始/结束）转成控制器调用；决定这一轮用流式卡还是普通投递。
2. **`streaming-card-controller.js`**：一轮对话的状态机。管理卡片创建、文本累积、思考内容、工具步骤刷新、终态收尾、错误与中止。失败判定见下节。
3. **`builder.js`**：纯函数式构造卡片 JSON。工具面板、思考面板、页脚都在这里组装。

所有 Card 2.0 卡片（思考、流式、终态、问答、授权等）的 `config` 统一带 `width_mode: 'fill'`，不再使用 1.x 的 `wide_screen_mode`；否则思考/预回答阶段会按默认窄卡渲染。

辅助模块：

| 模块 | 职责 |
|---|---|
| `cardkit.js` | CardKit API 封装：创建卡片、按序号 partial update |
| `flush-controller.js` | 更新节流与串行化，避免与回答流抢序号 |
| `tool-use-trace-store.js` | 按会话记录工具步骤（名称、参数、时长、状态），带 TTL 与上限 |
| `tool-use-display.js` | 把步骤转成可显示的标题、详情、图标、状态 |
| `exec-title-prompt.js` | 每轮注入的标题规则与会话判定 |
| `exec-title-gate.js` | 缺标题时的拦截与防死循环 |
| `tool-use-config.js` | 解析 verbose 档位，决定是否显示工具面板、是否显示结果详情 |
| `markdown-style.js` | Markdown 样式优化（标题降级、表格空行等） |
| `reply-mode.js` | 决定流式/静态投递（私聊、群聊、话题） |

## 工具面板的结构

面板是**一个**可折叠容器（`collapsible_panel`），内部每个工具步骤占 1 至 3 个元素：标题行、详情行、结果块。

- 标题：意图或中文动作名 + 时长，右侧状态文字（成功/失败）
- 详情：命令文本、文件路径、搜索词等
- 元素总数受预算限制，超出后折叠为「还有 N 步未显示」，避免卡片超出飞书上限（错误码 300305）

### 步骤标题怎么来的

标题按下面的顺序取第一个可用的值：

1. 参数 `description`
2. 参数 `title`（OpenClaw 的 exec 工具自带这个字段）
3. 中文动作名（映射表）
4. 「调用工具」

意图文本做通用清洗和密钥脱敏，超过 40 字截断加省略号；详情行不重复已经用作标题的那句话。

映射表覆盖常规工具和后期新增的核心工具，例如 `exec` 执行命令、`read` 读取文件、`edit`/`apply_patch` 编辑文件、`web_search` 联网搜索、`web_fetch` 抓取网页、`grep` 搜索文本、`glob` 搜索文件、`sessions_spawn` 运行子代理、`message` 收发消息、`tool_search` 查找工具、`progress_card` 更新进度卡、`memory_search` 检索记忆、`automations` 定时任务。`dispatch_action` 按它转发的工具显示，例如转发到 `web_search` 就是「联网搜索」并带搜索词。

### 标题必填的两层机制

`title` 在 OpenClaw 里是可选参数，模型经常省略。插件对飞书会话加了两层，共用一个开关：

1. **提示**：`before_prompt_build` 每轮追加一行规则，要求 exec 填 `title`，给出字数上限和示例。
2. **拦截**：`before_tool_call` 检查飞书会话的 exec 调用，没有 `title` 时拒绝并把原因回给模型，模型重试时补上。同一条命令 2 分钟内只拦一次，第二次放行，避免死循环。

限制：提示不等于保证；被拒的那次调用会在面板里显示为失败步骤；子代理会话和非飞书通道不适用。

## 模型选择器

`/models` 的提供商和模型都用**单个下拉框**呈现，两级在**同一张卡片**里完成：

1. 提供商下拉，选中后卡片原地刷新：提供商下拉锁定并显示「已选供应商」，下方出现模型下拉
2. 模型下拉选中后，两个下拉都锁定，卡片写上「已切换到 …」，同时执行切换

实现要点：

| 环节 | 做法 |
|---|---|
| 卡片下发 | `channelData.feishu.nativeCard` 可直接携带任意卡片 JSON |
| 选项编码 | 值形如 `mp:provider:<id>`、`mp:model:<provider>/<model>`；分页与返回用 `cmd:<命令>` |
| 选中回调 | `card.action.trigger` 的 `action.tag` 为 `select_static`，`action.option` 是选中值 |
| 刷新卡片 | **必须把新卡片放进回调响应** `{ toast, card: { type: 'raw', data } }`；异步 patch 会被回调后的客户端重绘冲掉 |
| 模型清单 | 读取运行时最新配置 `models.providers`，配置改动后新卡片立即反映 |
| 实际切换 | 仍走核心命令 `/model <provider>/<model> -s`，结果以核心为准 |

限制：已发出的卡片是快照，配置变化不会自动刷新，需要重新发 `/models`。

## 斜杠命令面板

飞书的输入框 `/` 面板通过 `application/v7/app_slash_commands` 注册，这是唯一能写到 `/` 补全里的公开接口（机器人自定义菜单只能放在输入框旁，且必须后台手工配置）。

| 环节 | 位置 |
|---|---|
| 命令目录与中文描述 | `src/channel/slash-commands.js` 的 `COMMAND_CATALOG` |
| 同步逻辑 | `syncSlashCommands`：GET 列表 → 按名字比对 → 缺失创建、描述变更则 PATCH |
| 触发点 | `src/channel/monitor.js`，每个账号启动时一次 |

三条安全约束：

- 只管理目录里的命令，**不删除**别的工具注册的命令。
- 同步失败（缺权限、版本未发布、网络）只记日志，绝不阻塞收发消息。
- 命令名即触发文本：用户点选后客户端发送 `/<name>`，走现有命令管线，无需额外处理。

开关：`channels.feishu.slashCommands.enabled`（默认开）、`.only`（白名单）、`.sort`（默认 `alphabetical`，设 `created` 保持创建顺序）。

排序实现：飞书没有 order 字段，面板顺序等于 `GET app_slash_commands` 的创建时间倒序。需要字母序时，删除本插件管理的命令，再按 Z→A 逐个重建（间隔 1.1 秒，确保 create_time 落在不同秒）；已符合顺序时跳过，不会每次启动都重建。未知命令（其它工具注册的）不删除。

## 失败卡与中断卡

一轮结束时，插件的判定顺序：

1. 核心调用 `onError` → 失败
2. 本轮（`dispatchStartTime` 之后）最新一条 assistant 记录的 `stopReason=error` → 失败
3. 正文为空、不是 `NO_REPLY`、本轮没有工具活动且没有通过 `message` 工具向本会话发送过内容 → 失败
4. 用户点了停止 → 中断（另一类，不算失败）

失败卡显示供应商原始报错（从会话库 `transcript_events` 读回，只认 10 分钟内），并给「重试」；中断卡给「继续 / 丢弃」。重试重发上一条用户消息，继续发「从断点接着写」。两个动作都新开一张卡，旧卡保留；丢弃在原卡位置替换成一行灰字。

注意 `SILENT_REPLY_TOKEN.startsWith('')` 恒为真：判断「主动静默」前必须先确认正文非空，否则空回复会被当成用户要求的静默。

长回合常以纯 `toolUse` 结束，真正答案在续跑里；这类回合已经有工具活动，不能按空回复渲染错误卡。

## 页脚数据来源

| 段 | 来源 |
|---|---|
| 调用次数、token、缓存、上下文、费用 | 会话库 `transcript_events.message.usage`，按本轮 `runId` 汇总 |
| 模型、思考档位 | 模型目录 + 会话记录 `thinkingLevel` |
| 峰谷 | `src/core/peak-pricing.js`，节假日判断引用 `china-holidays` 技能 |
| 套餐剩余 | `src/core/quota.js`：`minimax` 调 `token_plan/remains`，`open-design` 调控制台 `billing/snapshot`；同时带回 5h/周窗口的重置时间 |
| 套餐重置倒计时 | 仅当 5h 或周剩余 <10%：周剩余 ≥1% 显示 5h 重置，周剩余 <1% 显示周重置；图标 ⏳，时长压缩为 `1d2h33m` |

可选指标（峰谷、套餐、费用）各自独立 try，失败只隐藏对应字段，不影响其它页脚内容。

## 配置

配置位于 `channels.feishu`，支持多账号（`accounts.<appId>` 覆盖）。常用项：

| 配置 | 说明 |
|---|---|
| `messageFormat` | `card` 或 `post`：插件主动发送的文本用卡片还是富文本 |
| `streaming.mode` | 流式模式：`partial` 等 |
| `replyMode` | 私聊/群聊用流式还是静态回复 |
| `footer` | 页脚显示项：状态、调用、耗时、费用、峰谷、token、缓存、上下文、模型、思考、套餐剩余；`costCurrency`/`costRate` 控制币种与汇率，`quotaTtlMs` 是额度缓存，`peak` 是峰谷开关 |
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
| `reply_payload_sending` | 取消后台回合的纯文本/非交互卡片工具提示；即使会话有活动流式卡片也取消（这些 payload 走 routeReply，不会进入卡片工具面板） |

`before_tool_call` 在 OpenClaw 里是 fail-closed 的：钩子抛错会阻断工具调用。所有钩子体都必须自带 try/catch。
