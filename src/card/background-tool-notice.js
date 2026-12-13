"use strict";
/**
 * Hide plain-text tool notices ("Exec", "Yield", ...) of turns that run
 * without a streaming card.
 *
 * Internal turns such as exec-completion wakes are delivered by OpenClaw
 * through `routeReply`, not through the plugin's reply dispatcher, so no
 * streaming card exists to absorb their verbose tool summaries: every one of
 * them would land as its own message. The `reply_payload_sending` hook
 * cancels those notices instead. Ordinary turns are untouched (they have an
 * active streaming card), and so is anything that must reach the user:
 * media, approvals and other structured tool results.
 *
 * Switch: `channels.feishu.hideBackgroundToolNotices` (default true).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.shouldHideBackgroundToolNotice = shouldHideBackgroundToolNotice;
exports.isHideBackgroundToolNoticesEnabled = isHideBackgroundToolNoticesEnabled;
exports.isPlainTextPayload = isPlainTextPayload;
const streaming_card_controller_1 = require("./streaming-card-controller.js");
/** Default on; only an explicit `false` keeps the notices. */
function isHideBackgroundToolNoticesEnabled(cfg) {
    return cfg?.channels?.feishu?.hideBackgroundToolNotices !== false;
}
/**
 * True for a payload that carries nothing but text: no media, no
 * attachments, no buttons/cards/presentation, no channel data, no location.
 * Exec approvals and ask-user prompts are structured, so they never qualify.
 */
function isPlainTextPayload(payload) {
    if (!payload || typeof payload !== 'object')
        return false;
    if (typeof payload.text !== 'string' || !payload.text.trim())
        return false;
    if (payload.mediaUrl || (Array.isArray(payload.mediaUrls) && payload.mediaUrls.length > 0))
        return false;
    if (Array.isArray(payload.attachments) && payload.attachments.length > 0)
        return false;
    if (payload.presentation || payload.interactive || payload.location)
        return false;
    if (payload.channelData && Object.keys(payload.channelData).length > 0)
        return false;
    if (payload.isError)
        return false;
    return true;
}
/**
 * Card tags that make a payload something the user must act on. A card that
 * carries any of these (approval buttons, ask-user forms, checkers) is never a
 * tool notice, so it must reach the user.
 */
const INTERACTIVE_TAGS = new Set(['button', 'select_static', 'select_person', 'multi_select_static', 'multi_select_person', 'input', 'form', 'checker', 'date_picker', 'overflow', 'table', 'column_set']);
/** Recursively look for an interactive tag in a card payload. */
function hasInteractiveElement(node, depth = 0) {
    if (node == null || typeof node !== 'object' || depth > 12)
        return false;
    if (Array.isArray(node))
        return node.some((item) => hasInteractiveElement(item, depth + 1));
    if (typeof node.tag === 'string' && INTERACTIVE_TAGS.has(node.tag))
        return true;
    for (const key of Object.keys(node)) {
        if (hasInteractiveElement(node[key], depth + 1))
            return true;
    }
    return false;
}
/**
 * True for a payload whose only content is a card, and that card has nothing
 * the user can press. Tool notices are rendered as such cards by the outbound
 * path, so they land as their own message whenever no streaming card exists.
 * Media, errors, locations and every interactive card are excluded.
 */
function isNonInteractiveCardPayload(payload) {
    if (!payload || typeof payload !== 'object')
        return false;
    if (payload.isError)
        return false;
    if (payload.mediaUrl || (Array.isArray(payload.mediaUrls) && payload.mediaUrls.length > 0))
        return false;
    if (Array.isArray(payload.attachments) && payload.attachments.length > 0)
        return false;
    if (payload.location)
        return false;
    const card = payload.presentation?.card
        ?? payload.channelData?.feishu?.nativeCard
        ?? payload.channelData?.feishu?.card
        ?? payload.interactive?.card;
    if (!card || typeof card !== 'object')
        return false;
    if (hasInteractiveElement(card))
        return false;
    // A card built from an explicit tool/problem marker is still something the
    // user has to read; only the plain "what I am doing" notice is hidden.
    return true;
}
/**
 * Decide whether a `reply_payload_sending` event is a background tool notice
 * that should be cancelled. Never throws.
 */
function shouldHideBackgroundToolNotice(event, ctx, cfg) {
    try {
        if (!isHideBackgroundToolNoticesEnabled(cfg))
            return false;
        const channel = event?.channel ?? ctx?.channelId;
        if (channel !== 'feishu')
            return false;
        if (event?.kind !== 'tool')
            return false;
        const payload = event?.payload;
        if (!isPlainTextPayload(payload) && !isNonInteractiveCardPayload(payload))
            return false;
        const sessionKey = event?.sessionKey ?? ctx?.sessionKey;
        if (!sessionKey)
            return false;
        // An active streaming card absorbs tool progress itself (panel).
        if ((0, streaming_card_controller_1.hasActiveStreamingCard)(sessionKey))
            return false;
        return true;
    }
    catch {
        return false;
    }
}
