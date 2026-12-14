"use strict";
/**
 * Remember the last prompt a user typed in each conversation.
 *
 * The retry button on an error card resends that prompt. Keeping it in memory is
 * enough: a Gateway restart only costs the ability to retry older cards, and the
 * button falls back to a generic "retry the previous request" message then.
 *
 * Bounded so a long-running Gateway cannot grow this without limit.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.setLastPrompt = setLastPrompt;
exports.getLastPrompt = getLastPrompt;
exports.clearLastPrompt = clearLastPrompt;
const MAX_ENTRIES = 500;
const prompts = new Map();
function setLastPrompt(key, text) {
    if (!key || typeof text !== 'string')
        return;
    const trimmed = text.trim();
    if (!trimmed)
        return;
    // Re-insert so the newest key sits last, then drop the oldest overflow.
    prompts.delete(key);
    prompts.set(key, trimmed);
    while (prompts.size > MAX_ENTRIES) {
        const oldest = prompts.keys().next();
        if (oldest.done)
            break;
        prompts.delete(oldest.value);
    }
}
function getLastPrompt(key) {
    return key ? prompts.get(key) : undefined;
}
function clearLastPrompt(key) {
    if (key)
        prompts.delete(key);
}
