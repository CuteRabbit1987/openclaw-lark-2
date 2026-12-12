"use strict";
/**
 * SPDX-License-Identifier: MIT
 *
 * Message format for plugin-sent text (agent `message` sends, host-pushed
 * outbound text, system command replies): an interactive Markdown card
 * (default) or Feishu rich-text `post`.
 *
 * `channels.feishu.messageFormat` (or per account) accepts:
 *   - `"card"` → Markdown card (default), for direct chats without @-mentions only.
 *     Group chats and text carrying `<at>` stay `post` so bot-to-bot
 *     mentions keep working (cards have limited @ support).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.CARD_MAX_TABLES = exports.CARD_MAX_BYTES = void 0;
exports.resolveMessageFormat = resolveMessageFormat;
exports.hasMention = hasMention;
exports.isDirectTargetByPrefix = isDirectTargetByPrefix;
exports.resolveIsDirectChat = resolveIsDirectChat;
exports.shouldSendAsCard = shouldSendAsCard;
exports.buildTextCard = buildTextCard;
exports.cardContentBytes = cardContentBytes;
exports.splitTextForCards = splitTextForCards;
exports.isCardFallbackError = isCardFallbackError;
const accounts_1 = require("../../core/accounts.js");
const chat_info_cache_1 = require("../../core/chat-info-cache.js");
const api_error_1 = require("../../core/api-error.js");
const card_error_1 = require("../../card/card-error.js");
const post_chunking_1 = require("./post-chunking.js");
/** Serialized card budget, below Feishu's 30 KB request limit (230025). */
exports.CARD_MAX_BYTES = 28 * 1024;
/** Tables per card; Feishu rejects 4+ (230099/11310, measured 2026-03). */
exports.CARD_MAX_TABLES = card_error_1.FEISHU_CARD_TABLE_LIMIT;
/** Feishu codes meaning "this card cannot be sent as is" — retry the chunk as `post`. */
const CARD_FALLBACK_CODES = new Set([
    230025, // message content too long
    230099, // card content failed (incl. 11310 table/element limit)
    300305, // too many components
    200860, // card JSON too large
]);
/** Resolve the effective format from the merged (account over global) Feishu config. */
function resolveMessageFormat(feishuCfg) {
    // Default is `card`; only an explicit `post` keeps rich text. Group chats
    // and @-mention messages still go out as post (see shouldSendAsCard).
    return feishuCfg?.messageFormat === 'post' ? 'post' : 'card';
}
/** True when the (mention-normalised) text @-mentions anyone. */
function hasMention(text) {
    return /<at\b/i.test(text ?? '');
}
/**
 * Classify a target by its prefix: `true` = a person (direct chat),
 * `false` = not a person, `undefined` = a chat id that needs a lookup.
 */
function isDirectTargetByPrefix(to) {
    const raw = typeof to === 'string' ? to.trim() : '';
    const lowered = raw.toLowerCase();
    if (!raw)
        return false;
    if (/^(user|dm|open_id):/.test(lowered))
        return true;
    if (/^(chat|group|channel):/.test(lowered))
        return undefined;
    if (raw.startsWith('ou_') || raw.startsWith('on_'))
        return true;
    if (raw.startsWith('oc_'))
        return undefined;
    return false;
}
function stripChatPrefix(to) {
    return to.trim().replace(/^(chat|group|channel):/i, '');
}
/**
 * Whether `to` is a direct (p2p) chat. Chat ids use the shared chat-info
 * cache (1h TTL); a failed lookup counts as a group so we fall back to `post`.
 * `knownChatType` (from the inbound event) short-circuits the lookup.
 */
async function resolveIsDirectChat(params) {
    const { cfg, to, accountId, knownChatType } = params;
    if (knownChatType === 'p2p')
        return true;
    if (knownChatType)
        return false;
    const byPrefix = isDirectTargetByPrefix(to);
    if (byPrefix !== undefined)
        return byPrefix;
    try {
        const info = await (0, chat_info_cache_1.getChatInfo)({ cfg, chatId: stripChatPrefix(to), accountId });
        return info?.chatMode === 'p2p';
    }
    catch {
        return false;
    }
}
/**
 * Decide card vs post for one text send. Card only when the account opts in,
 * the target is a direct chat and the final text carries no @-mention.
 */
async function shouldSendAsCard(params) {
    const { cfg, to, accountId, text, knownChatType } = params;
    if (!text?.trim() || hasMention(text))
        return false;
    let account;
    try {
        account = (0, accounts_1.getLarkAccount)(cfg, accountId ?? undefined);
    }
    catch {
        return false;
    }
    if (resolveMessageFormat(account?.config) !== 'card')
        return false;
    return resolveIsDirectChat({ cfg, to, accountId: account?.accountId ?? accountId, knownChatType });
}
/** Markdown card (schema 2.0, one markdown element) for already-prepared text. */
function buildTextCard(text) {
    return {
        schema: '2.0',
        config: { wide_screen_mode: true },
        body: { elements: [{ tag: 'markdown', content: text }] },
    };
}
/** Byte size of the `content` field sent for a card (what Feishu measures). */
function cardContentBytes(text) {
    return Buffer.byteLength(JSON.stringify(buildTextCard(text)), 'utf8');
}
/**
 * Split text into card-sized chunks: Markdown-aware, each chunk's serialized
 * card under CARD_MAX_BYTES and holding at most CARD_MAX_TABLES tables.
 * Returns `{ text, fitsCard }`; `fitsCard: false` marks a chunk that must go
 * out as `post` (e.g. one table too large for a card).
 */
function splitTextForCards(text) {
    if (!text)
        return [];
    const sized = (0, post_chunking_1.chunkFeishuMarkdownByEnvelope)({
        text,
        limit: text.length,
        mode: 'newline',
        contentBytes: (chunk) => cardContentBytes(chunk) + (30 * 1024 - exports.CARD_MAX_BYTES),
    });
    const out = [];
    for (const chunk of sized) {
        for (const part of splitByTables(chunk, exports.CARD_MAX_TABLES)) {
            out.push({ text: part, fitsCard: cardContentBytes(part) <= exports.CARD_MAX_BYTES });
        }
    }
    return out;
}
/** Cut a chunk between tables so no part holds more than `maxTables`. */
function splitByTables(text, maxTables) {
    const tables = (0, card_error_1.findMarkdownTablesOutsideCodeBlocks)(text);
    if (tables.length <= maxTables)
        return [text];
    const parts = [];
    let start = 0;
    for (let i = maxTables; i < tables.length; i += maxTables) {
        // Cut right after the last table that still fits, so text leading into
        // the next table (e.g. its heading) moves with it.
        const prev = tables[i - 1];
        const cut = prev.index + prev.length;
        const part = text.slice(start, cut).replace(/^\s+/, '').replace(/\s+$/, '');
        if (part)
            parts.push(part);
        start = cut;
    }
    const rest = text.slice(start).replace(/^\s+/, '');
    if (rest.trim())
        parts.push(rest);
    return parts;
}
/** True when a card send failed because of its content — resend as `post`. */
function isCardFallbackError(err) {
    const code = (0, api_error_1.extractLarkApiCode)(err);
    return code !== undefined && CARD_FALLBACK_CODES.has(code);
}
