"use strict";
/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Per-turn system hint asking the model to write a title for every exec call.
 *
 * The Feishu card shows the agent's own one-line reason (the exec `title`
 * argument) as the step headline. The field is optional in OpenClaw's tool
 * schema, so models skip it often; this hint makes the requirement explicit on
 * every turn of a Feishu conversation without touching any agent's workspace
 * rules.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.EXEC_TITLE_RULE = void 0;
exports.isFeishuSessionKey = isFeishuSessionKey;
exports.isExecTitlePromptEnabled = isExecTitlePromptEnabled;
exports.buildExecTitlePromptResult = buildExecTitlePromptResult;
/**
 * Kept short on purpose: it is injected into every turn's system context, so
 * it must stay small and stable to remain cacheable.
 */
exports.EXEC_TITLE_RULE = '调用 exec 必须填 title（必填）：一句不超过 30 字的中文目的说明，如「查看系统负载」；不写「执行命令」，不写密钥，缺失会被拒绝。';
/**
 * Feishu conversations are keyed `agent:<agentId>:feishu:<chatKind>:<id>`.
 * Subagent runs (`agent:<agentId>:subagent:<uuid>`) and other channels do not
 * match, so they are left alone.
 */
function isFeishuSessionKey(sessionKey) {
    if (typeof sessionKey !== 'string' || !sessionKey)
        return false;
    const parts = sessionKey.split(':');
    return parts.length >= 3 && parts[0] === 'agent' && parts[2] === 'feishu';
}
/** Channel-level switch; default on. */
function isExecTitlePromptEnabled(cfg) {
    const value = cfg?.channels?.feishu?.execTitlePrompt;
    return value !== false;
}
/**
 * Hook body. Never throws: a prompt hook failure would be logged and skipped,
 * but there is no reason to risk a noisy error per turn.
 */
function buildExecTitlePromptResult(params) {
    try {
        const { event, ctx, cfg } = params ?? {};
        const sessionKey = ctx?.sessionKey ?? event?.sessionKey;
        if (!isFeishuSessionKey(sessionKey))
            return undefined;
        if (!isExecTitlePromptEnabled(cfg))
            return undefined;
        return { appendSystemContext: exports.EXEC_TITLE_RULE };
    }
    catch {
        return undefined;
    }
}
