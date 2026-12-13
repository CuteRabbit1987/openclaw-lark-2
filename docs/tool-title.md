# 工具步骤标题

卡片工具面板里每一步的标题，目标是显示**这次调用在干什么**，而不是 `Run command` 这类通用名。

## 取值顺序

1. 参数 `description`
2. 参数 `title`（OpenClaw 的 exec 工具自带这个字段）
3. 中文动作名（映射表）
4. 「调用工具」

意图文本会做通用清洗和密钥脱敏，超过 40 字截断加省略号。详情行不会重复已经用作标题的那句话。

## 中文动作名

映射表覆盖常规工具和 OpenClaw 后期新增的工具，例如：

| 工具 | 中文名 |
|---|---|
| `exec` / `bash` | 执行命令 |
| `read` | 读取文件 |
| `write` / `edit` / `apply_patch` | 编辑文件 |
| `web_search` | 联网搜索 |
| `web_fetch` / `tavily_extract` | 抓取网页 |
| `grep` | 搜索文本 |
| `glob` | 搜索文件 |
| `sessions_spawn` | 运行子代理 |
| `message` | 收发消息 |
| `tool_search` | 查找工具 |
| `progress_card` | 更新进度卡 |
| `memory_search` | 检索记忆 |
| `automations` | 定时任务 |

`dispatch_action` 会按它转发的 `id` 和 `args` 显示为实际工具，例如转发到 `web_search` 时显示「联网搜索」并带搜索词。

## 让模型真的写标题

OpenClaw 的 `title` 参数是可选的，模型经常省略。为此有两层机制，都只对飞书会话生效，共用一个开关：

**第一层：每轮注入规则**

`before_prompt_build` 钩子在飞书会话的系统上下文末尾追加一行：

> 调用 exec 必须填 title（必填）：一句不超过 30 字的中文目的说明，如「查看系统负载」；不写「执行命令」，不写密钥，缺失会被拒绝。

**第二层：拦截**

`before_tool_call` 钩子检查飞书会话里的 exec 调用。没有 `title` 时直接拒绝，并把原因返回给模型：

> exec 调用被拒绝：缺少 title 参数。请用 title 写一句不超过 30 字的中文，说明这次操作的目的（例如「查看系统负载」），然后重试同一条命令。

模型重试时通常就会补上标题。防死循环的规则：**同一条命令在 2 分钟内只拦一次**，第二次直接放行，标题回退为「执行命令」。最坏情况是显示不理想，不会卡住任务。

## 配置

| 项 | 位置 | 默认 | 说明 |
|---|---|---|---|
| `execTitlePrompt` | `channels.feishu` | `true` | 关闭后不再注入规则，也不再拦截 |

## 相关文件

| 文件 | 职责 |
|---|---|
| `src/card/tool-use-display.js` | 标题、详情、图标、状态的生成与映射表 |
| `src/card/tool-use-trace-store.js` | 步骤存储（参数、时长、状态） |
| `src/card/exec-title-prompt.js` | 规则文本与会话判定 |
| `src/card/exec-title-gate.js` | 拦截与防死循环 |
| `index.js` | 两个钩子的接线 |

## 测试

```bash
npx vitest run tests/card/tool-use-display.test.ts
npx vitest run tests/card/exec-title-prompt.test.ts
npx vitest run tests/card/exec-title-gate.test.ts
```

覆盖：标题取值顺序、转发工具的识别、截断、脱敏、会话判定、开关、拦截与放行。

## 已知限制

- 规则是提示，模型仍可能不写；拦截只保证「被拒绝后重试大概率会补」，不保证一定补。
- 拦截会让被拒的那次调用短暂出现在面板里，显示为失败步骤。这是拦截的代价。
- 子代理会话（`agent:<id>:subagent:<uuid>`）不在作用范围内。
- 非飞书通道不受影响。
