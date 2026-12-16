# 开发运维手册

## 1. 仓库与安装目录

| | 路径 |
|---|---|
| 开发仓库 | `~/.openclaw/workspace/repos/openclaw-lark-2`（分支 `integrated`） |
| 运行目录 | `~/.openclaw/extensions/openclaw-lark-2` |

两者是**逐文件同步**，不是软链。改仓库代码不影响运行中的插件，必须复制过去再重载。

推荐用同步脚本（不删除运行目录独有文件，自动跳过 `node_modules`、`.git`、`tests`、`docs`）：

```bash
bash ~/.openclaw/workspace/scripts/lark2-switch/sync-from-repo.sh
```

也可以按改动范围手工复制：

```bash
INST=~/.openclaw/extensions/openclaw-lark-2
cp -p index.js openclaw.plugin.json "$INST"/
cp -p src/card/*.js src/card/*.d.ts "$INST/src/card"/
cp -p src/core/config-schema.js "$INST/src/core"/
```

同步前先备份目标文件：

```bash
B=~/.openclaw/workspace/scripts/lark2-switch/backup/$(date +%Y%m%d-%H%M%S)
mkdir -p "$B/src/card"
cp -p "$INST/src/card/xxx.js" "$B/src/card/"
```

## 2. 让改动生效

```bash
openclaw plugins reload openclaw-lark-2 --accept-capabilities --wait
```

三个必须知道的限制：

1. **不能在 agent 回合进行中执行。** 本回合持有插件，drain 会等 60 秒后失败，报 `plugin admitted work did not settle within 60s`。
2. `plugins enable` **不支持** `--wait`；`plugins reload` 支持。
3. 改清单的 `contracts`（如新增 `conversationAccess`）需要能力同意，用 `--accept-capabilities`。未同意时 `openclaw plugins inspect` 会给出 WARN。

### 在回合外执行的办法

用 systemd 定时在本轮回复结束后跑：

```bash
systemd-run --user --collect --unit=my-reload-$(date +%s) --on-active=20 \
  --setenv=PATH="/home/ubuntu/.openclaw/tmp/agent-cli:/usr/local/bin:/usr/bin:/bin" \
  /home/ubuntu/.openclaw/workspace/scripts/lark2-switch/reload-lark2.sh \
  /home/ubuntu/.openclaw/workspace/output/reload.log
```

`reload-lark2.sh` 会重试 6 次、每次间隔 30 秒。

改的是插件源码、不是仅配置时，也可以直接重启 Gateway（会短暂中断当前会话）：

```bash
openclaw gateway restart --wait 8s
```

重启前先 `bash scripts/lark2-switch/sync-from-repo.sh` 同步代码。`plugins reload` 与 Gateway 重启二选一，目的都是让进程加载新代码。

## 3. 代码同步与回退

仓库是唯一源，运行目录只接收同步结果。历史补丁流程（`lark2-local-fixes.patch`）已退役，不再手工打补丁；重装/升级后直接用 `sync-from-repo.sh` 覆盖源码文件。

同步前备份受影响文件：

```bash
B=~/.openclaw/workspace/scripts/lark2-switch/backup/$(date +%Y%m%d-%H%M%S)
mkdir -p "$B/src/card" "$B/src/core"
cp -p ~/.openclaw/extensions/openclaw-lark-2/src/card/builder.js "$B/src/card/"
cp -p ~/.openclaw/extensions/openclaw-lark-2/src/core/quota.js "$B/src/core/"
```

同步后校验：

```bash
for f in src/card/builder.js src/core/quota.js; do
  diff -q ~/.openclaw/workspace/repos/openclaw-lark-2/$f \
          ~/.openclaw/extensions/openclaw-lark-2/$f || echo "UNSYNCED $f"
done
```

局部回退：用备份覆盖被改文件，再重载或重启 Gateway。

## 4. 回退

**局部回退**：用备份覆盖被改的文件，再重载。

**整体回退**：`scripts/lark2-switch/rollback.sh`。它做的是**放弃本插件、退回官方 `@openclaw/feishu`**：整份恢复切换前的 `openclaw.json`（官方插件启用、`openclaw-lark-2` 停用），然后重启 Gateway，连带撤掉 `streaming`、`replyMode`、`footer` 等配置。

只想撤销代码改动、继续用本插件时，不要用它：用备份覆盖被改文件再重载即可。

## 5. 测试

```bash
npx vitest run tests/card --maxWorkers=2
npx vitest run tests/messaging --maxWorkers=1
```

- 当前规模：`tests/card` 18 个文件；`tests/messaging` 27 个文件。
- 两个目录**分开跑**。合并跑会超过本机命令的内存上限（约 800 MiB），报 `shared host exec memory budget was exceeded`。
- `tests/card/tool-use-config.test.ts` 依赖本机会话库，偶发初始化超时，单独重跑即可。
- 工具步骤标题相关的三个测试文件：`tests/card/tool-use-display.test.ts`（取值顺序、转发工具识别、截断、脱敏）、`exec-title-prompt.test.ts`（会话判定、开关）、`exec-title-gate.test.ts`（拦截与放行）。
- 改动卡片逻辑时，除了跑测试，还要在飞书客户端实机看一次。

## 6. 验证改动是否生效

改完代码、同步、重载之后，按这三步确认。不要只看「重载成功」，那只说明代码加载了，不说明行为符合预期。

**第一步：确认重载换了新代码**

```bash
tail -5 ~/.openclaw/workspace/output/tool-title-plan/reload.log   # 或你指定的日志路径
openclaw plugins inspect openclaw-lark-2                          # Status: enabled，无 WARN
journalctl --user -u openclaw-gateway --since "5 min ago" | grep plugin-reload
```

重载日志里应出现 `Reloaded plugin "openclaw-lark-2" (generation N)`，N 比上一次大。

**第二步：确认规则注入**

注入的规则不会写进日志，只能间接确认。两种办法：

1. **临时探针**：在 `onToolStart` 加一行日志，只记工具名、参数键名、`title` 长度，标注 `TEMP-TOOL-TITLE-PROBE`，确认后立刻撤销。不要记参数内容。
2. **看行为**：故意发一次 exec 调用，如果第一次被拒、重试后补上标题，说明规则和拦截都在工作。

**第三步：实机看卡片**

在飞书里让我做一次命令行操作，展开工具面板：

| 观察点 | 期望 |
|---|---|
| exec 步骤标题 | 意图描述，如「查看系统负载」 |
| 非 exec 步骤 | 中文动作名，如「读取文件」「联网搜索」 |
| 缺标题的调用 | 被拒绝一次，随后重试成功 |

群聊和话题要单独验一次，会话键格式与私聊不同。

## 6.1 OpenDesign 套餐剩余的 Cookie

页脚「套餐剩余」对 `open-design` 走控制台接口，需要浏览器登录态：

```
/etc/open-design/quota.json   (0600, ubuntu)
{"workspaceId":"...","cookie":"__Secure-better-auth.session_token=...","savedAt":"..."}
```

导出方式：在已登录的 OpenDesign 浏览器里用 CDP 执行一次 `Network.getAllCookies`，取 `amr-api.open-design.ai` 域的 Cookie，与 workspaceId 一起写入该文件。

失效表现：页脚不再显示这一项，其它字段正常。处理：浏览器重新登录，再导出一次。文件缺失或接口 401 时插件静默跳过，不影响回复。

## 6.2 页脚套餐重置倒计时

规则：

- 仅当 5h 或周剩余低于 10% 时显示。
- 周剩余 ≥1%：显示 5h 重置时间；周剩余 <1%：显示周重置时间。
- 图标固定 ⏳，时长格式 `1d2h33m`。

验证方法：

1. 切到 `minimax/minimax-m3`（当前 5h 为 0%、周约 64%），footer 应出现类似 `套餐剩余 5h 0% / 周 64% ⏳ 2h40m后`。
2. 切回 `open-design/deepseek-v4.1-flash`（5h、周都高于 10%），不应出现 ⏳。
3. 若数值正确但没有倒计时，检查 `src/core/quota.js` 是否已同步、Gateway 是否已重启。

## 7. 排错

| 现象 | 原因与处理 |
|---|---|
| 卡片不更新、工具面板冻结 | 检查 `flush-controller` 的节流与序号是否冲突；看日志 `feishu/card/streaming` |
| 报错 300305 | 卡片元素超限。看工具步骤元素预算是否生效 |
| 报错 300301 | 元素 ID 重复。工具面板的 `element_id` 必须唯一且稳定 |
| 报错 99992354 | 回复锚点不是原生 `om_` 消息 ID |
| 工具面板不显示 | verbose 档位被解析为 off；多 agent 无默认 agent 时会走到这个分支 |
| 长任务结束弹「请求未完成」，但正文已发出 | 空回复误判。本轮有工具活动或 `message` 工具发送时不应判失败；确认 `streaming-card-controller.js` 已同步并重启 |
| 长任务进行中仍出现单独的 Exec/Yield 消息 | `hideBackgroundToolNotices` 旧逻辑在「有活动卡片」时放行；确认 `background-tool-notice.js` 已同步并重启 |
| 思考阶段卡片没有铺满 | 卡片缺 `width_mode: 'fill'`；检查 `builder.js` 的预回答卡片与运行目录是否一致 |
| 套餐有数值但没有 ⏳ 倒计时 | 剩余仍高于 10%，或该 provider 的额度接口没有返回重置时间 |
| `/` 面板顺序仍乱 | 检查 `slashCommands.sort` 是否为 `alphabetical`；首次重排会删除并重建本插件命令，需等待约 30 秒；看日志 `slash commands reordered alphabetically` |
| 点了下拉/按钮卡片没反应 | 卡片回调是同步请求响应：更新卡片必须放在响应里返回，异步更新会被随后的重绘覆盖 |
| 下拉框在旧卡片里不更新 | 卡片是发送时的快照，配置变了要重新发 `/models` |
| 步骤标题总是「执行命令」 | 模型没写 `title`；或这条命令刚被拦截过、处于 2 分钟放行窗口；或会话不是飞书 |
| 插件检查提示需要能力同意 | 用 `plugins enable <id> --accept-capabilities`（注意不能在回合内） |
| 改完代码没效果 | 只改了仓库没同步，或没有重载 |

日志位置：

- 进程日志：`journalctl --user -u openclaw-gateway`
- 结构化日志：`~/.openclaw/logs/openclaw-YYYY-MM-DD.log`（插件日志也在这里，含 `tool-title-probe` 之类的调试行）

## 8. 版本适配

插件适配 OpenClaw 2026.8.1 及以上的 2.0 SDK。已知的兼容点：

- 会话读取优先用异步接口 `getSessionEntryAsync`，同步读取已废弃
- 插件 SDK 子路径可能随版本变动，调用点集中在 `src/core`，便于集中修改
- 上游 API 变更时，先跑 `openclaw plugins inspect <id>` 看诊断，再看进程日志
