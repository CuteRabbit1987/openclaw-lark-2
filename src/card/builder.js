"use strict";
/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Interactive card building for Lark/Feishu.
 *
 * Provides utilities to construct Feishu Interactive Message Cards for
 * different agent response states (thinking, streaming, complete, confirm).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOOL_USE_PANEL_ELEMENT_ID = exports.STREAMING_ELEMENT_ID = void 0;
exports.ABORT_SESSION_ACTION = void 0;
exports.RETRY_TURN_ACTION = exports.CONTINUE_TURN_ACTION = exports.DISCARD_TURN_ACTION = void 0;
exports.CARD_SIZE_LIMIT_BYTES = exports.CARD_ELEMENT_LIMIT = void 0;
exports.splitReasoningText = splitReasoningText;
exports.stripReasoningTags = stripReasoningTags;
exports.formatReasoningDuration = formatReasoningDuration;
exports.formatToolUseDuration = formatToolUseDuration;
exports.formatElapsed = formatElapsed;
exports.compactNumber = compactNumber;
exports.formatFooterRuntimeSegments = formatFooterRuntimeSegments;
exports.buildCardContent = buildCardContent;
exports.buildStreamingThinkingCard = buildStreamingThinkingCard;
exports.buildStreamingPreAnswerCard = buildStreamingPreAnswerCard;
exports.buildStreamingToolUsePanelElement = buildStreamingToolUsePanelElement;
exports.buildBoundedCompleteCard = buildBoundedCompleteCard;
exports.countCardElements = countCardElements;
exports.estimateCardBytes = estimateCardBytes;
exports.toCardKit2 = toCardKit2;
const markdown_style_1 = require("./markdown-style.js");
const peak_pricing_1 = require("../core/peak-pricing.js");
const tool_use_display_1 = require("./tool-use-display.js");
// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
/**
 * Element ID used for the streaming text area in cards. The CardKit
 * `cardElement.content()` API targets this element for typewriter-effect
 * streaming updates.
 */
exports.STREAMING_ELEMENT_ID = 'streaming_content';
/**
 * Callback action carried by the streaming card's stop button. The card action
 * handler looks for it and aborts the reply that is producing the card.
 */
exports.ABORT_SESSION_ACTION = 'abort_session';
/** Retry the turn that failed — the error card's button. */
exports.RETRY_TURN_ACTION = 'retry_turn';
/** Resume an interrupted turn from where it stopped. */
exports.CONTINUE_TURN_ACTION = 'continue_turn';
/** Throw away whatever an interrupted turn managed to produce. */
exports.DISCARD_TURN_ACTION = 'discard_turn';
/**
 * Element ID of the tool-use panel in streaming cards. The controller
 * updates this element alone (CardKit `cardElement.update`) so the panel
 * keeps refreshing after answer text has started streaming, without
 * resending the answer.
 */
exports.TOOL_USE_PANEL_ELEMENT_ID = 'tool_use_panel';
const TOOL_USE_STEP_CONTENT_INDENT = '0px 0px 0px 22px';
/**
 * Feishu card JSON 2.0 hard limit: a card may contain at most 200
 * elements/components. Exceeding it makes `card.update` fail with
 * code 300305 ("The number of card components exceeds 200"), which
 * silently drops the whole reply — see streaming-card-controller onIdle.
 */
const CARD_ELEMENT_LIMIT = 200;
exports.CARD_ELEMENT_LIMIT = CARD_ELEMENT_LIMIT;
/** Feishu `card.update` rejects cards whose JSON exceeds 30KB (code 200860). */
const CARD_SIZE_LIMIT_BYTES = 30 * 1024;
exports.CARD_SIZE_LIMIT_BYTES = CARD_SIZE_LIMIT_BYTES;
/**
 * Element budget handed to the tool-use panel, counted the way Feishu
 * counts (a `div` plus its nested `plain_text`/`lark_md` text node are two
 * elements). Kept well below CARD_ELEMENT_LIMIT so the panel header,
 * reasoning panel, answer text, footer and truncation notice still fit.
 */
const TOOL_USE_STEP_ELEMENT_BUDGET = 150;
/**
 * Byte budget used when building the terminal card. Kept below
 * CARD_SIZE_LIMIT_BYTES to leave headroom for JSON escaping overhead.
 */
const CARD_SIZE_BUDGET_BYTES = 28 * 1024;
/**
 * Tool result/error code blocks are clipped to keep the card under 30KB.
 * The full output stays available in the agent transcript.
 */
const TOOL_USE_OUTPUT_MAX_CHARS = 400;
/** Cost (counted elements) of the truncation notice: div + plain_text. */
const TOOL_USE_NOTICE_ELEMENT_COST = 2;
/**
 * Reasoning is shown in a collapsed panel; a long agentic run can
 * accumulate tens of thousands of chars of thinking, which alone blows
 * the 30KB card budget. Clip it (and drop it entirely if still too big).
 */
const REASONING_MAX_CHARS = 6000;
/** Last-resort clip for the visible answer when even a slim card is too big. */
const ANSWER_MAX_CHARS_BUDGET = 12000;
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
// ---- Reasoning text utilities ----
// Mirrors the logic in the framework's `splitTelegramReasoningText` and
// related helpers from `plugin-sdk/telegram/reasoning-lane-coordinator`.
// Those are not exported from the public plugin-sdk entry, so we replicate
// the same detection/splitting logic here.
const REASONING_PREFIX = 'Reasoning:\n';
/**
 * Split a payload text into optional `reasoningText` and `answerText`.
 *
 * Handles two formats produced by the framework:
 * 1. "Reasoning:\n_italic line_\n…" prefix (from `formatReasoningMessage`)
 * 2. `<think>…</think>` / `<thinking>…</thinking>` XML tags
 *
 * Equivalent to the framework's `splitTelegramReasoningText()`.
 */
function splitReasoningText(text) {
    if (typeof text !== 'string' || !text.trim())
        return {};
    const trimmed = text.trim();
    // Case 1: "Reasoning:\n..." prefix — the entire payload is reasoning
    if (trimmed.startsWith(REASONING_PREFIX) && trimmed.length > REASONING_PREFIX.length) {
        return { reasoningText: cleanReasoningPrefix(trimmed) };
    }
    // Case 2: XML thinking tags — extract content and strip from answer
    const taggedReasoning = extractThinkingContent(text);
    const strippedAnswer = stripReasoningTags(text);
    if (!taggedReasoning && strippedAnswer === text) {
        return { answerText: text };
    }
    return {
        reasoningText: taggedReasoning || undefined,
        answerText: strippedAnswer || undefined,
    };
}
/**
 * Extract content from `<think>`, `<thinking>`, `<thought>` blocks.
 * Handles both closed and unclosed (streaming) tags.
 */
function extractThinkingContent(text) {
    if (!text)
        return '';
    const scanRe = /<\s*(\/?)\s*(?:think(?:ing)?|thought|antthinking)\s*>/gi;
    let result = '';
    let lastIndex = 0;
    let inThinking = false;
    for (const match of text.matchAll(scanRe)) {
        const idx = match.index ?? 0;
        if (inThinking) {
            result += text.slice(lastIndex, idx);
        }
        inThinking = match[1] !== '/';
        lastIndex = idx + match[0].length;
    }
    // Handle unclosed tag (still streaming)
    if (inThinking) {
        result += text.slice(lastIndex);
    }
    return result.trim();
}
/**
 * Strip reasoning blocks — both XML tags with their content and any
 * "Reasoning:\n" prefixed content.
 */
function stripReasoningTags(text) {
    // Strip complete XML blocks
    let result = text.replace(/<\s*(?:think(?:ing)?|thought|antthinking)\s*>[\s\S]*?<\s*\/\s*(?:think(?:ing)?|thought|antthinking)\s*>/gi, '');
    // Strip unclosed tag at end (streaming)
    result = result.replace(/<\s*(?:think(?:ing)?|thought|antthinking)\s*>[\s\S]*$/gi, '');
    // Strip orphaned closing tags
    result = result.replace(/<\s*\/\s*(?:think(?:ing)?|thought|antthinking)\s*>/gi, '');
    return result.trim();
}
/**
 * Clean a "Reasoning:\n_italic_" formatted message back to plain text.
 * Strips the prefix and per-line italic markdown wrappers.
 */
function cleanReasoningPrefix(text) {
    let cleaned = text.replace(/^Reasoning:\s*/i, '');
    cleaned = cleaned
        .split('\n')
        .map((line) => line.replace(/^_(.+)_$/, '$1'))
        .join('\n');
    return cleaned.trim();
}
/**
 * Format reasoning duration into a human-readable i18n pair.
 * e.g. { zh: "思考了 3.2s", en: "Thought for 3.2s" }
 */
function formatReasoningDuration(ms) {
    const d = formatElapsed(ms);
    return { zh: `思考了 ${d}`, en: `Thought for ${d}` };
}
/**
 * Format tool-use duration into a human-readable i18n pair.
 */
function formatToolUseDuration(ms) {
    return { value: formatElapsed(ms) };
}
/**
 * Format milliseconds into a human-readable duration string.
 */
function formatElapsed(ms) {
    const seconds = ms / 1000;
    return seconds < 60 ? `${seconds.toFixed(1)}s` : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}
/**
 * Build footer meta-info: notation-sized text with i18n support.
 * Error text is rendered in red; normal text uses default grey (notation).
 */
function buildFooter(zhText, enText, isError) {
    const zhContent = isError ? `<font color='red'>${zhText}</font>` : zhText;
    const enContent = isError ? `<font color='red'>${enText}</font>` : enText;
    return [
        {
            tag: 'markdown',
            content: enContent,
            i18n_content: { zh_cn: zhContent, en_us: enContent },
            text_size: 'notation',
        },
    ];
}
/**
 * One grey pill of the pill-style footer: 12px notation text on a grey
 * background, sized to its content so a row of pills stays left-aligned.
 */
function footerPill(zh, en) {
    return {
        tag: 'column',
        width: 'auto',
        background_style: 'grey',
        padding: '2px 8px',
        vertical_align: 'center',
        elements: [
            {
                tag: 'markdown',
                content: en,
                i18n_content: { zh_cn: zh, en_us: en },
                text_size: 'cus-footer',
            },
        ],
    };
}
/**
 * One left-aligned row of footer pills. `flow` wraps extra pills onto the next
 * line on narrow screens instead of squeezing them.
 */
function footerPillRow(pills) {
    return {
        tag: 'column_set',
        flex_mode: 'flow',
        horizontal_spacing: '8px',
        horizontal_align: 'left',
        columns: pills,
    };
}
/**
 * Pill-style footer: a divider, then up to three rows of icon pills that keep
 * the classic footer's order and wording (calls, elapsed, cost, peak windows,
 * input/output, cache, context, model, thinking, plan quota).
 *
 * Icons: 🔁 calls · ⏱ elapsed · 💴 cost · 🏃/💤 peak windows (both sellers in
 * one pill) · ⬇️/⬆️ input/output · 💾 cache · 📚 context · 🤖 model · 💭
 * thinking · 🔋/🪫 plan quota. The quota battery turns red when either window
 * has less than 10% left.
 */
function buildFooterBar(params) {
    const { fp, footer, metrics, elapsedMs, isError, isAborted } = params;
    const rows = [[], [], []];
    let i = 0;
    // --- Row 1: status, calls, elapsed, cost, peak windows ---
    if ((isError || isAborted) && footer?.status) {
        rows[0].push(footerPill(`<font color='red'>${fp.primaryZh[i]}</font>`, `<font color='red'>${fp.primaryEn[i]}</font>`));
        i += 1;
    }
    if (footer?.tokens && metrics && typeof metrics.calls === 'number' && metrics.calls > 0) {
        rows[0].push(footerPill(`🔁 ${fp.primaryZh[i].replace(/调用$/, '')}`, `🔁 ${fp.primaryEn[i].replace(/ calls?$/, '')}`));
        i += 1;
    }
    if (footer?.elapsed && elapsedMs != null) {
        rows[0].push(footerPill(`⏱ ${fp.primaryZh[i].replace(/^耗时 /, '')}`, `⏱ ${fp.primaryEn[i].replace(/^Elapsed /, '')}`));
        i += 1;
    }
    if (footer?.cost && typeof metrics?.costTotal === 'number') {
        rows[0].push(footerPill(`💴 ${fp.primaryZh[i]}`, `💴 ${fp.primaryEn[i]}`));
        i += 1;
    }
    if (i < fp.primaryZh.length) {
        // The classic footer joins both sellers as "DeepSeek 峰 / Ollama 谷";
        // the pill keeps the same order and wording, with one icon per state.
        const marks = (0, peak_pricing_1.describePeakState)();
        if (marks.length > 0) {
            const zh = marks.map((m) => `${m.peak ? '🏃' : '💤'} ${m.label}`).join(' ');
            const en = zh;
            rows[0].push(footerPill(zh, en));
        }
        i += 1;
    }
    // --- Row 2: tokens, cache, context ---
    for (let d = 0; d < fp.detailZh.length; d += 1) {
        const zh = fp.detailZh[d];
        const en = fp.detailEn[d];
        const zhSplit = /^入 (.+) 出 (.+)$/.exec(zh);
        const enSplit = /^in (.+) out (.+)$/.exec(en);
        if (zhSplit || enSplit) {
            const inZh = zhSplit ? zhSplit[1] : (enSplit ? enSplit[1] : '');
            const outZh = zhSplit ? zhSplit[2] : (enSplit ? enSplit[2] : '');
            const inEn = enSplit ? enSplit[1] : inZh;
            const outEn = enSplit ? enSplit[2] : outZh;
            // Input is uploaded to the model, output is downloaded to the user.
            rows[1].push(footerPill(`⬆️ ${inZh}`, `⬆️ ${inEn}`));
            rows[1].push(footerPill(`⬇️ ${outZh}`, `⬇️ ${outEn}`));
            continue;
        }
        if (/^(缓存|Cache)/.test(zh) || /^(cache)/i.test(en)) {
            rows[1].push(footerPill(`💾 ${zh.replace(/^缓存 /, '')}`, `💾 ${en.replace(/^Cache /, '')}`));
            continue;
        }
        if (/^(上下文|Context)/.test(zh) || /^(context)/i.test(en)) {
            rows[1].push(footerPill(`📚 ${zh.replace(/^上下文 /, '')}`, `📚 ${en.replace(/^Context /, '')}`));
            continue;
        }
        rows[1].push(footerPill(zh, en));
    }
    // --- Row 3: model, thinking, plan quota ---
    for (let m = 0; m < fp.modelZh.length; m += 1) {
        let zh = fp.modelZh[m];
        let en = fp.modelEn[m];
        if (metrics?.quota?.kiro && /^(套餐剩余|Quota left)/.test(zh)) {
            const kq = metrics.quota.kiro;
            const parts = [];
            if (typeof kq.credits === 'number')
                parts.push(`Credits ${kq.credits}`);
            if (typeof kq.bonus === 'number')
                parts.push(`Bonus ${kq.bonus}`);
            if (typeof kq.trial === 'number')
                parts.push(`Trial ${kq.trial}`);
            const totalLeft = (kq.credits || 0) + (kq.bonus || 0) + (kq.trial || 0);
            const low = totalLeft < 100;
            const icon = low ? '🪫' : '🔋';
            const text = parts.join(' / ');
            rows[2].push(footerPill(`${icon} ${text}`, `${icon} ${text}`));
            continue;
        }
        if (/^(套餐剩余|Quota left)/.test(zh)) {
            zh = zh.replace(/^套餐/, '');
            en = en.replace(/^Quota /, '');
            const five = typeof metrics?.quota?.fiveHour === 'number' ? Math.round(metrics.quota.fiveHour) : undefined;
            const week = typeof metrics?.quota?.weekly === 'number' ? Math.round(metrics.quota.weekly) : undefined;
            const fiveLow = five !== undefined && five < 10;
            const weekLow = week !== undefined && week < 10;
            if (fiveLow) {
                zh = zh.replace(`5h ${five}%`, `5h <font color='red'>${five}%</font>`);
                en = en.replace(`5h ${five}%`, `5h <font color='red'>${five}%</font>`);
            }
            if (weekLow) {
                zh = zh.replace(`周 ${week}%`, `周 <font color='red'>${week}%</font>`);
                en = en.replace(`周 ${week}%`, `周 <font color='red'>${week}%</font>`);
            }
            rows[2].push(footerPill(`${fiveLow || weekLow ? '🪫' : '🔋'} ${zh}`, `${fiveLow || weekLow ? '🪫' : '🔋'} ${en}`));
            continue;
        }
        if (/^(思考|Thinking)/.test(zh)) {
            rows[2].push(footerPill(`💭 ${zh.replace(/^思考 /, '')}`, `💭 ${en.replace(/^Thinking /, '')}`));
            continue;
        }
        rows[2].push(footerPill(`🤖 ${zh}`, `🤖 ${en}`));
    }
    const rowEls = rows.filter((pills) => pills.length > 0).map(footerPillRow);
    if (rowEls.length === 0)
        return [];
    // Wrap the rows in a single column so `vertical_spacing` can shrink the
    // gap between rows (card-level element spacing is fixed at 8px).
    return [
        { tag: 'hr', margin: '0px 0px -4px 0px' },
        {
            tag: 'column_set',
            columns: [
                {
                    tag: 'column',
                    width: 'weighted',
                    weight: 1,
                    vertical_spacing: '8px',
                    elements: rowEls,
                },
            ],
        },
    ];
}
function compactNumber(value) {
    const abs = Math.abs(value);
    if (abs >= 1_000_000) {
        const m = value / 1_000_000;
        return Math.abs(m) >= 100 ? `${Math.round(m)}m` : `${m.toFixed(1)}m`;
    }
    if (abs >= 1_000) {
        const k = value / 1_000;
        return Math.abs(k) >= 100 ? `${Math.round(k)}k` : `${k.toFixed(1)}k`;
    }
    return `${Math.round(value)}`;
}
/**
 * Pick the reset time to show when a quota window is nearly used up.
 * 5h low → that window's reset; weekly low → the weekly reset; both low →
 * whichever resets first. Returns ms since epoch, or undefined.
 */
function pickQuotaResetAt(quota) {
    const now = Date.now();
    const five = typeof quota?.fiveHour === 'number' ? quota.fiveHour : undefined;
    const week = typeof quota?.weekly === 'number' ? quota.weekly : undefined;
    const fiveAt = typeof quota?.fiveHourResetsAt === 'number' && quota.fiveHourResetsAt > now ? quota.fiveHourResetsAt : undefined;
    const weekAt = typeof quota?.weeklyResetsAt === 'number' && quota.weeklyResetsAt > now ? quota.weeklyResetsAt : undefined;
    const fiveLow = five !== undefined && five < 10;
    const weekLow = week !== undefined && week < 10;
    if (!fiveLow && !weekLow)
        return undefined;
    // Weekly quota still has something left → the 5h window will come back
    // first. Only when the weekly quota is under 1% is the weekly reset the
    // meaningful one.
    if (week !== undefined && week < 1)
        return weekAt ?? fiveAt;
    return fiveAt ?? weekAt;
}
/** Compact "1d2h33m" / "2h5m" / "33m" for a future reset time. */
function formatQuotaResetDelay(resetAt) {
    const ms = resetAt - Date.now();
    if (!(ms > 0))
        return undefined;
    const totalMinutes = Math.floor(ms / 60_000);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    let out = '';
    if (days > 0)
        out += `${days}d`;
    if (hours > 0)
        out += `${hours}h`;
    if (minutes > 0 || out === '')
        out += `${minutes}m`;
    return out;
}
function formatFooterRuntimeSegments(params) {
    const { footer, metrics, elapsedMs, isError, isAborted } = params;
    const primaryZh = [];
    const primaryEn = [];
    const detailZh = [];
    const detailEn = [];
    const modelZh = [];
    const modelEn = [];
    // --- Primary line: status, elapsed, model ---
    if (footer?.status) {
        if (isError) {
            primaryZh.push('⚠ 出错');
            primaryEn.push('⚠ Error');
        }
        else if (isAborted) {
            primaryZh.push('⏹ 已停止');
            primaryEn.push('⏹ Stopped');
        }
        // A normal completion says nothing: the reply itself is the signal.
    }
    // Call count leads the line: it frames everything that follows as the
    // turn's total, not a single request.
    if (footer?.tokens && metrics && typeof metrics.calls === 'number' && metrics.calls > 0) {
        primaryZh.push(`${metrics.calls} 次调用`);
        primaryEn.push(`${metrics.calls} call${metrics.calls > 1 ? 's' : ''}`);
    }
    if (footer?.elapsed && elapsedMs != null) {
        const d = formatElapsed(elapsedMs);
        primaryZh.push(`耗时 ${d}`);
        primaryEn.push(`Elapsed ${d}`);
    }
    // Time-based pricing marks say *when* the reply ran, not what it cost, so
    // they are computed independently: a provider with no price table records a
    // zero cost, and nesting these under the cost hid them exactly when the user
    // most wanted to know which billing window the turn landed in.
    // It stays in the cost group for the switches (turning cost off turns this off
    // too), but not for the data: a missing price must not hide the window.
    let peakLabel = '';
    if (footer?.cost !== false && footer?.peak !== false) {
        const marks = (0, peak_pricing_1.describePeakState)();
        if (marks.length > 0)
            peakLabel = marks.map((m) => `${m.label} ${m.peak ? '峰' : '谷'}`).join(' / ');
    }
    // The turn's own spend belongs on the summary line, where it is read.
    if (footer?.cost && typeof metrics?.costTotal === 'number') {
        const cost = metrics.costTotal;
        const cny = footer?.costCurrency === 'CNY';
        const rate = typeof footer?.costRate === 'number' && footer.costRate > 0 ? footer.costRate : 7.0;
        const value = cny ? cost * rate : cost;
        const symbol = cny ? '¥' : '$';
        const label = value < 0.01 ? `${symbol}${value.toFixed(4)}` : value < 1 ? `${symbol}${value.toFixed(3)}` : `${symbol}${value.toFixed(2)}`;
        primaryZh.push(label);
        primaryEn.push(label);
    }
    if (peakLabel) {
        primaryZh.push(peakLabel);
        primaryEn.push(peakLabel);
    }
    // The provider belongs with the model, not next to it: `minimax` alone said
    // nothing, `minimax/deepseek-flash` says which route produced this reply.
    {
        const model = typeof metrics?.model === 'string' ? metrics.model.trim() : '';
        const provider = typeof metrics?.provider === 'string' ? metrics.provider.trim() : '';
        const modelPart = footer?.model ? model : '';
        const providerPart = footer?.provider ? provider : '';
        let label = '';
        if (modelPart && providerPart)
            label = modelPart.startsWith(`${providerPart}/`) ? modelPart : `${providerPart}/${modelPart}`;
        else
            label = modelPart || providerPart;
        if (label) {
            modelZh.push(label);
            modelEn.push(label);
        }
    }
    // Thinking: the capability is a per-model catalog flag, the level is the
    // session's own setting.
    if (footer?.thinking && metrics) {
        const level = typeof metrics.thinkingLevel === 'string' ? metrics.thinkingLevel.trim() : '';
        if (metrics.thinkingSupported === true) {
            if (level) {
                modelZh.push(`思考 ${level}`);
                modelEn.push(`Thinking ${level}`);
            }
        }
        else if (metrics.thinkingSupported === false) {
            modelZh.push('思考 false');
            modelEn.push('Thinking false');
        }
    }
    // Kiro (through magpie): three credit pools, shown as whole remaining credits.
    const kiroQuota = footer?.quota && metrics?.quota?.kiro ? metrics.quota.kiro : undefined;
    if (kiroQuota) {
        const parts = [];
        if (typeof kiroQuota.credits === 'number')
            parts.push(`Credits ${kiroQuota.credits}`);
        if (typeof kiroQuota.bonus === 'number')
            parts.push(`Bonus ${kiroQuota.bonus}`);
        if (typeof kiroQuota.trial === 'number')
            parts.push(`Trial ${kiroQuota.trial}`);
        if (parts.length > 0) {
            const text = parts.join(' / ');
            modelZh.push(`套餐剩余 ${text}`);
            modelEn.push(`Quota left ${text}`);
        }
    }
    // Plan quota: percentages still available in each window. When a window
    // is nearly used up, show when it resets so the number is actionable.
    if (footer?.quota && metrics?.quota && !kiroQuota) {
        const five = typeof metrics.quota.fiveHour === 'number' ? Math.round(metrics.quota.fiveHour) : undefined;
        const week = typeof metrics.quota.weekly === 'number' ? Math.round(metrics.quota.weekly) : undefined;
        const parts = [];
        if (five !== undefined)
            parts.push(`5h ${five}%`);
        if (week !== undefined)
            parts.push(`周 ${week}%`);
        if (parts.length > 0) {
            const resetAt = pickQuotaResetAt(metrics.quota);
            const resetDelay = resetAt !== undefined ? formatQuotaResetDelay(resetAt) : undefined;
            const quotaText = resetDelay ? `${parts.join(' / ')} ⏳ ${resetDelay}后` : parts.join(' / ');
            modelZh.push(`套餐剩余 ${quotaText}`);
            modelEn.push(`Quota left ${quotaText}`);
        }
    }
    // --- Detail line: tokens, cache, context ---
    if (footer?.tokens && metrics) {
        const uncached = typeof metrics.inputTokens === 'number' ? Math.max(0, metrics.inputTokens) : undefined;
        const outTokens = typeof metrics.outputTokens === 'number' ? Math.max(0, metrics.outputTokens) : undefined;
        const cacheRead = typeof metrics.cacheRead === 'number' ? Math.max(0, metrics.cacheRead) : 0;
        const cacheWrite = typeof metrics.cacheWrite === 'number' ? Math.max(0, metrics.cacheWrite) : 0;
        // `↑` is the fresh input only: the cached share is already spelled out
        // in the cache segment, and summing the prompt of every call made the
        // number look like the turn read 1.3m new tokens.
        const inTokens = uncached;
        if (inTokens != null && outTokens != null) {
            const inLabel = compactNumber(inTokens);
            const outLabel = compactNumber(outTokens);
            // Arrows are drawn from a fallback font that sits off-baseline, so
            // the footer uses words instead.
            detailZh.push(`入 ${inLabel} 出 ${outLabel}`);
            detailEn.push(`in ${inLabel} out ${outLabel}`);
        }
    }
    if (footer?.cache && metrics) {
        const read = typeof metrics.cacheRead === 'number' ? Math.max(0, metrics.cacheRead) : undefined;
        const write = typeof metrics.cacheWrite === 'number' ? Math.max(0, metrics.cacheWrite) : 0;
        const inputVal = typeof metrics.inputTokens === 'number' ? Math.max(0, metrics.inputTokens) : undefined;
        if (read != null && inputVal != null) {
            const total = read + write + inputVal;
            // Absolute numbers, not just a percentage: a hit rate that rounds to
            // 100% tells you nothing about how much was actually reused.
            const hit = total > 0 ? (read / total) * 100 : 0;
            const hitLabel = `${hit.toFixed(1)}%`;
            detailZh.push(`缓存 ${compactNumber(read)}/${compactNumber(total)} (${hitLabel})`);
            detailEn.push(`Cache ${compactNumber(read)}/${compactNumber(total)} (${hitLabel})`);
        }
    }
    if (footer?.context && metrics) {
        const freshTotal = metrics.totalTokensFresh === false ? undefined : (typeof metrics.contextUsed === 'number' ? metrics.contextUsed : metrics.totalTokens);
        const total = typeof freshTotal === 'number' ? Math.max(0, freshTotal) : undefined;
        const ctx = typeof metrics.contextTokens === 'number' ? Math.max(0, metrics.contextTokens) : undefined;
        if (total != null && ctx != null) {
            const pct = ctx > 0 ? (total / ctx) * 100 : 0;
            const pctLabel = `${pct.toFixed(1)}%`;
            detailZh.push(`上下文 ${compactNumber(total)}/${compactNumber(ctx)} (${pctLabel})`);
            detailEn.push(`Context ${compactNumber(total)}/${compactNumber(ctx)} (${pctLabel})`);
        }
    }
    return { primaryZh, primaryEn, detailZh, detailEn, modelZh, modelEn };
}
// ---------------------------------------------------------------------------
// buildCardContent
// ---------------------------------------------------------------------------
/**
 * Build a full Feishu Interactive Message Card JSON object for the
 * given state.
 */
function buildCardContent(state, data = {}) {
    switch (state) {
        case 'thinking':
            return buildThinkingCard();
        case 'streaming':
            return buildStreamingCard(data.text ?? '', {
                reasoningText: data.reasoningText,
                showToolUse: data.showToolUse,
                toolUseSteps: data.toolUseSteps,
            });
        case 'complete':
            return buildCompleteCard({
                text: data.text ?? '',
                elapsedMs: data.elapsedMs,
                isError: data.isError,
                reasoningText: data.reasoningText,
                reasoningElapsedMs: data.reasoningElapsedMs,
                toolUseSteps: data.toolUseSteps,
                toolUseElapsedMs: data.toolUseElapsedMs,
                showToolUse: data.showToolUse,
                isAborted: data.isAborted,
                footer: data.footer,
                footerMetrics: data.footerMetrics,
            });
        case 'confirm':
            return buildConfirmCard(data.confirmData);
        default:
            throw new Error(`Unknown card state: ${state}`);
    }
}
// ---------------------------------------------------------------------------
// Private card builders
// ---------------------------------------------------------------------------
function buildThinkingCard() {
    return {
        config: { wide_screen_mode: true, width_mode: 'fill', update_multi: true, locales: ['zh_cn', 'en_us'] },
        elements: [
            {
                tag: 'markdown',
                content: 'Thinking...',
                i18n_content: { zh_cn: '思考中...', en_us: 'Thinking...' },
            },
        ],
    };
}
function buildStreamingCard(partialText, params = {}) {
    const { showToolUse = true, toolUseSteps, reasoningText } = params;
    const elements = [];
    const hasToolUse = Boolean(toolUseSteps?.length);
    if (showToolUse) {
        elements.push(hasToolUse
            ? buildToolUsePanel({
                toolUseSteps,
            })
            : buildStreamingToolUsePendingPanel());
    }
    if (!partialText && reasoningText) {
        // Reasoning phase: show reasoning content in notation style
        elements.push({
            tag: 'markdown',
            content: `💭 **Thinking...**\n\n${reasoningText}`,
            i18n_content: {
                zh_cn: `💭 **思考中...**\n\n${reasoningText}`,
                en_us: `💭 **Thinking...**\n\n${reasoningText}`,
            },
            text_size: 'notation',
        });
    }
    else if (partialText) {
        // Answer phase: show answer content only
        elements.push({
            tag: 'markdown',
            content: (0, markdown_style_1.optimizeMarkdownStyle)(partialText),
        });
    }
    // Legacy 1.x card: the same stop control, using the 1.x `value` field, which
    // is what this schema delivers.
    elements.push({
        tag: 'action',
        actions: [
            {
                tag: 'button',
                text: { tag: 'plain_text', content: '⏹️ 停止生成' },
                type: 'danger',
                size: 'small',
                value: { action: exports.ABORT_SESSION_ACTION },
            },
        ],
    });
    return {
        config: { wide_screen_mode: true, width_mode: 'fill', update_multi: true, locales: ['zh_cn', 'en_us'] },
        elements,
    };
}
function buildCompleteCard(params) {
    const { text, elapsedMs, isError, reasoningText, reasoningElapsedMs, toolUseSteps, toolUseElapsedMs, showToolUse = true, isAborted, footer, footerMetrics, } = params;
    const elements = [];
    if (showToolUse) {
        elements.push(buildToolUsePanel({
            toolUseSteps,
            toolUseElapsedMs,
        }));
    }
    // Collapsible reasoning panel (before main content)
    if (reasoningText) {
        const dur = reasoningElapsedMs ? formatReasoningDuration(reasoningElapsedMs) : null;
        const zhLabel = dur ? dur.zh : '思考';
        const enLabel = dur ? dur.en : 'Thought';
        elements.push({
            tag: 'collapsible_panel',
            expanded: false,
            header: {
                title: {
                    tag: 'markdown',
                    content: `💭 ${enLabel}`,
                    i18n_content: {
                        zh_cn: `💭 ${zhLabel}`,
                        en_us: `💭 ${enLabel}`,
                    },
                    text_size: 'notation',
                    text_color: 'grey',
                },
                vertical_align: 'center',
                icon: {
                    tag: 'standard_icon',
                    token: 'down-small-ccm_outlined',
                    color: 'grey',
                    size: '16px 16px',
                },
                icon_position: 'right',
                icon_expanded_angle: -180,
            },
            border: { color: 'grey', corner_radius: '5px' },
            vertical_spacing: '8px',
            padding: '8px 8px 8px 8px',
            elements: [
                {
                    tag: 'markdown',
                    content: reasoningText,
                    text_size: 'notation',
                },
            ],
        });
    }
    // Full text content
    elements.push({
        tag: 'markdown',
        content: (0, markdown_style_1.optimizeMarkdownStyle)(text),
    });
    // Footer meta-info: three lines, each answering a different question.
    // Line 1: status (only when abnormal) · calls · elapsed · cost
    // Line 2: fresh input · output · cache · context
    // Line 3: model · thinking · plan quota
    const fp = formatFooterRuntimeSegments({
        footer,
        metrics: footerMetrics,
        elapsedMs,
        isError,
        isAborted,
    });
    const footerZhLines = [];
    const footerEnLines = [];
    if (fp.primaryZh.length > 0) {
        footerZhLines.push(fp.primaryZh.join(' · '));
        footerEnLines.push(fp.primaryEn.join(' · '));
    }
    if (fp.detailZh.length > 0) {
        footerZhLines.push(fp.detailZh.join(' · '));
        footerEnLines.push(fp.detailEn.join(' · '));
    }
    if (fp.modelZh?.length > 0) {
        footerZhLines.push(fp.modelZh.join(' · '));
        footerEnLines.push(fp.modelEn.join(' · '));
    }
    if (footerZhLines.length > 0) {
        if (footer?.style === 'classic') {
            elements.push(...buildFooter(footerZhLines.join('\n'), footerEnLines.join('\n'), isError));
        }
        else {
            elements.push(...buildFooterBar({
                fp,
                footer,
                metrics: footerMetrics,
                elapsedMs,
                isError,
                isAborted,
            }));
        }
    }
    // Follow-up controls: a failed turn can be retried, an interrupted one can
    // be resumed or dropped. Both replace nothing — the new attempt arrives as a
    // new card, and these buttons only kick it off.
    if (isError) {
        elements.push(buildTurnActionRow([
            { label: '↻ 重试', labelEn: '↻ Retry', action: exports.RETRY_TURN_ACTION, type: 'primary' },
        ]));
    }
    else if (isAborted) {
        elements.push(buildTurnActionRow([
            { label: '▶ 继续', labelEn: '▶ Continue', action: exports.CONTINUE_TURN_ACTION, type: 'primary' },
            { label: '🗑 丢弃', labelEn: '🗑 Discard', action: exports.DISCARD_TURN_ACTION, type: 'default' },
        ]));
    }
    // Use the answer text as the feed preview summary.
    // Strip markdown syntax so the preview reads as plain text.
    const summaryText = text.replace(/[*_`#>[\]()~]/g, '').trim();
    const summary = summaryText ? { content: summaryText.slice(0, 120) } : undefined;
    return {
        config: {
            wide_screen_mode: true,
            width_mode: 'fill',
            update_multi: true,
            locales: ['zh_cn', 'en_us'],
            summary,
            // Footer pills: same 12px on desktop, one step smaller on mobile
            // so narrow screens fit more pills per line.
            style: {
                text_size: {
                    'cus-footer': { default: 'notation', pc: 'notation', mobile: 'x-small' },
                },
            },
        },
        elements,
    };
}
function buildConfirmCard(confirmData) {
    const elements = [];
    // Operation description
    elements.push({
        tag: 'div',
        text: {
            tag: 'lark_md',
            content: confirmData.operationDescription,
        },
    });
    // Preview (if available)
    if (confirmData.preview) {
        elements.push({ tag: 'hr' });
        elements.push({
            tag: 'div',
            text: {
                tag: 'lark_md',
                content: `**Preview:**\n${confirmData.preview}`,
            },
        });
    }
    // Confirm / Reject / Preview buttons
    elements.push({ tag: 'hr' });
    elements.push({
        tag: 'action',
        actions: [
            {
                tag: 'button',
                text: { tag: 'plain_text', content: 'Confirm' },
                type: 'primary',
                value: {
                    action: 'confirm_write',
                    operation_id: confirmData.pendingOperationId,
                },
            },
            {
                tag: 'button',
                text: { tag: 'plain_text', content: 'Reject' },
                type: 'danger',
                value: {
                    action: 'reject_write',
                    operation_id: confirmData.pendingOperationId,
                },
            },
            ...(confirmData.preview
                ? []
                : [
                    {
                        tag: 'button',
                        text: {
                            tag: 'plain_text',
                            content: 'Preview',
                        },
                        type: 'default',
                        value: {
                            action: 'preview_write',
                            operation_id: confirmData.pendingOperationId,
                        },
                    },
                ]),
        ],
    });
    return {
        config: { wide_screen_mode: true, width_mode: 'fill', update_multi: true },
        header: {
            title: {
                tag: 'plain_text',
                content: '\ud83d\udd12 Confirmation Required',
            },
            template: 'orange',
        },
        elements,
    };
}
// ---------------------------------------------------------------------------
// toCardKit2
// ---------------------------------------------------------------------------
/**
 * Convert an old-format FeishuCard to CardKit JSON 2.0 format.
 * JSON 2.0 uses `body.elements` instead of top-level `elements`.
 */
/**
 * Build the initial CardKit 2.0 streaming card with a loading icon.
 * Optionally includes a tool-use pending panel above the streaming area.
 */
function buildStreamingThinkingCard(showToolUse = true) {
    return buildStreamingPreAnswerCard({ showToolUse });
}
/**
 * Build a CardKit 2.0 card for the pre-answer streaming phase.
 * Used both for the initial card and for live updates during tool calls.
 */
function buildStreamingPreAnswerCard(params) {
    const { steps, elapsedMs, showToolUse = true, text = '', expanded } = params;
    const elements = [];
    if (showToolUse) {
        elements.push(buildStreamingToolUsePanelElement({ steps, elapsedMs, expanded }));
    }
    elements.push({
        tag: 'markdown',
        // Carry the already-streamed answer so a full-card refresh never
        // blanks text that was streamed into this element earlier.
        content: text,
        text_align: 'left',
        text_size: 'normal_v2',
        margin: '0px 0px 0px 0px',
        element_id: exports.STREAMING_ELEMENT_ID,
    });
    elements.push({
        tag: 'markdown',
        content: ' ',
        icon: {
            tag: 'custom_icon',
            img_key: 'img_v3_02vb_496bec09-4b43-4773-ad6b-0cdd103cd2bg',
            size: '16px 16px',
        },
        element_id: 'loading_icon',
    });
    elements.push(buildAbortButtonElement());
    return {
        schema: '2.0',
        config: {
            width_mode: 'fill',
            streaming_mode: true,
            locales: ['zh_cn', 'en_us'],
            summary: {
                content: 'Processing...',
                i18n_content: { zh_cn: '处理中...', en_us: 'Processing...' },
            },
        },
        body: { elements },
    };
}
/**
 * The stop button shown while a reply is still being produced.
 *
 * Card 2.0 delivers a click through `behaviors`, not the 1.x `value` field, and
 * buttons render only inside a `column_set` column here — the same shape the
 * presentation cards use. One auto-width column keeps the button left-aligned
 * under the text instead of stretching across the card.
 */
function buildAbortButtonElement() {
    return buildTurnActionRow([
        { label: '⏹️ 停止生成', labelEn: '⏹️ Stop', action: exports.ABORT_SESSION_ACTION, type: 'danger' },
    ]);
}
/**
 * One row of callback buttons, each in its own auto-width column so the row
 * hugs the left edge instead of stretching across the card.
 *
 * `type` accepts the Feishu button styles; callbacks ride on `behaviors`, which
 * is the only field Card 2.0 acts on.
 */
function buildTurnActionRow(actions) {
    const columns = (Array.isArray(actions) ? actions : [])
        .filter((entry) => entry && typeof entry.label === 'string' && entry.label.trim())
        .map((entry) => ({
        tag: 'column',
        width: 'auto',
        vertical_align: 'center',
        elements: [
            {
                tag: 'button',
                text: {
                    tag: 'plain_text',
                    content: entry.label,
                    ...(entry.labelEn ? { i18n_content: { zh_cn: entry.label, en_us: entry.labelEn } } : {}),
                },
                type: entry.type || 'default',
                size: 'small',
                behaviors: [{ type: 'callback', value: { action: entry.action } }],
            },
        ],
    }));
    if (columns.length === 0)
        return { tag: 'markdown', content: ' ' };
    return {
        tag: 'column_set',
        flex_mode: 'none',
        horizontal_spacing: 'default',
        columns,
    };
}
/**
 * Build the tool-use panel element for a streaming card, tagged with
 * TOOL_USE_PANEL_ELEMENT_ID so it can be updated on its own.
 *
 * The panel is always collapsed by default, during streaming as well; the
 * user expands it by hand. `expanded` lets a caller override that.
 */
function buildStreamingToolUsePanelElement(params = {}) {
    const { steps, elapsedMs, expanded } = params;
    const panel = steps?.length
        ? buildStreamingToolUseActivePanel({ steps, elapsedMs })
        : buildStreamingToolUsePendingPanel();
    if (expanded != null && steps?.length)
        panel.expanded = expanded;
    panel.element_id = exports.TOOL_USE_PANEL_ELEMENT_ID;
    return panel;
}
/**
 * Build the collapsible panel for the active pre-answer phase.
 * Used by buildStreamingPreAnswerCard when at least one step exists.
 */
function buildStreamingToolUseActivePanel(params) {
    const { steps, elapsedMs } = params;
    const enParts = ['Tool use'];
    const zhParts = ['工具执行'];
    if (steps.length > 0) {
        enParts.push(`${steps.length} step${steps.length === 1 ? '' : 's'}`);
        zhParts.push(`${steps.length} 步`);
    }
    if (elapsedMs != null && elapsedMs > 0) {
        const d = formatElapsed(elapsedMs);
        enParts.push(`(${d})`);
        zhParts.push(`(${d})`);
    }
    return {
        tag: 'collapsible_panel',
        // Collapsed while streaming too: the user opens it by hand.
        expanded: false,
        header: {
            title: {
                tag: 'plain_text',
                content: `🛠️ ${enParts.join(' · ')}`,
                i18n_content: {
                    zh_cn: `🛠️ ${zhParts.join(' · ')}`,
                    en_us: `🛠️ ${enParts.join(' · ')}`,
                },
                text_color: 'grey',
                text_size: 'notation',
            },
            vertical_align: 'center',
            icon: {
                tag: 'standard_icon',
                token: 'down-small-ccm_outlined',
                color: 'grey',
                size: '16px 16px',
            },
            icon_position: 'right',
            icon_expanded_angle: -180,
        },
        border: { color: 'grey', corner_radius: '5px' },
        vertical_spacing: '4px',
        padding: '8px 8px 8px 8px',
        elements: buildToolUseStepElementList(steps),
    };
}
/**
 * Build the per-step elements for a tool-use panel, capped so the whole
 * card stays under Feishu's 200-element limit.
 *
 * Each step expands to 1-3 elements, so a long agentic run (dozens of
 * tool calls) used to overflow the card and make the terminal
 * `card.update` fail with code 300305. Steps beyond the budget are
 * replaced by a single "N more steps not shown" notice.
 */
function buildToolUseStepElementList(steps, budget = TOOL_USE_STEP_ELEMENT_BUDGET) {
    if (!steps || steps.length === 0) {
        return [buildToolUsePlaceholder()];
    }
    const elements = [];
    // Reserve room for the "N more steps" notice in case we drop any step.
    const stepBudget = Math.max(budget - TOOL_USE_NOTICE_ELEMENT_COST, 0);
    let used = 0;
    let hiddenSteps = 0;
    for (const step of steps) {
        const stepElements = buildToolUseStepElements(step);
        const cost = countCardElements(stepElements);
        if (used + cost > stepBudget) {
            hiddenSteps += 1;
            continue;
        }
        elements.push(...stepElements);
        used += cost;
    }
    if (hiddenSteps > 0) {
        elements.push(buildToolUseTruncationNotice(hiddenSteps, steps.length));
    }
    if (elements.length === 0) {
        elements.push(buildToolUsePlaceholder());
    }
    return elements;
}
/** Single-element notice summarising steps dropped by the element budget. */
function buildToolUseTruncationNotice(hiddenSteps, totalSteps) {
    const zh = `… 其余 ${hiddenSteps} 步未展示（共 ${totalSteps} 步）`;
    const en = `… ${hiddenSteps} more step${hiddenSteps === 1 ? '' : 's'} not shown (${totalSteps} total)`;
    return {
        tag: 'div',
        text: {
            tag: 'plain_text',
            content: en,
            i18n_content: {
                zh_cn: zh,
                en_us: en,
            },
            text_color: 'grey',
            text_size: 'notation',
        },
    };
}
function toCardKit2(card) {
    const result = {
        schema: '2.0',
        config: card.config,
        body: { elements: card.elements },
    };
    if (card.header)
        result.header = card.header;
    return result;
}
// ---------------------------------------------------------------------------
// Card budget helpers (Feishu hard limits: 200 elements / 30KB)
// ---------------------------------------------------------------------------
/** Recursively count every node carrying a `tag` (elements/components). */
function countCardElements(card) {
    let total = 0;
    const visit = (node) => {
        if (node == null || typeof node !== 'object')
            return;
        if (Array.isArray(node)) {
            for (const item of node)
                visit(item);
            return;
        }
        if (typeof node.tag === 'string')
            total += 1;
        for (const key of Object.keys(node))
            visit(node[key]);
    };
    visit(card);
    return total;
}
/** Serialized UTF-8 byte size of a card, as Feishu measures it. */
function estimateCardBytes(card) {
    try {
        return Buffer.byteLength(JSON.stringify(card), 'utf8');
    }
    catch {
        return Number.POSITIVE_INFINITY;
    }
}
/**
 * Build the terminal (complete) card while respecting Feishu's hard limits.
 *
 * The old code built the card unconditionally and relied on a `try/catch`
 * around `card.update`. On a long agentic run that update always failed
 * (300305: >200 components / 200860: >30KB) and the catch only logged a
 * warning, so the answer never reached the user. This helper degrades the
 * card step by step instead:
 *
 *   1. everything (fast path — identical to the previous output)
 *   2. clip the reasoning panel
 *   3. drop the reasoning panel
 *   4. drop the reasoning panel and the tool-use panel
 *   5. also clip the answer text (last resort)
 *
 * Returns `{ card, truncatedText }`. When `truncatedText` is true the
 * visible answer was shortened, so the caller MUST deliver the full text
 * through a separate channel (plain-text message) to avoid losing content.
 */
function buildBoundedCompleteCard(params, opts = {}) {
    const maxBytes = opts.maxBytes ?? CARD_SIZE_BUDGET_BYTES;
    const reasoningChars = opts.reasoningChars ?? REASONING_MAX_CHARS;
    const answerChars = opts.answerChars ?? ANSWER_MAX_CHARS_BUDGET;
    const fullText = params.text ?? '';
    const attempts = [
        { reasoning: Number.POSITIVE_INFINITY, answer: Number.POSITIVE_INFINITY, showToolUse: params.showToolUse },
        { reasoning: reasoningChars, answer: Number.POSITIVE_INFINITY, showToolUse: params.showToolUse },
        { reasoning: 0, answer: Number.POSITIVE_INFINITY, showToolUse: params.showToolUse },
        { reasoning: 0, answer: Number.POSITIVE_INFINITY, showToolUse: false },
        { reasoning: 0, answer: answerChars, showToolUse: false },
    ];
    let card;
    let truncatedText = false;
    for (const attempt of attempts) {
        card = buildCompleteCard({
            ...params,
            showToolUse: attempt.showToolUse,
            reasoningText: clipText(params.reasoningText, attempt.reasoning),
            text: clipText(fullText, attempt.answer),
        });
        truncatedText = Number.isFinite(attempt.answer) && fullText.length > attempt.answer;
        if (estimateCardBytes(card) <= maxBytes && countCardElements(card) <= CARD_ELEMENT_LIMIT) {
            return { card, truncatedText };
        }
    }
    return { card, truncatedText };
}
function buildStreamingToolUsePendingPanel() {
    return {
        tag: 'collapsible_panel',
        expanded: false,
        header: {
            title: {
                tag: 'plain_text',
                content: '🛠️ Tool use pending',
                i18n_content: {
                    zh_cn: '🛠️ 等待工具执行',
                    en_us: '🛠️ Tool use pending',
                },
                text_color: 'grey',
                text_size: 'notation',
            },
            vertical_align: 'center',
            icon: {
                tag: 'standard_icon',
                token: 'down-small-ccm_outlined',
                color: 'grey',
                size: '16px 16px',
            },
            icon_position: 'right',
            icon_expanded_angle: -180,
        },
        border: { color: 'grey', corner_radius: '5px' },
        vertical_spacing: '4px',
        padding: '8px 8px 8px 8px',
        elements: [],
    };
}
function buildToolUsePanel(params) {
    const { toolUseSteps = [], toolUseElapsedMs } = params;
    const duration = toolUseElapsedMs ? formatToolUseDuration(toolUseElapsedMs) : null;
    // Same wording as the streaming panel, so the header does not change
    // shape when the turn finishes.
    const zhTitleParts = ['工具执行'];
    const enTitleParts = ['Tool use'];
    const stepCount = toolUseSteps.length;
    if (stepCount > 0) {
        zhTitleParts.push(`${stepCount} 步`);
        enTitleParts.push(`${stepCount} step${stepCount === 1 ? '' : 's'}`);
    }
    if (duration) {
        zhTitleParts.push(duration.value);
        enTitleParts.push(duration.value);
    }
    const stepElements = buildToolUseStepElementList(toolUseSteps);
    return {
        tag: 'collapsible_panel',
        expanded: false,
        header: {
            title: {
                tag: 'plain_text',
                content: `🛠️ ${enTitleParts.join(' · ')}`,
                i18n_content: {
                    zh_cn: `🛠️ ${zhTitleParts.join(' · ')}`,
                    en_us: `🛠️ ${enTitleParts.join(' · ')}`,
                },
                text_color: 'grey',
                text_size: 'notation',
            },
            vertical_align: 'center',
            icon: {
                tag: 'standard_icon',
                token: 'down-small-ccm_outlined',
                color: 'grey',
                size: '16px 16px',
            },
            icon_position: 'right',
            icon_expanded_angle: -180,
        },
        border: { color: 'grey', corner_radius: '5px' },
        vertical_spacing: '4px',
        padding: '8px 8px 8px 8px',
        elements: stepElements,
    };
}
function buildToolUseStepElements(step) {
    const elements = [buildToolUseStepTitleElement(step)];
    const detailElement = buildToolUseStepDetailElement(step);
    if (detailElement) {
        elements.push(detailElement);
    }
    const outputElement = buildToolUseStepOutputElement(step);
    if (outputElement) {
        elements.push(outputElement);
    }
    return elements;
}
function buildToolUsePlaceholder(labels) {
    const zh = labels?.zh ?? '暂无工具步骤';
    const en = labels?.en ?? tool_use_display_1.EMPTY_TOOL_USE_PLACEHOLDER;
    return {
        tag: 'div',
        text: {
            tag: 'plain_text',
            content: en,
            i18n_content: {
                zh_cn: zh,
                en_us: en,
            },
            text_color: 'grey',
            text_size: 'notation',
        },
    };
}
function buildToolUseStepTitleElement(step) {
    return {
        tag: 'div',
        icon: {
            tag: 'standard_icon',
            token: step.iconToken,
            color: 'grey',
        },
        text: {
            tag: 'lark_md',
            content: buildToolUseStepTitleMarkdown(step),
            text_size: 'notation',
        },
    };
}
function buildToolUseStepTitleMarkdown(step) {
    const status = formatToolUseStepStatus(step.status);
    return (0, markdown_style_1.optimizeMarkdownStyle)(`**${escapeToolUseMarkdownText(step.title)}** · <font color='${status.color}'>${status.label}</font>`, 1);
}
function buildToolUseStepDetailElement(step) {
    const detail = step.detail?.trim();
    if (!detail)
        return undefined;
    return {
        tag: 'div',
        margin: TOOL_USE_STEP_CONTENT_INDENT,
        text: {
            tag: 'plain_text',
            content: detail,
            text_color: 'grey',
            text_size: 'notation',
        },
    };
}
function buildToolUseStepOutputElement(step) {
    const content = buildToolUseStepOutputMarkdown(step);
    if (!content)
        return undefined;
    return {
        tag: 'div',
        margin: TOOL_USE_STEP_CONTENT_INDENT,
        text: {
            tag: 'lark_md',
            content,
            text_size: 'notation',
        },
    };
}
function buildToolUseStepOutputMarkdown(step) {
    const lines = [];
    if (step.errorBlock) {
        lines.push('**Error**');
        lines.push(formatToolUseCodeBlock(clipText(step.errorBlock.content, TOOL_USE_OUTPUT_MAX_CHARS), step.errorBlock.language));
    }
    else if (step.resultBlock) {
        lines.push('**Result**');
        lines.push(formatToolUseCodeBlock(clipText(step.resultBlock.content, TOOL_USE_OUTPUT_MAX_CHARS), step.resultBlock.language));
    }
    if (lines.length === 0)
        return undefined;
    return (0, markdown_style_1.optimizeMarkdownStyle)(lines.join('\n'), 1);
}
/**
 * Clip a text to `maxChars`, appending a marker so the reader knows it was
 * shortened. `maxChars <= 0` removes the text entirely.
 */
function clipText(text, maxChars) {
    if (typeof text !== 'string' || !text)
        return text;
    if (!Number.isFinite(maxChars))
        return text;
    if (maxChars <= 0)
        return undefined;
    if (text.length <= maxChars)
        return text;
    return `${text.slice(0, maxChars)}\n\n…(truncated, ${text.length - maxChars} more chars)`;
}
function formatToolUseStepStatus(status) {
    switch (status) {
        case 'running':
            return { label: 'Running', color: 'turquoise' };
        case 'error':
            return { label: 'Failed', color: 'red' };
        case 'success':
        default:
            return { label: 'Succeeded', color: 'green' };
    }
}
function formatToolUseCodeBlock(content, language) {
    const normalized = content.replace(/\r\n/g, '\n').trim();
    const fence = '`'.repeat(Math.max(3, longestBacktickRun(normalized) + 1));
    return `${fence}${language}\n${normalized}\n${fence}`;
}
function longestBacktickRun(value) {
    const matches = value.match(/`+/g) ?? [];
    return matches.reduce((max, run) => Math.max(max, run.length), 0);
}
function escapeToolUseMarkdownText(value) {
    return value.replace(/\\/g, '\\\\').replace(/([`*_{}[\]<>])/g, '\\$1');
}
