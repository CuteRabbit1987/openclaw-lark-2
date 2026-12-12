"use strict";
/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Runtime store for structured tool-use steps.
 *
 * The Feishu card renderer reads from this store by session key so it can
 * render observable, replayable tool execution without relying purely on
 * reply payload text.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.startToolUseTraceRun = startToolUseTraceRun;
exports.clearToolUseTraceRun = clearToolUseTraceRun;
exports.recordToolUseStart = recordToolUseStart;
exports.recordToolUseEnd = recordToolUseEnd;
exports.getToolUseTraceSteps = getToolUseTraceSteps;
exports.subscribeToolUseTrace = subscribeToolUseTrace;
exports.sanitizeTraceValue = sanitizeTraceValue;
const reasoning_utils_1 = require("./reasoning-utils.js");
const TRACE_TTL_MS = 30 * 60 * 1000;
const MAX_SESSION_TRACES = 128;
const MAX_STEPS_PER_SESSION = 256;
const STEP_RUNNING_TIMEOUT_MS = 5 * 60 * 1000;
const GENERIC_STRING_LIMIT = 512;
const RESULT_STRING_LIMIT = 1024;
const COMMAND_STRING_LIMIT = 4096;
const PATH_STRING_LIMIT = 2048;
const sessionTraces = new Map();
/** sessionKey -> listeners notified after a step is recorded or updated. */
const traceListeners = new Map();
/** Start events for the same call within this window are merged into one step. */
const START_DEDUP_WINDOW_MS = 5_000;
/**
 * Subscribe to step changes for one session (used by the streaming card to
 * refresh its tool-use panel as soon as a tool starts or finishes).
 * Returns an unsubscribe function.
 */
function subscribeToolUseTrace(sessionKey, listener) {
    if (!sessionKey || typeof listener !== 'function')
        return () => { };
    let set = traceListeners.get(sessionKey);
    if (!set) {
        set = new Set();
        traceListeners.set(sessionKey, set);
    }
    set.add(listener);
    return () => {
        const current = traceListeners.get(sessionKey);
        if (!current)
            return;
        current.delete(listener);
        if (current.size === 0)
            traceListeners.delete(sessionKey);
    };
}
function notifyTraceListeners(sessionKey) {
    const set = traceListeners.get(sessionKey);
    if (!set)
        return;
    for (const listener of [...set]) {
        try {
            listener();
        }
        catch {
            // Listeners are UI refresh triggers; never let one break recording.
        }
    }
}
function startToolUseTraceRun(sessionKey) {
    if (!sessionKey)
        return;
    pruneTraceStore();
    sessionTraces.set(sessionKey, {
        nextSeq: 1,
        updatedAt: Date.now(),
        steps: [],
        currentRunId: undefined,
    });
}
function clearToolUseTraceRun(sessionKey) {
    if (!sessionKey)
        return;
    sessionTraces.delete(sessionKey);
}
function recordToolUseStart(params) {
    const { sessionKey, toolName, toolParams, toolCallId, runId } = params;
    if (!sessionKey || !toolName)
        return;
    const state = sessionTraces.get(sessionKey);
    if (!state)
        return;
    if (runId) {
        if (state.currentRunId === undefined) {
            state.currentRunId = runId;
        }
        else if (state.currentRunId !== runId) {
            return;
        }
    }
    const now = Date.now();
    const sanitizedParams = sanitizeTraceValue(toolParams, 0, { source: 'params' });
    // The same call is reported twice: by the plugin's before_tool_call hook
    // and by core's onToolStart callback. Merge them into one step instead of
    // rendering a duplicate row that stays "Running" forever.
    const existing = findDuplicateStartIndex(state.steps, toolName, sanitizedParams, toolCallId, now);
    if (existing >= 0) {
        const step = state.steps[existing];
        if (step) {
            if (toolCallId && !step.toolCallId)
                step.toolCallId = toolCallId;
            if (runId && !step.runId)
                step.runId = runId;
            if (!step.params && sanitizedParams)
                step.params = sanitizedParams;
            state.updatedAt = now;
        }
        return;
    }
    if (state.steps.length >= MAX_STEPS_PER_SESSION) {
        state.steps.splice(0, state.steps.length - MAX_STEPS_PER_SESSION + 1);
    }
    state.steps.push({
        id: `${state.nextSeq}`,
        seq: state.nextSeq,
        toolName,
        toolCallId: toolCallId || undefined,
        runId: runId || undefined,
        params: sanitizedParams,
        status: 'running',
        startedAt: now,
    });
    state.nextSeq += 1;
    state.updatedAt = now;
    notifyTraceListeners(sessionKey);
}
function recordToolUseEnd(params) {
    const { sessionKey, toolName, toolParams, toolCallId, runId, result, error, durationMs } = params;
    if (!sessionKey || !toolName)
        return;
    const state = sessionTraces.get(sessionKey);
    if (!state)
        return;
    if (runId && state.currentRunId !== undefined && state.currentRunId !== runId) {
        return;
    }
    const now = Date.now();
    const sanitizedParams = sanitizeTraceValue(toolParams, 0, { source: 'params' });
    const pendingIndex = findPendingStepIndex(state.steps, toolName, sanitizedParams, toolCallId);
    const failed = Boolean(error) || isFailedToolResult(result);
    if (pendingIndex >= 0) {
        const step = state.steps[pendingIndex];
        if (!step)
            return;
        step.status = failed ? 'error' : 'success';
        step.result = sanitizeTraceValue(result, 0, { source: 'result' });
        step.error = error ? (0, reasoning_utils_1.truncateText)(error, 160) : undefined;
        step.durationMs = durationMs;
        step.finishedAt = now;
        if (!step.params && sanitizedParams) {
            step.params = sanitizedParams;
        }
        state.updatedAt = now;
        notifyTraceListeners(sessionKey);
        return;
    }
    state.steps.push({
        id: `${state.nextSeq}`,
        seq: state.nextSeq,
        toolName,
        toolCallId: toolCallId || undefined,
        runId: runId || undefined,
        params: sanitizedParams,
        result: sanitizeTraceValue(result, 0, { source: 'result' }),
        error: error ? (0, reasoning_utils_1.truncateText)(error, 160) : undefined,
        durationMs,
        status: failed ? 'error' : 'success',
        startedAt: now,
        finishedAt: now,
    });
    state.nextSeq += 1;
    state.updatedAt = now;
    notifyTraceListeners(sessionKey);
}
/**
 * A missing `error` is not proof of success (see OpenClaw after_tool_call
 * docs). Recognise the explicit failure markers tools put in their result.
 */
function isFailedToolResult(result) {
    if (!result || typeof result !== 'object')
        return false;
    if (result.isError === true)
        return true;
    const details = result.details;
    const status = typeof result.status === 'string'
        ? result.status
        : details && typeof details === 'object' && typeof details.status === 'string'
            ? details.status
            : undefined;
    return status === 'failed' || status === 'error';
}
function findDuplicateStartIndex(steps, toolName, params, toolCallId, now) {
    if (toolCallId) {
        for (let index = steps.length - 1; index >= 0; index -= 1) {
            if (steps[index]?.toolCallId === toolCallId)
                return index;
        }
    }
    const normalizedToolName = (0, reasoning_utils_1.normalizeToolName)(toolName);
    const paramsKey = fingerprintTraceValue(params);
    for (let index = steps.length - 1; index >= 0; index -= 1) {
        const step = steps[index];
        if (!step || step.status !== 'running')
            continue;
        // Two different call ids are two concurrent calls, never duplicates.
        if (step.toolCallId && toolCallId && step.toolCallId !== toolCallId)
            continue;
        if ((0, reasoning_utils_1.normalizeToolName)(step.toolName) !== normalizedToolName)
            continue;
        if (now - step.startedAt > START_DEDUP_WINDOW_MS)
            continue;
        if (fingerprintTraceValue(step.params) === paramsKey)
            return index;
    }
    return -1;
}
function getToolUseTraceSteps(sessionKey) {
    if (!sessionKey)
        return [];
    const state = sessionTraces.get(sessionKey);
    if (!state)
        return [];
    if (Date.now() - state.updatedAt > TRACE_TTL_MS) {
        sessionTraces.delete(sessionKey);
        return [];
    }
    const now = Date.now();
    return state.steps.map((step) => {
        if (step.status === 'running' && now - step.startedAt > STEP_RUNNING_TIMEOUT_MS) {
            return { ...step, status: 'error', error: 'timed out', finishedAt: now };
        }
        return { ...step };
    });
}
function findPendingStepIndex(steps, toolName, params, toolCallId) {
    if (toolCallId) {
        for (let index = steps.length - 1; index >= 0; index -= 1) {
            const step = steps[index];
            if (!step || step.status !== 'running')
                continue;
            if (step.toolCallId === toolCallId)
                return index;
        }
    }
    const normalizedToolName = (0, reasoning_utils_1.normalizeToolName)(toolName);
    const paramsKey = fingerprintTraceValue(params);
    for (let index = steps.length - 1; index >= 0; index -= 1) {
        const step = steps[index];
        if (!step || step.status !== 'running')
            continue;
        if ((0, reasoning_utils_1.normalizeToolName)(step.toolName) !== normalizedToolName)
            continue;
        if (fingerprintTraceValue(step.params) !== paramsKey)
            continue;
        return index;
    }
    for (let index = steps.length - 1; index >= 0; index -= 1) {
        const step = steps[index];
        if (!step || step.status !== 'running')
            continue;
        if ((0, reasoning_utils_1.normalizeToolName)(step.toolName) !== normalizedToolName)
            continue;
        return index;
    }
    return -1;
}
function pruneTraceStore() {
    const now = Date.now();
    for (const [sessionKey, state] of sessionTraces) {
        if (now - state.updatedAt > TRACE_TTL_MS) {
            sessionTraces.delete(sessionKey);
        }
    }
    if (sessionTraces.size <= MAX_SESSION_TRACES)
        return;
    const overflow = sessionTraces.size - MAX_SESSION_TRACES;
    const entries = [...sessionTraces.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
    for (const [sessionKey] of entries.slice(0, overflow)) {
        sessionTraces.delete(sessionKey);
    }
}
function sanitizeTraceValue(value, depth = 0, context = {}) {
    if (value == null)
        return undefined;
    if (typeof value === 'string') {
        const limit = resolveStringLimit(context);
        return (0, reasoning_utils_1.truncateText)(sanitizeTraceString(value, context), limit);
    }
    if (typeof value === 'number' || typeof value === 'boolean')
        return value;
    if (depth >= 2)
        return '[truncated]';
    if (Array.isArray(value)) {
        return value.slice(0, 8).map((item) => sanitizeTraceValue(item, depth + 1, { source: context.source }));
    }
    if (typeof value === 'object') {
        const input = value;
        const output = {};
        for (const [key, entryValue] of Object.entries(input).slice(0, 12)) {
            output[key] = isSensitiveKey(key)
                ? '[redacted]'
                : sanitizeTraceValue(entryValue, depth + 1, { source: context.source, key });
        }
        return output;
    }
    return (0, reasoning_utils_1.truncateText)(String(value), 180);
}
function sanitizeTraceString(value, context) {
    const redactedUrl = redactUrlParams(value);
    if (isCommandLikeKey(context.key)) {
        return (0, reasoning_utils_1.redactInlineSecrets)(redactedUrl);
    }
    return redactedUrl;
}
function resolveStringLimit(context) {
    const key = context.key?.toLowerCase() ?? '';
    if (/(?:^|_)(?:command|script|description|prompt|task)(?:$|_)/.test(key)) {
        return COMMAND_STRING_LIMIT;
    }
    if (/(?:^|_)(?:path|file|url|uri|cwd|folder|dir)(?:$|_)/.test(key)) {
        return PATH_STRING_LIMIT;
    }
    if (context.source === 'result') {
        return RESULT_STRING_LIMIT;
    }
    return GENERIC_STRING_LIMIT;
}
function isCommandLikeKey(key) {
    const normalized = key?.toLowerCase() ?? '';
    return /(?:^|_)(?:command|script)(?:$|_)/.test(normalized);
}
const SENSITIVE_KEY_RE = /secret|token|password|authorization|cookie|api[-_]?key|credential|private[-_]?key|access[-_]?key|database[-_]?url|connection[-_]?string|bearer|signing[-_]?key|encryption[-_]?key|session[-_]?id|client[-_]?secret|auth[-_]?token/i;
function isSensitiveKey(key) {
    return SENSITIVE_KEY_RE.test(key);
}
function redactUrlParams(url) {
    return url.replace(/([?&])(api_key|token|secret|key)=[^&]*/gi, '$1$2=[redacted]');
}
function fingerprintTraceValue(value) {
    if (value == null)
        return '';
    if (typeof value !== 'object')
        return String(value);
    return JSON.stringify(sortTraceValue(value));
}
function sortTraceValue(value) {
    if (Array.isArray(value))
        return value.map((item) => sortTraceValue(item));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, entryValue]) => [key, sortTraceValue(entryValue)]));
    }
    return value;
}
/** @internal — test-only helper to reset module-level state between test cases. */
