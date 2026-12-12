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
        if (!isPlainTextPayload(event?.payload))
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
