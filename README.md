# openclaw-lark-2

飞书 / Lark 通道插件，基于 OpenClaw 2.0 插件 SDK。本仓库是在上游基础上维护的分支，用于内部生产环境。

- 版本：`2026.11.1`
- 适配：OpenClaw ≥ 2026.8.1，Node 22+
- 许可：MIT

## 来源

三层关系，从下往上：

| 层 | 仓库 | 说明 |
|---|---|---|
| 官方 | [larksuite/openclaw-lark](https://github.com/larksuite/openclaw-lark) | 字节官方插件，停在 OpenClaw 1.x |
| 上游 | [Mirr0ch1/openclaw-lark-2](https://github.com/Mirr0ch1/openclaw-lark-2) | 社区移植到 2.0 SDK，本仓库的基线（`d9bab4a`，2026.11.1） |
| 本仓库 | [CuteRabbit1987/openclaw-lark-2](https://github.com/CuteRabbit1987/openclaw-lark-2) | 内部生产分支，修复实际使用中遇到的问题并补充卡片体验 |

上游仓库的 README（三方对比、功能清单、完整更新日志）仍然适用于本仓库没有触及的部分，需要时可直接查阅。

## 本分支修的问题

这些问题都是在实际使用中遇到的，能复现、有明确原因。

| 问题 | 表现 | 处理 |
|---|---|---|
| 回复锚点误用内部事件 ID | 飞书报错 `99992354`，回复发送失败 | 锚点只认原生 `om_` 开头的消息 ID |
| 命令与普通回复抢同一个队列 | 发送 `/stop`、`/model` 等命令时，要等前面的长回复结束才处理 | 命令队列与普通回复队列隔离 |
| 多 agent 场景下工具面板不显示 | 配置了多个 agent 且没有默认 agent 时，面板整个不渲染 | 修正默认 agent 解析失败被吞掉的分支 |
| 回答开始流式输出后工具面板冻结 | 工具还在跑，面板停在旧状态 | 面板独立刷新，与正文流转发解耦 |
| 工具调用重复渲染 | 卡片报 `300301`（元素 ID 重复） | 同一个工具面板只创建一次，元素 ID 稳定 |
| 长任务卡片超出元素上限 | 卡片报 `300305`，之后无法再更新 | 工具步骤元素预算，超出折叠为「还有 N 步未显示」 |
| 后台回合冒出零散工具提示 | exec 完成唤醒等场景，会单独发一条「Exec」纯文本消息；长任务卡片还在跑时同样会漏出 | 取消后台回合的纯文本/非交互卡片工具提示，不再以「是否有活动卡片」放行 |
| 长回合被误判成空回复 | 已用 `message` 工具发过内容、或跑过工具、随后还有续跑的回合，仍弹「请求未完成」错误卡 | 空回复判定排除工具活动和 `message` 工具发送；只有真正没有产出才报错 |
| 思考阶段卡片不铺满 | 预回答/流式卡片只有默认宽度，回复结束后才变宽 | 卡片 2.0 `config.width_mode: 'fill'`，所有单卡统一铺满 |
| 工具面板里只有英文通用名 | 每步只显示 `Run command`、`Read` | 见下节「工具步骤标题」 |

## 本分支新增的能力

### 卡片

- **插件主动发送的文本默认用 Markdown 卡片**（`channels.feishu.messageFormat`，可选 `card` / `post`）。
- **页脚默认显示完整信息**：状态、调用次数、耗时、费用、峰谷时段；token、缓存、上下文；模型、思考档位、套餐剩余。
- **套餐剩余低于 10% 时显示重置倒计时**：周剩余 ≥1% 显示 5h 重置，<1% 显示周重置，格式如 `🔋 剩余 5h 5% / 周 50% ⏳ 2h40m后`。
- **失败卡可重试，中断卡可继续或丢弃**：按钮新开一张卡，原卡保留。
- **工具面板默认折叠**，流式过程中也可手动展开。
- **发过消息的回合，答案自动移到卡片末尾**，避免卡片插在分片中间。

### 工具步骤标题

面板里每一步显示「这次调用在干什么」，而不是通用名。取值顺序：参数 `description` → 参数 `title` → 中文动作名 → 「调用工具」。

`dispatch_action` 会按它实际转发的工具显示，例如转发到 `web_search` 时显示「联网搜索」并带搜索词。

`title` 在 OpenClaw 里是可选参数，模型经常省略，所以加了两层机制（只对飞书会话生效，共用开关 `channels.feishu.execTitlePrompt`）：

1. 每轮对话注入一行规则，要求调用 `exec` 时填写标题。
2. 缺标题的调用会被拒绝一次并提示重试，同一条命令 2 分钟内放行，避免死循环。

### 斜杠命令面板

在飞书单聊输入 `/`，会弹出全部命令及中文说明，点选即发送。命令在机器人启动时自动同步，配置改了下次启动即更新。

面板按英文字母顺序排列：飞书没有排序字段，插件会按创建时间倒序展示，因此首次同步时按 Z→A 重建命令，最终面板从上到下为 A→Z。配置 `channels.feishu.slashCommands.sort` 可改回 `created`。

### 模型选择器

`/models` 的提供商和模型改成一个下拉框，两级在同一张卡片里完成：选提供商后卡片原地刷新，供应商下拉锁定，下方出现模型下拉；选模型后两个下拉都锁定并显示切换结果。

### 会话与消息

- 文本命令保留原始来源信息，适配 OpenClaw 12.4 的命令处理。
- 回复分发器在本轮结束前完成清理，避免下一轮读到残留状态。

## 安装

本分支按本地目录运行（内部部署），不走 ClawHub：

```bash
git clone https://github.com/CuteRabbit1987/openclaw-lark-2.git
cd openclaw-lark-2
npm install

# 同步到 OpenClaw 扩展目录（保留目标目录已有的 node_modules 与备份文件）
rsync -a --exclude node_modules --exclude .git --exclude '*.bak-*' \
  ./ ~/.openclaw/extensions/openclaw-lark-2/
```

日常改单个文件时不必整体同步，按改动的文件逐个复制即可，见 [docs/OPERATIONS.md](docs/OPERATIONS.md)。

然后在 `~/.openclaw/openclaw.json` 里启用：

```json
{ "plugins": { "entries": { "openclaw-lark-2": { "enabled": true } } } }
```

单账号最小配置：

```bash
openclaw config set channels.feishu.appId cli_xxx
openclaw config set channels.feishu.appSecret xxx
```

改代码后必须重载才会生效：

```bash
openclaw plugins reload openclaw-lark-2 --accept-capabilities --wait
```

不能在 agent 回合进行中执行，会被自身的插件占用卡住。详见 [docs/OPERATIONS.md](docs/OPERATIONS.md)。

## 配置要点

| 配置 | 默认 | 说明 |
|---|---|---|
| `messageFormat` | `card` | 主动发送文本的格式，`card` 或 `post` |
| `streaming.mode` | — | 流式模式 |
| `replyMode` | — | 私聊/群聊用流式还是静态回复 |
| `footer` | 全开 | 页脚各字段开关；`costCurrency`（CNY/USD）、`costRate`（汇率）、`quotaTtlMs`（额度缓存）、`peak`（峰谷）；套餐低于 10% 时追加 ⏳ 重置倒计时 |
| `toolUseDisplay.showFullPaths` | `false` | 详情里显示完整路径还是仅文件名 |
| `execTitlePrompt` | `true` | 工具步骤标题规则注入与拦截 |
| `hideBackgroundToolNotices` | `true` | 隐藏后台回合的纯文本/非交互卡片工具提示；不因会话里还有活动流式卡片而放行 |
| `slashCommands.sort` | `alphabetical` | `/` 面板按字母排序；`created` 保持创建顺序 |

多账号用 `channels.feishu.accounts.<appId>` 覆盖。完整字段见 `src/core/config-schema.js`。

## 架构

```mermaid
flowchart LR
  A["渠道层 · 插件<br/>收发 · 卡片 · 流式 · 去重 · 耐久入站"]
  B["身份层 · 插件<br/>accountId → lark-cli profile"]
  C["能力层 · lark-cli<br/>23 个飞书域 · 域级 skill"]
  A --> B --> C
```

卡片渲染由三个模块协作：`reply-dispatcher.js`（回调转发）、`streaming-card-controller.js`（单轮状态机）、`builder.js`（卡片 JSON 构造）。细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 开发

```bash
npm install
npx vitest run tests/card --maxWorkers=2
npx vitest run tests/messaging --maxWorkers=1
```

两个目录分开跑，合并跑会超过本机命令的内存上限。当前规模：卡片 18 个文件，消息 27 个文件。

插件为 CommonJS 源码，无构建步骤。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 结构、卡片链路、工具面板、配置、钩子 |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | 重载、补丁、回退、测试、验证、排错 |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | 全部提交的更新历史 |

## 致谢与许可

基于 [larksuite/openclaw-lark](https://github.com/larksuite/openclaw-lark)（MIT）与 [Mirr0ch1/openclaw-lark-2](https://github.com/Mirr0ch1/openclaw-lark-2) 二次开发，保留 MIT 许可。
