"use strict";
/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Register OpenClaw slash commands into Feishu's `/` command panel.
 *
 * Feishu exposes `application/v7/app_slash_commands` (create/list/update/delete,
 * scopes `application:app_slash_command:read|write`). Commands registered there
 * appear in the client's "选择指令" panel when the user types `/` in a direct
 * chat, each with a description — something the older bot custom menu cannot do
 * (no public API, backend-only, and it sits next to the input box rather than in
 * the `/` autocomplete).
 *
 * The sync is declarative and safe:
 *   - only commands listed in {@link COMMAND_CATALOG} are managed;
 *   - existing commands with the same name get their description refreshed;
 *   - missing ones are created;
 *   - unknown commands (registered by another tool) are never deleted.
 *
 * Feishu has no order field: the panel follows the create_time order of
 * `app_slash_commands` (newest first). To make the panel alphabetical, the
 * managed commands are deleted and recreated in reverse alphabetical order,
 * one per second so each gets a distinct create_time.
 *
 * Registration is best-effort: a failure (missing scope, unreleased app version,
 * network) is logged and never blocks message handling.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.COMMAND_CATALOG = void 0;
exports.resolveSlashCommandEntries = resolveSlashCommandEntries;
exports.syncSlashCommands = syncSlashCommands;
exports.isSlashCommandsEnabled = isSlashCommandsEnabled;
const lark_logger_1 = require("../core/lark-logger.js");
const log = (0, lark_logger_1.larkLogger)('channel/slash-commands');
const API_PATH = '/open-apis/application/v7/app_slash_commands';
/** Icon shown in the panel; one shape for every command keeps the list tidy. */
const ICON_KEY = 'skill_outlined';
/**
 * Command name → Chinese description.
 *
 * Keys are OpenClaw's canonical native command names; anything not listed here
 * is not registered, so the panel stays short and every entry reads well in
 * Chinese.
 */
exports.COMMAND_CATALOG = {
    help: '显示可用命令',
    commands: '列出全部斜杠命令',
    status: '查看当前状态',
    model: '查看或切换模型',
    models: '列出供应商与模型',
    think: '设置思考档位',
    reasoning: '切换思考过程显示',
    verbose: '切换详细模式',
    new: '开启新会话',
    reset: '重置当前会话',
    compact: '压缩会话上下文',
    stop: '停止当前任务',
    steer: '给运行中的任务补充指令',
    usage: '查看用量与费用',
    context: '查看上下文构成',
    tools: '查看运行时工具',
    skill: '按名称运行技能',
    goal: '查看或控制当前目标',
    subagents: '查看子代理运行情况',
    agents: '列出代理与会话绑定',
    session: '管理会话绑定与生命周期',
    queue: '调整队列设置',
    whoami: '查看自己的身份 ID',
    dashboard: '打开或更新会话面板',
    diagnostics: '收集诊断信息',
    approve: '批准或拒绝待处理请求',
};
/** Description bodies in Feishu's shape. */
function describe(zh) {
    return {
        default_value: zh,
        i18n: { zh_cn: zh },
        icon: { icon_key: ICON_KEY },
    };
}
/**
 * Build the entries to register, honouring an optional allowlist.
 *
 * @param {string[]=} only Restrict registration to these names.
 * @returns {Array<{ command: string, description: ReturnType<typeof describe> }>}
 */
function resolveSlashCommandEntries(only) {
    const allow = Array.isArray(only) && only.length > 0 ? new Set(only) : undefined;
    return Object.entries(exports.COMMAND_CATALOG)
        .filter(([name]) => (allow ? allow.has(name) : true))
        .sort(([a], [b]) => a.localeCompare(b, 'en'))
        .map(([command, zh]) => ({ command, description: describe(zh) }));
}
/** Feishu adds newest first; create Z→A so the panel reads A→Z. */
function slashCommandCreateOrder(entries) {
    return [...entries].sort((a, b) => b.command.localeCompare(a.command, 'en'));
}
/** Read the current switch value; default on. */
function isSlashCommandsEnabled(cfg) {
    return cfg?.channels?.feishu?.slashCommands?.enabled !== false;
}
/**
 * Reconcile the app's slash commands with {@link COMMAND_CATALOG}.
 *
 * @param {{ client: { request: Function }, cfg?: unknown, log?: { info: Function, warn: Function } }} params
 * @returns {Promise<{ created: string[], updated: string[], skipped: string[], failed: string[] }>}
 */
async function syncSlashCommands(params) {
    const { client, cfg, delayMs = 1100 } = params;
    const out = { created: [], updated: [], skipped: [], failed: [], reordered: false };
    if (!isSlashCommandsEnabled(cfg))
        return out;
    if (!client || typeof client.request !== 'function')
        return out;
    const only = cfg?.channels?.feishu?.slashCommands?.only;
    const wanted = resolveSlashCommandEntries(only);
    if (wanted.length === 0)
        return out;

    let existing = [];
    try {
        const res = await client.request({ method: 'GET', url: API_PATH });
        if (res?.code !== 0) {
            log.warn('list slash commands failed', { code: res?.code, msg: res?.msg });
            out.failed.push(...wanted.map((w) => w.command));
            return out;
        }
        existing = Array.isArray(res?.data?.items) ? res.data.items : [];
    }
    catch (err) {
        log.warn('list slash commands threw', { error: String(err) });
        out.failed.push(...wanted.map((w) => w.command));
        return out;
    }

    const byName = new Map(existing.map((it) => [String(it?.command ?? ''), it]));
    const sortMode = cfg?.channels?.feishu?.slashCommands?.sort ?? 'alphabetical';
    if (sortMode === 'alphabetical') {
        const wantedNames = new Set(wanted.map((entry) => entry.command));
        const existingManaged = existing
            .map((it) => String(it?.command ?? ''))
            .filter((name) => wantedNames.has(name));
        const alreadyAlphabetical = existingManaged.length === wanted.length
            && existingManaged.every((name, index) => name === wanted[index].command);
        if (!alreadyAlphabetical && existingManaged.length > 0) {
            const removed = [];
            let failedDelete;
            for (const name of existingManaged) {
                const item = byName.get(name);
                try {
                    const res = await client.request({
                        method: 'DELETE',
                        url: `${API_PATH}/${item.command_id}`,
                    });
                    if (res?.code === 0)
                        removed.push(name);
                    else {
                        failedDelete = name;
                        log.warn('delete slash command failed', { command: name, code: res?.code, msg: res?.msg });
                        break;
                    }
                }
                catch (err) {
                    failedDelete = name;
                    log.warn('delete slash command threw', { command: name, error: String(err) });
                    break;
                }
            }
            if (!failedDelete) {
                const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
                for (const entry of slashCommandCreateOrder(wanted)) {
                    try {
                        const res = await client.request({ method: 'POST', url: API_PATH, data: entry });
                        if (res?.code === 0)
                            out.created.push(entry.command);
                        else {
                            out.failed.push(entry.command);
                            log.warn('recreate slash command failed', { command: entry.command, code: res?.code, msg: res?.msg });
                        }
                    }
                    catch (err) {
                        out.failed.push(entry.command);
                        log.warn('recreate slash command threw', { command: entry.command, error: String(err) });
                    }
                    await sleep(delayMs);
                }
                out.reordered = true;
                log.info('slash commands reordered alphabetically', { removed: removed.length, created: out.created.length });
                return out;
            }
            log.warn('slash command reorder skipped; falling back to normal sync', { failedDelete });
        }
    }
    for (const entry of wanted) {
        const current = byName.get(entry.command);
        try {
            if (!current) {
                const res = await client.request({ method: 'POST', url: API_PATH, data: entry });
                if (res?.code === 0) {
                    out.created.push(entry.command);
                }
                else {
                    out.failed.push(entry.command);
                    log.warn('create slash command failed', { command: entry.command, code: res?.code, msg: res?.msg });
                }
                continue;
            }
            const sameText = current?.description?.default_value === entry.description.default_value;
            if (sameText) {
                out.skipped.push(entry.command);
                continue;
            }
            const res = await client.request({
                method: 'PATCH',
                url: `${API_PATH}/${current.command_id}`,
                data: { description: entry.description },
            });
            if (res?.code === 0) {
                out.updated.push(entry.command);
            }
            else {
                out.failed.push(entry.command);
                log.warn('update slash command failed', { command: entry.command, code: res?.code, msg: res?.msg });
            }
        }
        catch (err) {
            out.failed.push(entry.command);
            log.warn('sync slash command threw', { command: entry.command, error: String(err) });
        }
    }
    if (out.created.length || out.updated.length || out.failed.length) {
        log.info('slash commands synced', out);
    }
    return out;
}
