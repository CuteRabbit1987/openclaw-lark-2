"use strict";
/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Streaming card controller for the Lark/Feishu channel plugin.
 *
 * Manages the full lifecycle of a streaming CardKit card:
 * idle → creating → streaming → completed / aborted / terminated.
 *
 * Delegates throttling to FlushController and message-unavailable
 * detection to UnavailableGuard.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.StreamingCardController = void 0;
exports.prepareTerminalCardContent = prepareTerminalCardContent;
exports.ensureStreamingCardForSession = ensureStreamingCardForSession;
exports.noteMessageToolSend = noteMessageToolSend;
exports.hasActiveStreamingCard = hasActiveStreamingCard;
exports.ANSWER_MOVED_NOTICE = void 0;
exports.EMPTY_REPLY_ERROR_TEXT = void 0;
const promises_1 = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const agent_runtime_1 = require("openclaw/plugin-sdk/agent-runtime");
const reply_runtime_1 = require("openclaw/plugin-sdk/reply-runtime");
const api_error_1 = require("../core/api-error.js");
const lark_logger_1 = require("../core/lark-logger.js");
const lark_client_1 = require("../core/lark-client.js");
const quota_1 = require("../core/quota.js");
const shutdown_hooks_1 = require("../core/shutdown-hooks.js");
const send_1 = require("../messaging/outbound/send.js");
const builder_1 = require("./builder.js");
const card_error_1 = require("./card-error.js");
const cardkit_1 = require("./cardkit.js");
const flush_controller_1 = require("./flush-controller.js");
const image_resolver_1 = require("./image-resolver.js");
const markdown_style_1 = require("./markdown-style.js");
const tool_use_display_1 = require("./tool-use-display.js");
const tool_use_trace_store_1 = require("./tool-use-trace-store.js");
const message_format_1 = require("../messaging/outbound/message-format.js");
const reply_dispatcher_types_1 = require("./reply-dispatcher-types.js");
const unavailable_guard_1 = require("./unavailable-guard.js");
const log = (0, lark_logger_1.larkLogger)('card/streaming');
/**
 * sessionKey -> the controller of the turn currently streaming a card there.
 * Lets a message-tool send wait until this turn's card is posted, so the
 * card does not land between the chunks of that send.
 */
const activeControllers = new Map();
/** True when a (non activity-only) streaming card turn is running in `sessionKey`. */
function hasActiveStreamingCard(sessionKey) {
    const controller = sessionKey ? activeControllers.get(sessionKey) : undefined;
    return Boolean(controller && !controller.activityOnly && !controller.isTerminalPhase);
}
/** Text left in the streaming card when its answer is moved below a message-tool send. */
exports.ANSWER_MOVED_NOTICE = '本轮回复已完成。';
/**
 * Shown when a turn finishes without any content. Core records the underlying
 * model error on the transcript but never forwards it to channels, so the card
 * names the likely causes and offers a retry instead of pretending success.
 */
exports.EMPTY_REPLY_ERROR_TEXT = '**Error**: 模型没有返回任何内容。通常是额度用尽、鉴权失效或被限流，点下面的「重试」再试一次。';
/**
 * Render the provider's own failure text when we could recover it.
 *
 * Core keeps `errorCode` / `errorType` / `errorMessage` on the transcript but
 * does not forward them to channels, so a failed turn reached the user as a
 * generic sentence. The message body usually already starts with the code.
 */
function formatModelErrorText(error) {
    const message = typeof error?.message === 'string' ? error.message.trim() : '';
    if (!message)
        return exports.EMPTY_REPLY_ERROR_TEXT;
    const tag = [error?.type, error?.code].filter((part) => part != null && String(part).trim()).join(' ');
    return tag ? `**Error**（${tag}）：${message}` : `**Error**：${message}`;
}
exports.formatModelErrorText = formatModelErrorText;
/**
 * Compose the text of a failed turn.
 *
 * Anything the model managed to say before dying is kept above the reason; when
 * the text already *is* the provider's message (core sometimes copies it in) it
 * is not repeated.
 */
function buildFailureText(error, existingText) {
    const reason = (0, exports.formatModelErrorText)(error);
    const text = typeof existingText === 'string' ? existingText.trim() : '';
    if (!text || text === exports.EMPTY_REPLY_FALLBACK_TEXT)
        return reason;
    if (error && typeof error.message === 'string' && text.includes(error.message.trim()))
        return text;
    return `${text}\n\n---\n${reason}`;
}
exports.buildFailureText = buildFailureText;
/**
 * Per-call request times, only when they can only mean one thing.
 *
 * A single mismatched pairing used to report a four-minute "delay" for a turn of
 * a few seconds, so a pairing is rejected unless every stamp is a real number,
 * advances call by call, and sits just before its own call's first token.
 */
function usageStarts(segments, usage) {
    const calls = (Array.isArray(usage) ? usage : [])
        .map((u, index) => ({ start: u?.start, index }))
        .filter((c) => typeof c.start === 'number' && Number.isFinite(c.start))
        .sort((a, b) => a.start - b.start);
    if (calls.length === 0)
        return undefined;
    // Pair by time, not by index: a call that emitted only tool arguments leaves
    // no segment, so the counts need not match. Each segment takes the latest
    // request that could have produced it.
    const paired = [];
    let j = -1;
    for (const segment of segments) {
        while (j + 1 < calls.length && calls[j + 1].start <= segment.first)
            j += 1;
        const call = j >= 0 ? calls[j] : undefined;
        // A request more than a quarter of an hour before its own answer is a
        // pairing error, not a slow model.
        if (!call || segment.first - call.start > 15 * 60_000)
            return undefined;
        paired.push(call);
    }
    return paired;
}

/**
 * Decide whether the turn that just ended actually failed.
 *
 * Only the *newest* assistant entry counts. A call that errored and was retried
 * successfully leaves an error earlier in the run, and looking at any error since
 * the turn started would flag a perfectly good answer as a failure. When the last
 * assistant entry carries an error, the turn ended in failure; when it is a normal
 * entry, the run recovered.
 *
 * @param messages assistant entries, newest first.
 */
function decideTurnFailure(messages, opts = {}) {
    const { turnStart = 0, now = Date.now(), maxAgeMs = 10 * 60_000 } = opts;
    const newest = (Array.isArray(messages) ? messages : []).find((entry) => entry && entry.role === 'assistant');
    if (!newest)
        return undefined;
    const at = typeof newest.timestamp === 'number' ? newest.timestamp : 0;
    if (at < turnStart || at < now - maxAgeMs)
        return undefined;
    if (newest.stopReason !== 'error' || !newest.errorMessage)
        return undefined;
    return { code: newest.errorCode, type: newest.errorType, message: String(newest.errorMessage) };
}
exports.decideTurnFailure = decideTurnFailure;
/**
 * Record that the message tool delivered into the chat of the turn running
 * in `sessionKey`. At turn end that controller posts its answer as a new
 * card at the bottom, after the sent messages. Never throws.
 */
function noteMessageToolSend(sessionKey, result) {
    try {
        const controller = sessionKey ? activeControllers.get(sessionKey) : undefined;
        if (!controller || controller.activityOnly || controller.isTerminalPhase)
            return;
        const details = result?.details ?? parseToolResultText(result);
        if (!details || details.ok !== true || !details.messageId)
            return;
        // Only sends into this turn's own chat push the card upward.
        if (details.chatId && details.chatId !== controller.deps.chatId)
            return;
        controller.messageToolSentInChat = true;
    }
    catch (err) {
        log.debug('noteMessageToolSend failed', { error: String(err) });
    }
}
function parseToolResultText(result) {
    const text = result?.content?.find?.((c) => c?.type === 'text')?.text;
    if (typeof text !== 'string')
        return undefined;
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
/** Upper bound for waiting on card creation before a message-tool send. */
const ENSURE_CARD_TIMEOUT_MS = 5_000;
/**
 * Make sure the streaming card of the turn running in `sessionKey` has been
 * posted before the caller sends its own messages. Resolves quietly when no
 * streaming card is active, when creation fails, or after
 * ENSURE_CARD_TIMEOUT_MS. Never throws (called from before_tool_call, which
 * blocks the tool on errors).
 */
async function ensureStreamingCardForSession(sessionKey) {
    try {
        const controller = sessionKey ? activeControllers.get(sessionKey) : undefined;
        if (!controller || controller.activityOnly || controller.isTerminalPhase || controller.cardMessageId)
            return;
        let timer;
        const timeout = new Promise((resolve) => {
            timer = setTimeout(resolve, ENSURE_CARD_TIMEOUT_MS);
        });
        try {
            await Promise.race([controller.ensureCardCreated().catch(() => undefined), timeout]);
        }
        finally {
            clearTimeout(timer);
        }
    }
    catch (err) {
        log.debug('ensureStreamingCardForSession failed', { error: String(err) });
    }
}
// ---------------------------------------------------------------------------
// StreamingCardController
// ---------------------------------------------------------------------------
class StreamingCardController {
    // ---- Explicit state machine ----
    phase = 'idle';
    // ---- Structured state ----
    cardKit = {
        cardKitCardId: null,
        originalCardKitCardId: null,
        cardKitSequence: 0,
        cardMessageId: null,
    };
    text = {
        accumulatedText: '',
        completedText: '',
        streamingPrefix: '',
        lastPartialText: '',
        lastFlushedText: '',
    };
    reasoning = {
        accumulatedReasoningText: '',
        reasoningStartTime: null,
        reasoningElapsedMs: 0,
        isReasoningPhase: false,
    };
    toolUse = {
        startedAt: null,
        elapsedMs: 0,
        isActive: false,
    };
    /** The message tool sent into this chat during the turn (see noteMessageToolSend). */
    messageToolSentInChat = false;
    // ---- Tool-use panel refresh ----
    toolUsePanel = {
        /** A step changed since the panel was last drawn. */
        dirty: false,
        lastUpdateTime: 0,
        timer: null,
        /** Set after Feishu rejects an element-level update; use full-card updates from then on. */
        elementUpdateUnsupported: false,
        unsubscribe: null,
    };
    // ---- Sub-controllers ----
    flush;
    guard;
    imageResolver;
    // ---- Lifecycle ----
    createEpoch = 0;
    _terminalReason = null;
    dispatchFullyComplete = false;
    cardCreationPromise = null;
    disposeShutdownHook = null;
    dispatchStartTime = Date.now();
    // ---- Stream timing (latency / throughput) ----
    // One "segment" is one model call, from its first response of any kind —
    // a thinking token, a tool call or answer text — to its last. A tool call or
    // a shrinking stream closes it, so a turn that loops through tools is
    // measured call by call instead of as one long blur.
    generation = {
        segments: [],
        current: null,
        /** When the next model call's request went out, as far as the channel can tell. */
        nextStart: null,
        boundary: true,
        /** The most recent sign of life from the run; the closest proxy for "request sent". */
        lastEventAt: null,
    };
    // ---- Injected dependencies ----
    deps;
    elapsed() {
        return Date.now() - this.dispatchStartTime;
    }
    /**
     * Record a sign of life from the model — a thinking token, a tool call or an
     * answer chunk — and open a segment if this is the call's first one.
     */
    noteStreamEvent(chars, now = Date.now()) {
        const gen = this.generation;
        const size = Number.isFinite(chars) ? Math.max(0, chars) : 0;
        if (!gen.current || gen.boundary) {
            // The request itself is invisible here. The first call starts with the
            // turn; later ones start once the run shows life again after the tool.
            const start = typeof gen.nextStart === 'number'
                ? gen.nextStart
                : (gen.lastEventAt ?? this.dispatchStartTime);
            gen.segments.push({ start, first: now, last: now, chunks: 1, chars: size });
            gen.current = gen.segments[gen.segments.length - 1];
            gen.boundary = false;
            gen.lastEventAt = now;
            return;
        }
        gen.current.last = now;
        gen.current.chunks += 1;
        // Partial text is cumulative, so the largest length is the call's output.
        gen.current.chars = Math.max(gen.current.chars ?? 0, size);
        gen.lastEventAt = now;
    }
    /** A tool call (or a new message) ends the current model call's text. */
    closeGenerationSegment() {
        this.generation.current = null;
        this.generation.boundary = true;
    }
    /**
     * Average wait for a model call's first response, and tokens per second over
     * the time that call spent producing them.
     *
     * A call's first response can be a thinking token, a tool call or answer
     * text, so latency ends there and never includes a tool's own run time.
     * Speed counts every token the call emitted, thinking included, over the
     * full window from first response to last.
     */
    computeGenerationStats(callUsage) {
        const segments = this.generation?.segments;
        if (!segments || segments.length === 0)
            return {};
        // When the transcript gives each call's request time, use it: the channel
        // cannot see the request go out, and its own anchor drags queueing and
        // context assembly into what is supposed to be a model measurement.
        const anchored = usageStarts(segments, callUsage);
        // A call's output cannot end after the next request went out: the tail a
        // card finish adds would otherwise inflate the window and understate speed.
        if (anchored) {
            segments.forEach((s, i) => {
                const bound = anchored[i + 1]?.start;
                if (typeof bound === 'number' && bound > s.first && bound < s.last)
                    s.last = bound;
            });
        }
        // Without a trustworthy request stamp the channel's own anchor can include
        // queueing or a tool run, so a minute is already generous; with one, a few
        // minutes of thinking is plausible but a mispairing is not.
        const maxWait = anchored ? 5 * 60_000 : 60_000;
        const latencies = segments
            .map((s, i) => s.first - (anchored?.[i]?.start ?? s.start))
            .filter((ms) => Number.isFinite(ms) && ms >= 0 && ms <= maxWait);
        const latencyMs = latencies.length > 0 ? latencies.reduce((a, b) => a + b, 0) / latencies.length : undefined;
        const usage = Array.isArray(callUsage) ? callUsage : [];
        // Every token the call emitted, thinking included: it is generation work.
        let callTokens;
        if (anchored && anchored.length === segments.length) {
            // Same pairing as the timings, so a segment is not charged another
            // call's tokens.
            callTokens = anchored.map((call) => Math.max(0, usage[call.index]?.output ?? 0));
        }
        else if (usage.length === segments.length) {
            callTokens = usage.map((u) => Math.max(0, u?.output ?? 0));
        }
        else if (usage.length > 0 && segments.length > 0) {
            // The call/segment counts disagree (a call that only emitted tool
            // arguments produces no text), so share the turn's output by the
            // characters each segment actually streamed.
            const totalAnswer = usage.reduce((sum, u) => sum + Math.max(0, u?.output ?? 0), 0);
            const chars = segments.map((s) => (typeof s.chars === 'number' ? s.chars : 0));
            const totalChars = chars.reduce((a, b) => a + b, 0);
            callTokens = totalChars > 0
                ? chars.map((c) => (totalAnswer * c) / totalChars)
                : undefined;
        }
        let tokensPerSec;
        if (callTokens) {
            let ms = 0;
            let tokens = 0;
            segments.forEach((s, i) => {
                const window = s.last - s.first;
                // A single chunk tells us nothing about streaming speed.
                if (s.chunks < 2 || window < 50)
                    return;
                ms += window;
                tokens += callTokens[i] ?? 0;
            });
            if (ms >= 500 && tokens > 0)
                tokensPerSec = tokens / (ms / 1000);
        }
        const stats = {};
        if (latencyMs != null)
            stats.latencyMs = latencyMs;
        if (tokensPerSec != null)
            stats.tokensPerSec = tokensPerSec;
        // One line per turn: how the stream actually arrived. Without it a
        // missing speed or a surprising wait cannot be diagnosed after the fact.
        this.recordGenerationDiagnostics({
            latencyMs: latencyMs != null ? Math.round(latencyMs) : undefined,
            tokensPerSec: tokensPerSec != null ? Math.round(tokensPerSec) : undefined,
            segments: segments.map((s) => ({
                waitMs: Math.round(s.first - s.start),
                windowMs: Math.round(s.last - s.first),
                chunks: s.chunks,
                chars: s.chars,
            })),
            calls: usage.length,
        });
        return stats;
    }
    /** Append the turn's stream shape to a small file for later diagnosis. */
    recordGenerationDiagnostics(payload) {
        try {
            require('node:fs').appendFileSync('/tmp/openclaw-generation.log', `${new Date().toISOString()} ${JSON.stringify(payload)}\n`);
        }
        catch {
            // diagnostics are best-effort
        }
    }
    needsFooterMetrics() {
        const footer = this.deps.resolvedFooter;
        // Every field below is read from the fetched metrics, so any one of them
        // being on means the lookup has to run. Cost and thinking do not depend on
        // tokens/cache, and gating on those alone hid the whole footer line when
        // a user switched the token fields off.
        return footer.tokens || footer.cache || footer.context || footer.model || footer.cost || footer.thinking || footer.quota;
    }
    async getFooterSessionMetrics() {
        try {
            const runtime = lark_client_1.LarkClient.runtime;
            if (!runtime)
                return undefined;
            // OpenClaw 2.0: per-session usage metrics live in the agent
            // transcript SQLite (transcript_events.message.usage), not the
            // legacy sessions.json file that 2.0 migrated away.
            const agentId = this.deps.agentId;
            const sessionKey = this.deps.sessionKey.trim().toLowerCase();
            const dbPath = path.join(os.homedir(), '.openclaw', 'agents', agentId, 'agent', 'openclaw-agent.sqlite');
            const { DatabaseSync } = require('node:sqlite');
            const db = new DatabaseSync(dbPath, { readOnly: true });
            try {
                const window = db.prepare('SELECT session_id FROM session_windows WHERE lower(session_key) = ? ORDER BY updated_at DESC LIMIT 1').get(sessionKey);
                if (!window)
                    return undefined;
                // One assistant turn is many model calls (tool loops). Group the
                // recent usage rows by run and take the run with the most calls:
                // the newest single row can belong to a side run (a title or
                // summary request), and that made the footer report one call and
                // a nonsense latency for a turn of six.
                const recent = db.prepare("SELECT event_json FROM transcript_events WHERE session_id = ? AND event_json LIKE '%usage%' ORDER BY rowid DESC LIMIT 300").all(window.session_id);
                const byRun = new Map();
                for (const row of recent) {
                    let ev;
                    try {
                        ev = JSON.parse(row.event_json);
                    }
                    catch {
                        continue;
                    }
                    const rid = ev?.message?.__openclaw?.runId;
                    if (typeof rid !== 'string' || !rid || !ev?.message?.usage)
                        continue;
                    const bucket = byRun.get(rid);
                    if (bucket)
                        bucket.push(ev);
                    else
                        byRun.set(rid, [ev]);
                }
                // Prefer a run that started with this turn: a long session keeps
                // its biggest run in the same table, and picking by size alone
                // reported an old turn's tokens as this one's.
                const startedAt = (bucket) => {
                    let first = Number.POSITIVE_INFINITY;
                    for (const ev of bucket) {
                        const ts = ev?.message?.timestamp;
                        if (typeof ts === 'number' && ts < first)
                            first = ts;
                    }
                    return first;
                };
                const thisTurn = this.dispatchStartTime - 5_000;
                let events;
                for (const bucket of byRun.values()) {
                    const first = startedAt(bucket);
                    if (first < thisTurn)
                        continue;
                    if (!events || bucket.length > events.length)
                        events = bucket;
                }
                if (!events) {
                    // No run began with this turn (a resumed or late turn): fall back
                    // to the newest run, which is the one that just wrote.
                    for (const bucket of byRun.values()) {
                        if (!events || startedAt(bucket) > startedAt(events))
                            events = bucket;
                    }
                }
                if (!events || events.length === 0)
                    return undefined;
                const runId = events[0]?.message?.__openclaw?.runId;
                let inputSum = 0;
                let outputSum = 0;
                let cacheReadSum = 0;
                let cacheWriteSum = 0;
                let costSum = 0;
                let calls = 0;
                let contextUsed;
                let msg;
                const callUsage = [];
                for (const ev of events) {
                    const m = ev?.message ?? {};
                    const u = m.usage;
                    if (!u)
                        continue;
                    calls += 1;
                    msg = m;
                    callUsage.push({
                        output: typeof u.output === 'number' ? u.output : undefined,
                        reasoning: typeof u.reasoningTokens === 'number' ? u.reasoningTokens : 0,
                        // The transcript stamps an assistant entry when the request
                        // goes out, which is exactly the anchor latency needs.
                        start: typeof m.timestamp === 'number' ? m.timestamp : undefined,
                    });
                    if (typeof u.input === 'number')
                        inputSum += u.input;
                    if (typeof u.output === 'number')
                        outputSum += u.output;
                    if (typeof u.cacheRead === 'number')
                        cacheReadSum += u.cacheRead;
                    if (typeof u.cacheWrite === 'number')
                        cacheWriteSum += u.cacheWrite;
                    const costTotal = u.cost?.total;
                    if (typeof costTotal === 'number')
                        costSum += costTotal;
                    // The prompt size of the newest call is the real context load.
                    if (typeof u.totalTokens === 'number')
                        contextUsed = u.totalTokens;
                }
                if (calls === 0 || !msg)
                    return undefined;
                const metrics = {
                    inputTokens: inputSum,
                    outputTokens: outputSum,
                    cacheRead: cacheReadSum,
                    cacheWrite: cacheWriteSum,
                    totalTokens: contextUsed ?? inputSum + cacheReadSum + cacheWriteSum + outputSum,
                    contextUsed,
                    calls,
                    costTotal: costSum > 0 ? costSum : undefined,
                    model: typeof msg.model === 'string' ? msg.model : undefined,
                    provider: typeof msg.provider === 'string' ? msg.provider : undefined,
                    agentId,
                };
                // Best-effort context window from the model catalog in cfg.
                const ctxWindow = this.resolveContextWindow(msg.provider, msg.model);
                if (ctxWindow != null)
                    metrics.contextTokens = ctxWindow;
                // Thinking capability comes from the model catalog, never from
                // the provider name; the level lives in the session entry.
                const modelCfg = this.resolveModelConfig(msg.provider, msg.model);
                metrics.thinkingSupported = modelCfg ? modelCfg.reasoning === true : undefined;
                metrics.thinkingLevel = this.readThinkingLevel(db, sessionKey);
                // Latency and throughput are an optional extra: they read the
                // stream and must never take the rest of the footer down with
                // them. A failure here omits two numbers, nothing else.
                try {
                    Object.assign(metrics, this.computeGenerationStats(callUsage));
                }
                catch (err) {
                    log.warn('generation stats unavailable, footer keeps the rest', { error: String(err) });
                }
                if (this.deps.resolvedFooter?.quota && (0, quota_1.isMinimaxProvider)(msg.provider)) {
                    try {
                        metrics.quota = await (0, quota_1.fetchMinimaxQuota)({
                            provider: msg.provider,
                            cfg: this.deps.cfg,
                            ttlMs: this.deps.resolvedFooter.quotaTtlMs,
                        });
                    }
                    catch (err) {
                        log.warn('plan quota lookup failed, footer keeps the rest', { error: String(err) });
                    }
                }
                log.debug('footer metrics lookup: aggregated run usage from transcript sqlite', {
                    sessionKey: this.deps.sessionKey,
                    agentId,
                    runId,
                    calls,
                });
                return metrics;
            }
            finally {
                db.close();
            }
        }
        catch (err) {
            log.warn('footer metrics lookup failed', { error: String(err), sessionKey: this.deps.sessionKey });
            return undefined;
        }
    }
    readThinkingLevel(db, sessionKey) {
        try {
            const row = db.prepare('SELECT entry_json FROM session_nodes WHERE lower(session_key) = ? LIMIT 1').get(sessionKey);
            if (!row?.entry_json)
                return undefined;
            const entry = JSON.parse(row.entry_json);
            return typeof entry?.thinkingLevel === 'string' ? entry.thinkingLevel : undefined;
        }
        catch {
            return undefined;
        }
    }
    /** Resolve a model's catalog entry (used for the reasoning capability). */
    resolveModelConfig(provider, model) {
        try {
            const providers = this.deps.cfg?.models?.providers ?? {};
            const pcfg = providers[provider];
            if (!pcfg || !Array.isArray(pcfg.models))
                return undefined;
            return pcfg.models.find((m) => m && m.id === model);
        }
        catch {
            return undefined;
        }
    }
    /** Resolve a model's context window from cfg.models.providers. */
    /**
     * Recover the failure that just ended this turn.
     *
     * Core records `stopReason: "error"` with the provider's message on the
     * transcript, but the channel never sees it — so read it back here. Only
     * recent entries count: an old error from yesterday must not be blamed for
     * today's empty reply.
     */
    async getLastModelError(opts = {}) {
        const { maxAgeMs = 10 * 60_000, minTimestamp = 0 } = opts;
        try {
            if (!lark_client_1.LarkClient.runtime)
                return undefined;
            const sessionKey = this.deps.sessionKey.trim().toLowerCase();
            const dbPath = path.join(os.homedir(), '.openclaw', 'agents', this.deps.agentId, 'agent', 'openclaw-agent.sqlite');
            const { DatabaseSync } = require('node:sqlite');
            const db = new DatabaseSync(dbPath, { readOnly: true });
            try {
                const window = db.prepare('SELECT session_id FROM session_windows WHERE lower(session_key) = ? ORDER BY updated_at DESC LIMIT 1').get(sessionKey);
                if (!window)
                    return undefined;
                // Recent assistant entries, newest first: the newest one decides.
                const rows = db.prepare("SELECT event_json FROM transcript_events WHERE session_id = ? ORDER BY rowid DESC LIMIT 40").all(window.session_id);
                const messages = [];
                for (const row of rows) {
                    try {
                        const message = JSON.parse(row.event_json)?.message ?? {};
                        if (message.role === 'assistant')
                            messages.push(message);
                    }
                    catch {
                        // skip an unparsable row
                    }
                }
                return (0, exports.decideTurnFailure)(messages, {
                    turnStart: Math.max(minTimestamp, 0),
                    now: Date.now(),
                    maxAgeMs,
                });
            }
            finally {
                db.close();
            }
        }
        catch {
            return undefined;
        }
    }
    resolveContextWindow(provider, model) {
        try {
            const providers = this.deps.cfg?.models?.providers ?? {};
            const pcfg = providers[provider];
            if (!pcfg || !Array.isArray(pcfg.models))
                return undefined;
            const found = pcfg.models.find((m) => m && m.id === model);
            return typeof found?.contextWindow === 'number' ? found.contextWindow : undefined;
        }
        catch {
            return undefined;
        }
    }
    constructor(deps) {
        this.deps = deps;
        this.guard = new unavailable_guard_1.UnavailableGuard({
            replyToMessageId: deps.replyToMessageId,
            getCardMessageId: () => this.cardKit.cardMessageId,
            onTerminate: () => {
                this.transition('terminated', 'UnavailableGuard', 'unavailable');
            },
        });
        this.flush = new flush_controller_1.FlushController(() => this.performFlush());
        if (deps.sessionKey && !deps.activityOnly) {
            activeControllers.set(deps.sessionKey, this);
        }
        if (deps.toolUseDisplay?.showToolUse) {
            // after_tool_call fires for every tool (core only reports starts),
            // so listen to the trace store to redraw the panel on completion too.
            this.toolUsePanel.unsubscribe = (0, tool_use_trace_store_1.subscribeToolUseTrace)(deps.sessionKey, () => this.requestToolUsePanelRefresh());
        }
        this.imageResolver = new image_resolver_1.ImageResolver({
            cfg: deps.cfg,
            accountId: deps.accountId,
            onImageResolved: () => {
                if (!this.isTerminalPhase && this.cardKit.cardMessageId) {
                    void this.throttledCardUpdate();
                }
            },
        });
    }
    // ------------------------------------------------------------------
    // Public accessors
    // ------------------------------------------------------------------
    get cardMessageId() {
        return this.cardKit.cardMessageId;
    }
    get isTerminalPhase() {
        return reply_dispatcher_types_1.TERMINAL_PHASES.has(this.phase);
    }
    /**
     * Whether the card has been explicitly aborted (via abortCard()).
     *
     * Distinct from isTerminalPhase — creation_failed is NOT an abort;
     * it should allow fallthrough to static delivery in the factory.
     */
    get isAborted() {
        return this.phase === 'aborted';
    }
    /** Whether the reply pipeline was terminated due to an unavailable message. */
    get isTerminated() {
        return this.guard.isTerminated;
    }
    /** Check if the pipeline should skip further operations for this source. */
    shouldSkipForUnavailable(source) {
        return this.guard.shouldSkip(source);
    }
    /** Attempt to terminate the pipeline due to an unavailable message error. */
    terminateIfUnavailable(source, err) {
        return this.guard.terminate(source, err);
    }
    /** Why the controller entered a terminal phase, or null if still active. */
    get terminalReason() {
        return this._terminalReason;
    }
    /** @internal — exposed for test assertions only. */
    get currentPhase() {
        return this.phase;
    }
    get shouldDisplayToolUse() {
        return this.deps.toolUseDisplay.showToolUse;
    }
    /**
     * Activity-only mode (static/group replies): the controller drives a
     * lightweight tool-activity card only — text/reasoning streaming is
     * handled by the static deliver() path, so those callbacks are no-ops
     * and the card is removed once the final reply is delivered.
     */
    get activityOnly() {
        return this.deps.activityOnly === true;
    }
    computeToolUseDisplay() {
        if (!this.shouldDisplayToolUse)
            return null;
        const traceSteps = (0, tool_use_trace_store_1.getToolUseTraceSteps)(this.deps.sessionKey);
        return (0, tool_use_display_1.normalizeToolUseDisplay)({
            traceSteps,
            showFullPaths: this.deps.toolUseDisplay.showFullPaths,
            showResultDetails: this.deps.toolUseDisplay.showToolResultDetails,
        });
    }
    get visibleToolUseElapsedMs() {
        if (!this.shouldDisplayToolUse || !this.toolUse.startedAt) {
            return undefined;
        }
        return this.toolUse.elapsedMs || Date.now() - this.toolUse.startedAt;
    }
    // ------------------------------------------------------------------
    // Unified callback guard
    // ------------------------------------------------------------------
    /**
     * Unified callback guard — returns true if the pipeline is active
     * and the callback should proceed.
     *
     * Combines three checks:
     * 1. guard.isTerminated — message recalled/deleted
     * 2. guard.shouldSkip(source) — eagerly detect unavailable messages
     * 3. isTerminalPhase — completed/aborted/terminated/creation_failed
     */
    shouldProceed(source) {
        if (this.guard.isTerminated || this.guard.shouldSkip(source))
            return false;
        return !this.isTerminalPhase;
    }
    // ------------------------------------------------------------------
    // State machine
    // ------------------------------------------------------------------
    isStaleCreate(epoch) {
        return epoch !== this.createEpoch;
    }
    transition(to, source, reason) {
        const from = this.phase;
        if (from === to)
            return false;
        if (!reply_dispatcher_types_1.PHASE_TRANSITIONS[from].has(to)) {
            log.warn('phase transition rejected', { from, to, source });
            return false;
        }
        this.phase = to;
        log.info('phase transition', { from, to, source, reason });
        if (reply_dispatcher_types_1.TERMINAL_PHASES.has(to)) {
            this._terminalReason = reason ?? null;
            this.onEnterTerminalPhase();
        }
        return true;
    }
    onEnterTerminalPhase() {
        this.createEpoch += 1;
        this.flush.cancelPendingFlush();
        this.flush.complete();
        this.releaseToolUsePanel();
        this.disposeShutdownHook?.();
        this.disposeShutdownHook = null;
        if (this.phase === 'terminated' || this.phase === 'creation_failed') {
            (0, tool_use_trace_store_1.clearToolUseTraceRun)(this.deps.sessionKey);
        }
    }
    markToolUseActivity() {
        if (!this.toolUse.startedAt) {
            this.toolUse.startedAt = Date.now();
        }
        this.toolUse.elapsedMs = Date.now() - this.toolUse.startedAt;
        this.toolUse.isActive = true;
    }
    captureToolUseElapsed() {
        if (!this.toolUse.startedAt)
            return;
        this.toolUse.elapsedMs = Date.now() - this.toolUse.startedAt;
        this.toolUse.isActive = false;
    }
    // ------------------------------------------------------------------
    // SDK callback bindings
    // ------------------------------------------------------------------
    /**
     * Handle a deliver() call in streaming card mode.
     *
     * Accumulates text from the SDK's deliver callbacks to build the
     * authoritative "completedText" for the final card.
     */
    async onDeliver(payload) {
        if (!this.shouldProceed('onDeliver'))
            return;
        if (this.activityOnly)
            return;
        const text = payload.text ?? '';
        if (!text.trim())
            return;
        await this.ensureCardCreated();
        if (!this.shouldProceed('onDeliver.postCreate'))
            return;
        if (!this.cardKit.cardMessageId)
            return;
        this.captureToolUseElapsed();
        const split = (0, builder_1.splitReasoningText)(text);
        if (split.reasoningText && !split.answerText) {
            // Pure reasoning payload
            this.reasoning.reasoningElapsedMs = this.reasoning.reasoningStartTime
                ? Date.now() - this.reasoning.reasoningStartTime
                : 0;
            this.reasoning.accumulatedReasoningText = split.reasoningText;
            this.reasoning.isReasoningPhase = true;
            await this.throttledCardUpdate();
            return;
        }
        // Answer payload (may also contain inline reasoning from tags)
        this.reasoning.isReasoningPhase = false;
        if (split.reasoningText) {
            this.reasoning.accumulatedReasoningText = split.reasoningText;
        }
        const answerText = split.answerText ?? text;
        // 累积 deliver 文本用于最终卡片
        this.text.completedText += (this.text.completedText ? '\n\n' : '') + answerText;
        // 没有流式数据时，用 deliver 文本显示在卡片上
        if (!this.text.lastPartialText && !this.text.streamingPrefix) {
            this.text.accumulatedText += (this.text.accumulatedText ? '\n\n' : '') + answerText;
            this.text.streamingPrefix = this.text.accumulatedText;
            await this.throttledCardUpdate();
        }
    }
    async onReasoningStream(payload) {
        if (!this.shouldProceed('onReasoningStream'))
            return;
        if (this.activityOnly)
            return;
        await this.ensureCardCreated();
        if (!this.shouldProceed('onReasoningStream.postCreate'))
            return;
        if (!this.cardKit.cardMessageId)
            return;
        const rawText = payload.text ?? '';
        if (!rawText)
            return;
        if (!this.reasoning.reasoningStartTime) {
            this.reasoning.reasoningStartTime = Date.now();
        }
        this.reasoning.isReasoningPhase = true;
        // A thinking token is the call's first response whenever it arrives first.
        this.noteStreamEvent();
        const split = (0, builder_1.splitReasoningText)(rawText);
        this.reasoning.accumulatedReasoningText = split.reasoningText ?? rawText;
        await this.throttledCardUpdate();
    }
    async onToolStart(payload) {
        if (!this.shouldProceed('onToolStart'))
            return;
        const phase = payload.phase ?? 'start';
        // Timing comes before the display gate: a hidden tool panel must not
        // stop the turn from being measured.
        if (phase === 'start') {
            // A tool call closes whatever this call streamed, but it does not open
            // a segment: doing so measured the wait until the tool *executed* —
            // model time plus core preparation — and averaged it in as a first
            // token, which is how a turn with 14 calls reported 21 segments.
            this.closeGenerationSegment();
            this.generation.lastEventAt = Date.now();
        }
        else if (phase === 'end' || phase === 'result' || phase === 'error') {
            // The next model call goes out now, as far as this side can tell.
            this.generation.lastEventAt = Date.now();
            this.generation.nextStart = Date.now();
            this.closeGenerationSegment();
        }
        if (!this.shouldDisplayToolUse)
            return;
        // 把工具生命周期写入 trace store，卡片才能渲染出"正在调用什么工具"的步骤。
        if (phase === 'start') {
            (0, tool_use_trace_store_1.recordToolUseStart)({
                sessionKey: this.deps.sessionKey,
                toolName: payload.name,
                toolParams: payload.args,
                toolCallId: payload.toolCallId,
            });
        }
        else if (phase === 'end' || phase === 'error' || phase === 'result') {
            (0, tool_use_trace_store_1.recordToolUseEnd)({
                sessionKey: this.deps.sessionKey,
                toolName: payload.name,
                toolParams: payload.args,
                toolCallId: payload.toolCallId,
                error: phase === 'error' ? 'tool failed' : undefined,
            });
        }
        else {
            return;
        }
        if (phase === 'start') {
            this.markToolUseActivity();
        }
        else {
            this.captureToolUseElapsed();
        }
        await this.ensureCardCreated();
        if (!this.shouldProceed('onToolStart.postCreate'))
            return;
        if (!this.cardKit.cardMessageId)
            return;
        this.requestToolUsePanelRefresh();
    }
    async onToolPayload(_payload) {
        if (!this.shouldProceed('onToolPayload'))
            return;
        if (!this.shouldDisplayToolUse)
            return;
        this.markToolUseActivity();
        await this.ensureCardCreated();
        if (!this.shouldProceed('onToolPayload.postCreate'))
            return;
        if (!this.cardKit.cardMessageId)
            return;
        this.requestToolUsePanelRefresh();
    }
    async onPartialReply(payload) {
        if (!this.shouldProceed('onPartialReply'))
            return;
        if (this.activityOnly)
            return;
        // Use splitReasoningText (consistent with onDeliver/onReasoningStream)
        // to extract <think> tag content before stripping it from the answer.
        // Previously only stripReasoningTags was called, silently discarding
        // any thinking content that the LLM wrapped in <think> tags.
        const rawText = payload.text ?? '';
        const split = (0, builder_1.splitReasoningText)(rawText);
        if (split.reasoningText) {
            if (!this.reasoning.reasoningStartTime) {
                this.reasoning.reasoningStartTime = Date.now();
            }
            this.reasoning.accumulatedReasoningText = split.reasoningText;
            this.reasoning.isReasoningPhase = true;
        }
        const text = split.answerText ?? (0, builder_1.stripReasoningTags)(rawText);
        log.debug('onPartialReply', { len: text.length });
        if (!text)
            return;
        this.captureToolUseElapsed();
        if (!this.reasoning.reasoningStartTime) {
            this.reasoning.reasoningStartTime = Date.now();
        }
        if (this.reasoning.isReasoningPhase) {
            this.reasoning.isReasoningPhase = false;
            this.reasoning.reasoningElapsedMs = this.reasoning.reasoningStartTime
                ? Date.now() - this.reasoning.reasoningStartTime
                : 0;
        }
        // 检测回复边界：文本长度缩短 → 新回复开始
        if (this.text.lastPartialText && text.length < this.text.lastPartialText.length) {
            this.text.streamingPrefix += (this.text.streamingPrefix ? '\n\n' : '') + this.text.lastPartialText;
            // Shrinking means a new message started: the previous call's text ended.
            this.closeGenerationSegment();
        }
        this.text.lastPartialText = text;
        this.text.accumulatedText = this.text.streamingPrefix ? this.text.streamingPrefix + '\n\n' + text : text;
        this.noteStreamEvent(text.length);
        // NO_REPLY 缓冲
        if (!this.text.streamingPrefix && reply_runtime_1.SILENT_REPLY_TOKEN.startsWith(this.text.accumulatedText.trim())) {
            log.debug('onPartialReply: buffering NO_REPLY prefix');
            return;
        }
        await this.ensureCardCreated();
        if (!this.shouldProceed('onPartialReply.postCreate'))
            return;
        if (!this.cardKit.cardMessageId)
            return;
        await this.throttledCardUpdate();
    }
    async onError(err, info) {
        if (this.guard.terminate('onError', err))
            return;
        log.error(`${info.kind} reply failed`, { error: String(err) });
        if (this.activityOnly) {
            await this.deleteActivityCard('onError');
            return;
        }
        this.captureToolUseElapsed();
        this.finalizeCard('onError', 'error');
        await this.flush.waitForFlush();
        if (this.cardCreationPromise)
            await this.cardCreationPromise;
        const errorEffectiveCardId = this.cardKit.cardKitCardId ?? this.cardKit.originalCardKitCardId;
        const footerMetrics = this.needsFooterMetrics() ? await this.getFooterSessionMetrics() : undefined;
        const toolUseDisplay = this.computeToolUseDisplay();
        // Prefer the provider's own words over the generic sentence: core keeps
        // them on the transcript and does not hand them to channels.
        const modelError = await this.getLastModelError();
        const errorLine = modelError
            ? (0, exports.formatModelErrorText)(modelError)
            : '**Error**: An error occurred while generating the response.';
        const rawErrorText = this.cardKit.cardMessageId && this.text.accumulatedText
            ? `${this.text.accumulatedText}\n\n---\n${errorLine}`
            : errorLine;
        try {
            if (this.cardKit.cardMessageId) {
                const terminalContent = prepareTerminalCardContent({
                    text: rawErrorText,
                    reasoningText: this.reasoning.accumulatedReasoningText || undefined,
                }, this.imageResolver);
                const { card: errorCard } = (0, builder_1.buildBoundedCompleteCard)({
                    text: terminalContent.text,
                    reasoningText: terminalContent.reasoningText,
                    reasoningElapsedMs: this.reasoning.reasoningElapsedMs || undefined,
                    toolUseSteps: toolUseDisplay?.steps,
                    toolUseElapsedMs: this.visibleToolUseElapsedMs,
                    showToolUse: this.deps.toolUseDisplay.showToolUse,
                    elapsedMs: this.elapsed(),
                    isError: true,
                    footer: this.deps.resolvedFooter,
                    footerMetrics,
                });
                if (errorEffectiveCardId) {
                    await this.closeStreamingAndUpdate(errorEffectiveCardId, errorCard, 'onError');
                }
                else {
                    await (0, send_1.updateCardFeishu)({
                        cfg: this.deps.cfg,
                        messageId: this.cardKit.cardMessageId,
                        card: errorCard,
                        accountId: this.deps.accountId,
                    });
                }
            }
        }
        catch (err) {
            // Ignore update failures during error handling, but never leave the
            // user without any signal that the run failed.
            log.warn('error card update failed', { error: String(err) });
            await this.deliverTerminalFallback(rawErrorText, 'error-card-failed');
        }
        finally {
            this.releaseToolUsePanel();
            (0, tool_use_trace_store_1.clearToolUseTraceRun)(this.deps.sessionKey);
        }
    }
    async onIdle() {
        if (this.guard.isTerminated || this.guard.shouldSkip('onIdle'))
            return;
        if (!this.dispatchFullyComplete)
            return;
        if (this.isTerminalPhase)
            return;
        this.captureToolUseElapsed();
        if (this.activityOnly) {
            // 静态模式：最终回复已通过 deliver() 单独发送，删除活动卡即可。
            await this.deleteActivityCard('onIdle');
            return;
        }
        this.finalizeCard('onIdle', 'normal');
        await this.flush.waitForFlush();
        if (this.cardCreationPromise) {
            await this.cardCreationPromise;
            await new Promise((resolve) => setTimeout(resolve, 0));
            await this.flush.waitForFlush();
        }
        const idleEffectiveCardId = this.cardKit.cardKitCardId ?? this.cardKit.originalCardKitCardId;
        // Resolve the terminal text up front so a failure anywhere below can
        // still fall back to a plain-text delivery instead of losing the reply.
        // Guard on a non-empty accumulated text: every string starts with the
        // empty string, so the bare prefix check classified a completely empty
        // reply as an intentional "NO_REPLY" silence.
        const isNoReplyLeak = !this.text.completedText
            && Boolean(this.text.accumulatedText.trim())
            && reply_runtime_1.SILENT_REPLY_TOKEN.startsWith(this.text.accumulatedText.trim());
        const displayText = this.text.completedText || (isNoReplyLeak ? '' : this.text.accumulatedText) || reply_dispatcher_types_1.EMPTY_REPLY_FALLBACK_TEXT;
        // Core records a failed model call on the transcript but does not pass it
        // to channels, so the turn can look like an ordinary completion — sometimes
        // with the provider's message copied into the text, sometimes with nothing
        // at all. An error dated inside this turn is the reliable signal; a reply
        // with no text at all is the fallback when nothing was recorded.
        const modelError = await this.getLastModelError({ minTimestamp: this.dispatchStartTime });
        const emptyReply = !isNoReplyLeak && !this.text.completedText.trim() && !this.text.accumulatedText.trim();
        const failedTurn = Boolean(modelError) || emptyReply;
        if (failedTurn) {
            log.warn('reply ended in failure, rendering an error card with retry', {
                hasError: Boolean(modelError),
                emptyReply,
                errorCode: modelError?.code,
            });
        }
        let fallbackText = displayText;
        try {
            if (this.cardKit.cardMessageId) {
                if (idleEffectiveCardId) {
                    const seqBeforeClose = this.cardKit.cardKitSequence;
                    this.cardKit.cardKitSequence += 1;
                    log.info('onIdle: closing streaming mode', {
                        seqBefore: seqBeforeClose,
                        seqAfter: this.cardKit.cardKitSequence,
                    });
                    await (0, cardkit_1.setCardStreamingMode)({
                        cfg: this.deps.cfg,
                        cardId: idleEffectiveCardId,
                        streamingMode: false,
                        sequence: this.cardKit.cardKitSequence,
                        accountId: this.deps.accountId,
                    });
                }
                // 等待图片异步解析（最多 15s），避免终态卡片留占位符
                const resolvedDisplayText = await this.imageResolver.resolveImagesAwait(displayText, 15_000);
                fallbackText = resolvedDisplayText;
                const idleToolUseDisplay = this.computeToolUseDisplay();
                const terminalContent = prepareTerminalCardContent({
                    text: resolvedDisplayText,
                    reasoningText: this.reasoning.accumulatedReasoningText || undefined,
                }, this.imageResolver);
                const footerMetrics = this.needsFooterMetrics() ? await this.getFooterSessionMetrics() : undefined;
                // The message tool posted into this chat after the card: move the
                // answer to new card(s) at the bottom and leave the panel and
                // footer here. Only when the answer card(s) were sent does this
                // card drop its answer, so a failure never loses the reply.
                const hasAnswer = !isNoReplyLeak && Boolean(this.text.completedText.trim() || this.text.accumulatedText.trim());
                const answerMoved = this.messageToolSentInChat && hasAnswer
                    ? await this.sendAnswerBelow(terminalContent.text)
                    : false;
                // Build within Feishu's hard limits (200 elements / 30KB) instead
                // of sending an oversized card that the API rejects outright.
                const { card: completeCard, truncatedText: cardTruncated } = (0, builder_1.buildBoundedCompleteCard)({
                    text: answerMoved
                        ? exports.ANSWER_MOVED_NOTICE
                        : failedTurn
                            ? buildFailureText(modelError, terminalContent.text)
                            : terminalContent.text,
                    reasoningText: terminalContent.reasoningText,
                    reasoningElapsedMs: this.reasoning.reasoningElapsedMs || undefined,
                    toolUseSteps: idleToolUseDisplay?.steps,
                    toolUseElapsedMs: this.visibleToolUseElapsedMs,
                    showToolUse: this.deps.toolUseDisplay.showToolUse,
                    elapsedMs: this.elapsed(),
                    isError: failedTurn,
                    footer: this.deps.resolvedFooter,
                    footerMetrics,
                });
                if (idleEffectiveCardId) {
                    const seqBeforeUpdate = this.cardKit.cardKitSequence;
                    this.cardKit.cardKitSequence += 1;
                    log.info('onIdle: updating final card', {
                        seqBefore: seqBeforeUpdate,
                        seqAfter: this.cardKit.cardKitSequence,
                    });
                    await (0, cardkit_1.updateCardKitCard)({
                        cfg: this.deps.cfg,
                        cardId: idleEffectiveCardId,
                        card: (0, builder_1.toCardKit2)(completeCard),
                        sequence: this.cardKit.cardKitSequence,
                        accountId: this.deps.accountId,
                    });
                }
                else {
                    await (0, send_1.updateCardFeishu)({
                        cfg: this.deps.cfg,
                        messageId: this.cardKit.cardMessageId,
                        card: completeCard,
                        accountId: this.deps.accountId,
                    });
                }
                const truncatedText = answerMoved ? false : cardTruncated;
                log.info('reply completed, card finalized', {
                    elapsedMs: this.elapsed(),
                    isCardKit: !!idleEffectiveCardId,
                    truncatedText,
                    answerMoved,
                });
                if (truncatedText) {
                    // The card had to shorten the visible answer — deliver the
                    // full text out of band so nothing is lost.
                    await this.deliverTerminalFallback(resolvedDisplayText, 'card-truncated');
                }
            }
        }
        catch (err) {
            log.warn('final card update failed', { error: String(err) });
            // Terminal card could not be updated: the streaming card is the only
            // delivery vehicle, so the reply would otherwise be lost silently.
            await this.deliverTerminalFallback(fallbackText, 'card-update-failed');
        }
        finally {
            this.releaseToolUsePanel();
            (0, tool_use_trace_store_1.clearToolUseTraceRun)(this.deps.sessionKey);
        }
    }
    /**
     * Post the answer as Markdown card(s) at the bottom of the chat (used when
     * the message tool sent messages below this streaming card). Splits like
     * other plugin-sent cards (28 KB / 3 tables); a chunk that cannot be a
     * card goes out as a post. Returns true when every chunk was sent;
     * false (nothing more is sent) when the first chunk fails, so the caller
     * keeps the answer in this card instead.
     */
    async sendAnswerBelow(text) {
        const body = (text ?? '').trim();
        if (!body || body === reply_runtime_1.SILENT_REPLY_TOKEN)
            return false;
        const chunks = (0, message_format_1.splitTextForCards)(body);
        let sentAny = false;
        for (const chunk of chunks) {
            try {
                if (chunk.fitsCard) {
                    await (0, send_1.sendCardFeishu)({
                        cfg: this.deps.cfg,
                        to: this.deps.chatId,
                        card: (0, message_format_1.buildTextCard)(chunk.text),
                        accountId: this.deps.accountId,
                        replyInThread: this.deps.replyInThread,
                        replyToMessageId: this.deps.replyInThread ? this.deps.replyToMessageId : undefined,
                    });
                }
                else {
                    await (0, send_1.sendMessageFeishu)({
                        cfg: this.deps.cfg,
                        to: this.deps.chatId,
                        text: chunk.text,
                        accountId: this.deps.accountId,
                        replyInThread: this.deps.replyInThread,
                        replyToMessageId: this.deps.replyInThread ? this.deps.replyToMessageId : undefined,
                    });
                }
                sentAny = true;
            }
            catch (err) {
                log.warn('sendAnswerBelow: chunk send failed', { error: String(err), sentAny });
                if (!sentAny)
                    return false;
                // Later chunk failed: resend the remainder as one post so the
                // answer stays complete below the sent messages.
                const rest = chunks.slice(chunks.indexOf(chunk)).map((c) => c.text).join('\n\n');
                try {
                    await this.deliverTerminalFallback(rest, 'answer-below-partial');
                }
                catch {
                    // deliverTerminalFallback logs its own failure
                }
                return true;
            }
        }
        log.info('answer moved below message-tool sends', { chunks: chunks.length });
        return true;
    }
    /**
     * Last-resort delivery of the reply as a plain-text message.
     *
     * Used when the terminal card cannot be updated (Feishu 300305/200860,
     * streaming-mode errors, …) or when the card had to truncate the answer.
     * Without this the user sees a frozen card and never receives the answer.
     * Returns true when the fallback was sent.
     */
    async deliverTerminalFallback(text, reason) {
        const deliver = this.deps.deliverFallbackText;
        const body = (text ?? '').trim();
        if (!deliver || !body) {
            log.warn('terminal fallback skipped (no text or no delivery hook)', { reason });
            return false;
        }
        if (body === reply_runtime_1.SILENT_REPLY_TOKEN) {
            return false;
        }
        try {
            await deliver(body);
            log.info('terminal reply delivered via plain-text fallback', { reason });
            return true;
        }
        catch (fallbackErr) {
            log.error('terminal fallback delivery failed', {
                reason,
                error: String(fallbackErr),
            });
            return false;
        }
    }
    // ------------------------------------------------------------------
    // External control
    // ------------------------------------------------------------------
    markFullyComplete() {
        log.debug('markFullyComplete', {
            completedTextLen: this.text.completedText.length,
            accumulatedTextLen: this.text.accumulatedText.length,
        });
        this.dispatchFullyComplete = true;
    }
    /**
     * Activity-only mode terminal: remove the tool-activity card.
     *
     * The final reply is delivered as a separate static message, so the
     * ephemeral activity card must be deleted rather than finalized into
     * the answer. Failure to delete (e.g. permission) is non-fatal.
     */
    async deleteActivityCard(source) {
        try {
            if (this.cardKit.cardMessageId) {
                await (0, send_1.deleteMessageFeishu)({
                    cfg: this.deps.cfg,
                    messageId: this.cardKit.cardMessageId,
                    accountId: this.deps.accountId,
                });
                log.info('activity card removed', { source, messageId: this.cardKit.cardMessageId });
            }
        }
        catch (err) {
            log.warn('activity card delete failed', { source, error: String(err) });
        }
        finally {
            this.transition('completed', 'deleteActivityCard', source);
            this.releaseToolUsePanel();
            (0, tool_use_trace_store_1.clearToolUseTraceRun)(this.deps.sessionKey);
        }
    }
    async abortCard() {
        try {
            if (this.activityOnly) {
                await this.deleteActivityCard('abortCard');
                return;
            }
            this.captureToolUseElapsed();
            if (!this.transition('aborted', 'abortCard', 'abort'))
                return;
            // transition() already executed onEnterTerminalPhase (cancel + complete + dispose hook)
            // Only need to wait for any in-flight flush to finish
            await this.flush.waitForFlush();
            if (this.cardCreationPromise)
                await this.cardCreationPromise;
            const effectiveCardId = this.cardKit.cardKitCardId ?? this.cardKit.originalCardKitCardId;
            const elapsedMs = Date.now() - this.dispatchStartTime;
            const abortToolUseDisplay = this.computeToolUseDisplay();
            const terminalContent = prepareTerminalCardContent({
                text: this.text.accumulatedText || 'Aborted.',
                reasoningText: this.reasoning.accumulatedReasoningText || undefined,
            }, this.imageResolver);
            const footerMetrics = this.needsFooterMetrics() ? await this.getFooterSessionMetrics() : undefined;
            // Bounded so an oversized abort card can't be rejected by Feishu.
            const { card: abortCardContent } = (0, builder_1.buildBoundedCompleteCard)({
                text: terminalContent.text,
                reasoningText: terminalContent.reasoningText,
                reasoningElapsedMs: this.reasoning.reasoningElapsedMs || undefined,
                toolUseSteps: abortToolUseDisplay?.steps,
                toolUseElapsedMs: this.visibleToolUseElapsedMs,
                showToolUse: this.deps.toolUseDisplay.showToolUse,
                elapsedMs,
                isAborted: true,
                footer: this.deps.resolvedFooter,
                footerMetrics,
            });
            if (effectiveCardId) {
                await this.closeStreamingAndUpdate(effectiveCardId, abortCardContent, 'abortCard');
                log.info('abortCard completed', { effectiveCardId });
            }
            else if (this.cardKit.cardMessageId) {
                // IM fallback: 卡片不是通过 CardKit 发的，用 im.message.patch 更新
                await (0, send_1.updateCardFeishu)({
                    cfg: this.deps.cfg,
                    messageId: this.cardKit.cardMessageId,
                    card: abortCardContent,
                    accountId: this.deps.accountId,
                });
                log.info('abortCard completed (IM fallback)', {
                    messageId: this.cardKit.cardMessageId,
                });
            }
        }
        catch (err) {
            log.warn('abortCard failed', { error: String(err) });
        }
        finally {
            this.releaseToolUsePanel();
            (0, tool_use_trace_store_1.clearToolUseTraceRun)(this.deps.sessionKey);
        }
    }
    // ------------------------------------------------------------------
    // Internal: card creation
    // ------------------------------------------------------------------
    async ensureCardCreated() {
        if (this.guard.shouldSkip('ensureCardCreated.precheck'))
            return;
        if (this.cardKit.cardMessageId || this.phase === 'creation_failed' || this.isTerminalPhase) {
            return;
        }
        if (this.cardCreationPromise) {
            await this.cardCreationPromise;
            return;
        }
        if (!this.transition('creating', 'ensureCardCreated'))
            return;
        this.createEpoch += 1;
        const epoch = this.createEpoch;
        this.cardCreationPromise = (async () => {
            try {
                try {
                    // Step 1: Create card entity
                    const cId = await (0, cardkit_1.createCardEntity)({
                        cfg: this.deps.cfg,
                        card: (0, builder_1.buildStreamingThinkingCard)(this.deps.toolUseDisplay.showToolUse),
                        accountId: this.deps.accountId,
                    });
                    if (this.isStaleCreate(epoch)) {
                        log.info('ensureCardCreated: stale epoch after createCardEntity, bailing out', {
                            epoch,
                            phase: this.phase,
                        });
                        return;
                    }
                    if (cId) {
                        this.cardKit.cardKitCardId = cId;
                        this.cardKit.originalCardKitCardId = cId;
                        this.cardKit.cardKitSequence = 1;
                        this.disposeShutdownHook = (0, shutdown_hooks_1.registerShutdownHook)(`streaming-card:${cId}`, () => this.abortCard());
                        log.info('created CardKit entity', {
                            cardId: cId,
                            initialSequence: this.cardKit.cardKitSequence,
                        });
                        // Step 2: Send IM message referencing card_id
                        const result = await (0, cardkit_1.sendCardByCardId)({
                            cfg: this.deps.cfg,
                            to: this.deps.chatId,
                            cardId: cId,
                            replyToMessageId: this.deps.replyToMessageId,
                            replyInThread: this.deps.replyInThread,
                            accountId: this.deps.accountId,
                        });
                        if (this.isStaleCreate(epoch)) {
                            log.info('ensureCardCreated: stale epoch after sendCardByCardId, bailing out', {
                                epoch,
                                phase: this.phase,
                            });
                            this.disposeShutdownHook?.();
                            this.disposeShutdownHook = null;
                            return;
                        }
                        this.cardKit.cardMessageId = result.messageId;
                        this.flush.setCardMessageReady(true);
                        if (!this.transition('streaming', 'ensureCardCreated.cardkit')) {
                            this.disposeShutdownHook?.();
                            this.disposeShutdownHook = null;
                            return;
                        }
                        log.info('sent CardKit card', { messageId: result.messageId });
                    }
                    else {
                        throw new Error('card.create returned empty card_id');
                    }
                }
                catch (cardKitErr) {
                    if (this.isStaleCreate(epoch))
                        return;
                    if (this.guard.terminate('ensureCardCreated.cardkitFlow', cardKitErr)) {
                        return;
                    }
                    // CardKit flow failed — fall back to regular IM card
                    const apiDetail = extractApiDetail(cardKitErr);
                    log.warn('CardKit flow failed, falling back to IM', { apiDetail });
                    this.cardKit.cardKitCardId = null;
                    this.cardKit.originalCardKitCardId = null;
                    const fallbackCard = (0, builder_1.buildCardContent)('streaming', {
                        showToolUse: this.deps.toolUseDisplay.showToolUse,
                    });
                    const result = await (0, send_1.sendCardFeishu)({
                        cfg: this.deps.cfg,
                        to: this.deps.chatId,
                        card: fallbackCard,
                        replyToMessageId: this.deps.replyToMessageId,
                        replyInThread: this.deps.replyInThread,
                        accountId: this.deps.accountId,
                    });
                    if (this.isStaleCreate(epoch)) {
                        log.info('ensureCardCreated: stale epoch after IM fallback send, bailing out', {
                            epoch,
                            phase: this.phase,
                        });
                        return;
                    }
                    this.cardKit.cardMessageId = result.messageId;
                    this.flush.setCardMessageReady(true);
                    if (!this.transition('streaming', 'ensureCardCreated.imFallback')) {
                        return;
                    }
                    log.info('sent fallback IM card', { messageId: result.messageId });
                }
            }
            catch (err) {
                if (this.isStaleCreate(epoch))
                    return;
                if (this.guard.terminate('ensureCardCreated.outer', err)) {
                    return;
                }
                log.warn('thinking card failed, falling back to static', {
                    error: String(err),
                });
                this.transition('creation_failed', 'ensureCardCreated.outer', 'creation_failed');
            }
        })();
        await this.cardCreationPromise;
    }
    // ------------------------------------------------------------------
    // Internal: flush
    // ------------------------------------------------------------------
    async performFlush() {
        if (!this.cardKit.cardMessageId || this.isTerminalPhase)
            return;
        // v2 CardKit 卡片不能走 IM patch，如果流式 CardKit 已禁用但 originalCardKitCardId
        // 仍在，说明卡片是通过 CardKit 发的——跳过中间态更新，等终态用 originalCardKitCardId 收尾
        if (!this.cardKit.cardKitCardId && this.cardKit.originalCardKitCardId) {
            log.debug('performFlush: skipping (CardKit streaming disabled, awaiting final update)');
            return;
        }
        // Panel updates run inside the flush mutex so they never race the
        // answer stream for CardKit sequence numbers.
        if (this.cardKit.cardKitCardId) {
            await this.flushToolUsePanel();
        }
        else {
            // IM patch path redraws the whole card (panel included) below.
            this.toolUsePanel.dirty = false;
            this.toolUsePanel.lastUpdateTime = Date.now();
        }
        log.debug('flushCardUpdate: enter', {
            seq: this.cardKit.cardKitSequence,
            isCardKit: !!this.cardKit.cardKitCardId,
        });
        try {
            const displayText = this.buildDisplayText();
            // 流式中间帧使用同步 resolveImages（不等待异步上传）
            const resolvedText = this.imageResolver.resolveImages(displayText);
            if (this.cardKit.cardKitCardId) {
                if (resolvedText !== this.text.lastFlushedText) {
                    const prevSeq = this.cardKit.cardKitSequence;
                    this.cardKit.cardKitSequence += 1;
                    log.debug('flushCardUpdate: answer seq bump', {
                        seqBefore: prevSeq,
                        seqAfter: this.cardKit.cardKitSequence,
                    });
                    await (0, cardkit_1.streamCardContent)({
                        cfg: this.deps.cfg,
                        cardId: this.cardKit.cardKitCardId,
                        elementId: builder_1.STREAMING_ELEMENT_ID,
                        content: (0, markdown_style_1.optimizeMarkdownStyle)(resolvedText),
                        sequence: this.cardKit.cardKitSequence,
                        accountId: this.deps.accountId,
                    });
                    this.text.lastFlushedText = resolvedText;
                }
            }
            else {
                log.debug('flushCardUpdate: IM patch fallback');
                const flushDisplay = this.computeToolUseDisplay();
                const card = (0, builder_1.buildCardContent)('streaming', {
                    text: this.reasoning.isReasoningPhase ? '' : resolvedText,
                    reasoningText: this.reasoning.isReasoningPhase ? this.reasoning.accumulatedReasoningText : undefined,
                    toolUseSteps: flushDisplay?.steps,
                    showToolUse: this.deps.toolUseDisplay.showToolUse,
                });
                await (0, send_1.updateCardFeishu)({
                    cfg: this.deps.cfg,
                    messageId: this.cardKit.cardMessageId,
                    card: card,
                    accountId: this.deps.accountId,
                });
            }
        }
        catch (err) {
            if (this.guard.terminate('flushCardUpdate', err))
                return;
            const apiCode = (0, api_error_1.extractLarkApiCode)(err);
            // 速率限制（230020）— 跳过此帧，不降级
            if ((0, card_error_1.isCardRateLimitError)(err)) {
                log.info('flushCardUpdate: rate limited (230020), skipping', {
                    seq: this.cardKit.cardKitSequence,
                });
                return;
            }
            // 卡片表格数超出飞书限制（230099/11310）— 禁用 CardKit 流式，
            // 保留 originalCardKitCardId 供 onIdle 做最终 CardKit 更新
            if ((0, card_error_1.isCardTableLimitError)(err)) {
                log.warn('flushCardUpdate: card table limit exceeded (230099/11310), disabling CardKit streaming', {
                    seq: this.cardKit.cardKitSequence,
                });
                this.cardKit.cardKitCardId = null;
                return;
            }
            const apiDetail = extractApiDetail(err);
            log.error('card stream update failed', {
                apiCode,
                seq: this.cardKit.cardKitSequence,
                apiDetail,
            });
            if (this.cardKit.cardKitCardId) {
                log.warn('disabling CardKit streaming, falling back to im.message.patch');
                this.cardKit.cardKitCardId = null;
            }
        }
    }
    buildDisplayText() {
        if (this.reasoning.isReasoningPhase && this.reasoning.accumulatedReasoningText) {
            const reasoningDisplay = `💭 **Thinking...**\n\n${this.reasoning.accumulatedReasoningText}`;
            return this.text.accumulatedText ? this.text.accumulatedText + '\n\n' + reasoningDisplay : reasoningDisplay;
        }
        return this.text.accumulatedText;
    }
    async throttledCardUpdate() {
        if (this.guard.shouldSkip('throttledCardUpdate'))
            return;
        const throttleMs = this.cardKit.cardKitCardId ? reply_dispatcher_types_1.THROTTLE_CONSTANTS.CARDKIT_MS : reply_dispatcher_types_1.THROTTLE_CONSTANTS.PATCH_MS;
        await this.flush.throttledUpdate(throttleMs);
    }
    // ---- Tool-use panel refresh ----
    /** Stop listening for step changes and drop any pending redraw. */
    releaseToolUsePanel() {
        if (this.deps.sessionKey && activeControllers.get(this.deps.sessionKey) === this) {
            activeControllers.delete(this.deps.sessionKey);
        }
        if (this.toolUsePanel.timer) {
            clearTimeout(this.toolUsePanel.timer);
            this.toolUsePanel.timer = null;
        }
        this.toolUsePanel.unsubscribe?.();
        this.toolUsePanel.unsubscribe = null;
    }
    /**
     * Ask for a panel redraw. Synchronous and never throws: it is called
     * from tool hooks (before_tool_call is fail-closed in OpenClaw).
     * Redraws are limited to one per REASONING_STATUS_MS; a request inside
     * that window schedules one trailing redraw instead of being dropped.
     */
    requestToolUsePanelRefresh() {
        try {
            if (this.isTerminalPhase) {
                this.releaseToolUsePanel();
                return;
            }
            if (!this.shouldDisplayToolUse)
                return;
            this.toolUsePanel.dirty = true;
            if (!this.cardKit.cardMessageId || this.toolUsePanel.timer)
                return;
            const wait = this.toolUsePanel.lastUpdateTime + reply_dispatcher_types_1.THROTTLE_CONSTANTS.REASONING_STATUS_MS - Date.now();
            if (wait <= 0) {
                this.flush.flush().catch((err) => log.debug('tool-use panel flush failed', { error: String(err) }));
                return;
            }
            this.toolUsePanel.timer = setTimeout(() => {
                this.toolUsePanel.timer = null;
                if (this.isTerminalPhase)
                    return;
                this.flush.flush().catch((err) => log.debug('tool-use panel flush failed', { error: String(err) }));
            }, wait);
        }
        catch (err) {
            log.debug('requestToolUsePanelRefresh failed', { error: String(err) });
        }
    }
    /**
     * Redraw the tool-use panel of a CardKit card. Called from performFlush
     * (inside the flush mutex).
     *
     * - Before any answer text is on the card: full-card update (panel collapsed),
     *   same as before.
     * - After answer text is visible: update only the panel element (collapsed),
     *   leaving the streamed answer untouched. If Feishu rejects the element
     *   update, fall back to a full-card update that carries the visible text.
     */
    async flushToolUsePanel() {
        if (!this.toolUsePanel.dirty || !this.cardKit.cardKitCardId || this.isTerminalPhase)
            return;
        if (!this.shouldDisplayToolUse) {
            this.toolUsePanel.dirty = false;
            return;
        }
        const wait = this.toolUsePanel.lastUpdateTime + reply_dispatcher_types_1.THROTTLE_CONSTANTS.REASONING_STATUS_MS - Date.now();
        if (wait > 0) {
            // Too soon (e.g. a text flush ran first); make sure a trailing redraw exists.
            if (!this.toolUsePanel.timer)
                this.requestToolUsePanelRefresh();
            return;
        }
        this.toolUsePanel.dirty = false;
        this.toolUsePanel.lastUpdateTime = Date.now();
        const cardId = this.cardKit.cardKitCardId;
        const display = this.computeToolUseDisplay();
        const elapsedMs = this.visibleToolUseElapsedMs;
        const visibleText = this.text.lastFlushedText
            ? (0, markdown_style_1.optimizeMarkdownStyle)(this.text.lastFlushedText)
            : '';
        if (visibleText && !this.toolUsePanel.elementUpdateUnsupported) {
            try {
                this.cardKit.cardKitSequence += 1;
                await (0, cardkit_1.updateCardKitElement)({
                    cfg: this.deps.cfg,
                    cardId,
                    elementId: builder_1.TOOL_USE_PANEL_ELEMENT_ID,
                    element: (0, builder_1.buildStreamingToolUsePanelElement)({
                        steps: display?.steps,
                        elapsedMs,
                        expanded: false,
                    }),
                    sequence: this.cardKit.cardKitSequence,
                    accountId: this.deps.accountId,
                });
                return;
            }
            catch (err) {
                if ((0, card_error_1.isCardRateLimitError)(err)) {
                    log.info('tool-use panel update rate limited (230020), retrying later');
                    this.requestToolUsePanelRefresh();
                    return;
                }
                log.warn('tool-use panel element update rejected, switching to full-card updates', {
                    error: String(err),
                });
                this.toolUsePanel.elementUpdateUnsupported = true;
            }
        }
        try {
            this.cardKit.cardKitSequence += 1;
            await (0, cardkit_1.updateCardKitCard)({
                cfg: this.deps.cfg,
                cardId,
                card: (0, builder_1.buildStreamingPreAnswerCard)({
                    steps: display?.steps,
                    elapsedMs,
                    showToolUse: true,
                    text: visibleText,
                    expanded: visibleText ? false : undefined,
                }),
                sequence: this.cardKit.cardKitSequence,
                accountId: this.deps.accountId,
            });
        }
        catch (err) {
            if ((0, card_error_1.isCardRateLimitError)(err)) {
                this.requestToolUsePanelRefresh();
                return;
            }
            log.debug('tool-use panel card update failed', { error: String(err) });
        }
    }
    // ------------------------------------------------------------------
    // Internal: lifecycle helpers
    // ------------------------------------------------------------------
    finalizeCard(source, reason) {
        this.transition('completed', source, reason);
    }
    /**
     * Close streaming mode then update card content (shared by onError and abortCard).
     */
    async closeStreamingAndUpdate(cardId, card, label) {
        const seqBeforeClose = this.cardKit.cardKitSequence;
        this.cardKit.cardKitSequence += 1;
        log.info(`${label}: closing streaming mode`, {
            seqBefore: seqBeforeClose,
            seqAfter: this.cardKit.cardKitSequence,
        });
        await (0, cardkit_1.setCardStreamingMode)({
            cfg: this.deps.cfg,
            cardId,
            streamingMode: false,
            sequence: this.cardKit.cardKitSequence,
            accountId: this.deps.accountId,
        });
        const seqBeforeUpdate = this.cardKit.cardKitSequence;
        this.cardKit.cardKitSequence += 1;
        log.info(`${label}: updating card`, {
            seqBefore: seqBeforeUpdate,
            seqAfter: this.cardKit.cardKitSequence,
        });
        await (0, cardkit_1.updateCardKitCard)({
            cfg: this.deps.cfg,
            cardId,
            card: (0, builder_1.toCardKit2)(card),
            sequence: this.cardKit.cardKitSequence,
            accountId: this.deps.accountId,
        });
    }
}
exports.StreamingCardController = StreamingCardController;
// ---------------------------------------------------------------------------
// Error detail extraction helpers (replacing `any` casts)
// ---------------------------------------------------------------------------
/**
 * 终态卡片的正文和 reasoning 都会被飞书按 markdown 渲染，
 * 因此两者都要先做图片替换与表格降级，避免再次撞到 230099/11310。
 */
function prepareTerminalCardContent(content, imageResolver, tableLimit = card_error_1.FEISHU_CARD_TABLE_LIMIT) {
    const resolvedReasoningText = content.reasoningText ? imageResolver.resolveImages(content.reasoningText) : undefined;
    const resolvedText = imageResolver.resolveImages(content.text);
    const sanitizedSegments = (0, card_error_1.sanitizeTextSegmentsForCard)(resolvedReasoningText ? [resolvedReasoningText, resolvedText] : [resolvedText], tableLimit);
    if (resolvedReasoningText) {
        return {
            reasoningText: sanitizedSegments[0],
            text: sanitizedSegments[1],
        };
    }
    return { text: sanitizedSegments[0] };
}
function extractApiDetail(err) {
    if (!err || typeof err !== 'object')
        return String(err);
    const e = err;
    return e.response?.data ? JSON.stringify(e.response.data) : String(err);
}
