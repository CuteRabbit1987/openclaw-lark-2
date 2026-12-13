"use strict";
/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Gate that makes the exec `title` argument non-optional on Feishu turns.
 *
 * A prompt hint raises compliance but cannot guarantee it; the card's step
 * headline depends on this field, so a missing title is refused once per
 * command. The model then retries with a title. The same command is let
 * through if it arrives again without one inside the window, so a model that
 * cannot or will not supply it can never loop forever.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.EXEC_TITLE_REQUIRED_REASON = void 0;
exports.shouldBlockMissingTitle = shouldBlockMissingTitle;
exports.resetExecTitleGate = resetExecTitleGate;
const exec_title_prompt_1 = require("./exec-title-prompt.js");
exports.EXEC_TITLE_REQUIRED_REASON =
    'exec 调用被拒绝：缺少 title 参数。请用 title 写一句不超过 30 字的中文，说明这次操作的目的（例如「查看系统负载」），然后重试同一条命令。';
/** Refuse the same command at most once per window, so a retry always passes. */
const RETRY_WINDOW_MS = 2 * 60 * 1000;
const MAX_TRACKED_SESSIONS = 256;
/** sessionKey -> { hash, at } of the last refused command. */
const refused = new Map();
function hashCommand(command) {
    let hash = 0;
    for (let i = 0; i < command.length; i += 1) {
        hash = (hash * 31 + command.charCodeAt(i)) | 0;
    }
    return hash;
}
function prune(now) {
    for (const [key, entry] of refused) {
        if (now - entry.at > RETRY_WINDOW_MS)
            refused.delete(key);
    }
    while (refused.size > MAX_TRACKED_SESSIONS) {
        const oldest = refused.keys().next();
        if (oldest.done)
            break;
        refused.delete(oldest.value);
    }
}
/**
 * Returns a block decision when an exec call on a Feishu session carries no
 * title, or undefined to let the call proceed. Never throws.
 */
function shouldBlockMissingTitle(params) {
    try {
        const { toolName, params: toolParams, sessionKey, cfg, now = Date.now() } = params ?? {};
        if (toolName !== 'exec')
            return undefined;
        if (!(0, exec_title_prompt_1.isFeishuSessionKey)(sessionKey))
            return undefined;
        if (!(0, exec_title_prompt_1.isExecTitlePromptEnabled)(cfg))
            return undefined;
        const title = typeof toolParams?.title === 'string' ? toolParams.title.trim() : '';
        if (title)
            return undefined;
        const command = typeof toolParams?.command === 'string' ? toolParams.command : '';
        if (!command.trim())
            return undefined;
        prune(now);
        const previous = refused.get(sessionKey);
        const hash = hashCommand(command);
        if (previous && previous.hash === hash && now - previous.at < RETRY_WINDOW_MS) {
            return undefined;
        }
        refused.set(sessionKey, { hash, at: now });
        return { block: true, blockReason: exports.EXEC_TITLE_REQUIRED_REASON };
    }
    catch {
        return undefined;
    }
}
/** Test hook: forget every refusal. */
function resetExecTitleGate() {
    refused.clear();
}
