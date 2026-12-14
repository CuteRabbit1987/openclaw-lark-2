"use strict";
/**
 * MiniMax coding-plan quota lookup for the card footer.
 *
 * The Gateway's own usage surface only polls providers that hold an OAuth or
 * coding-plan credential; API-key setups report "no provider usage available".
 * A MiniMax key can still read the plan endpoints, so the footer asks directly
 * and keeps the answer for a minute — one request per minute at most.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.MINIMAX_PROVIDER_IDS = void 0;
exports.isMinimaxProvider = isMinimaxProvider;
exports.fetchMinimaxQuota = fetchMinimaxQuota;
exports.clearQuotaCache = clearQuotaCache;
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
/** Provider ids that share the same MiniMax quota surface. */
exports.MINIMAX_PROVIDER_IDS = ['minimax', 'minimax-cn', 'minimax-portal', 'minimax-portal-cn'];
const REQUEST_TIMEOUT_MS = 3000;
const cache = new Map();
function isMinimaxProvider(provider) {
    return typeof provider === 'string' && exports.MINIMAX_PROVIDER_IDS.includes(provider.trim().toLowerCase());
}
/** Read a managed secret straight from the state store as a last resort. */
function readSecretStore(name) {
    try {
        const { DatabaseSync } = require('node:sqlite');
        const dbPath = (0, node_path_1.join)((0, node_os_1.homedir)(), '.openclaw', 'state', 'openclaw.sqlite');
        const db = new DatabaseSync(dbPath, { readOnly: true });
        try {
            const row = db.prepare('SELECT value FROM secret_store_entries WHERE name = ? AND deleted_at_ms IS NULL ORDER BY updated_at_ms DESC LIMIT 1').get(name);
            return typeof row?.value === 'string' && row.value ? row.value : undefined;
        }
        finally {
            db.close();
        }
    }
    catch {
        return undefined;
    }
}
/**
 * Resolve the API key for a provider config.
 *
 * The live runtime config usually carries the resolved string; a source
 * snapshot still holds the SecretRef marker, which is resolved via the state
 * store, then the environment.
 */
function resolveProviderKey(apiKey) {
    if (typeof apiKey === 'string' && apiKey.trim())
        return apiKey.trim();
    if (apiKey && typeof apiKey === 'object') {
        const id = typeof apiKey.id === 'string' ? apiKey.id : undefined;
        if (id) {
            const stored = readSecretStore(id);
            if (stored)
                return stored;
        }
    }
    const fromEnv = process.env.MINIMAX_API_KEY;
    return typeof fromEnv === 'string' && fromEnv.trim() ? fromEnv.trim() : undefined;
}
/** Derive the API origin from the configured base URL (anthropic-style paths). */
function resolveOrigin(baseUrl) {
    if (typeof baseUrl === 'string' && baseUrl.trim()) {
        try {
            return new URL(baseUrl.trim()).origin;
        }
        catch { /* fall through */ }
    }
    return 'https://api.minimaxi.com';
}
function pickGeneralEntry(payload) {
    const list = Array.isArray(payload?.model_remains) ? payload.model_remains : [];
    const general = list.find((entry) => entry && entry.model_name === 'general');
    if (general)
        return general;
    const withWindows = list.find((entry) => entry
        && (typeof entry.current_interval_remaining_percent === 'number'
            || typeof entry.current_weekly_remaining_percent === 'number'));
    return withWindows ?? list[0];
}
function percentRemaining(entry, remainingField, totalField, usageField) {
    const direct = entry?.[remainingField];
    if (typeof direct === 'number' && Number.isFinite(direct))
        return Math.max(0, Math.min(100, direct));
    const total = entry?.[totalField];
    const used = entry?.[usageField];
    if (typeof total === 'number' && total > 0 && typeof used === 'number') {
        return Math.max(0, Math.min(100, ((total - used) / total) * 100));
    }
    return undefined;
}
/**
 * Fetch the MiniMax plan quota, cached for `ttlMs`.
 *
 * Returns `undefined` for anything unexpected — a missing key, a non-MiniMax
 * provider, a slow or failing endpoint. The footer then simply omits the
 * segment; a reply is never delayed or failed because of this lookup.
 */
async function fetchMinimaxQuota(params) {
    const provider = typeof params?.provider === 'string' ? params.provider.trim().toLowerCase() : '';
    const providers = params?.cfg?.models?.providers ?? {};
    const providerCfg = providers[provider];
    if (!providerCfg)
        return undefined;
    const key = resolveProviderKey(providerCfg.apiKey);
    if (!key)
        return undefined;
    const ttlMs = typeof params?.ttlMs === 'number' && params.ttlMs > 0 ? params.ttlMs : 60000;
    const cacheKey = `${provider}:${key.slice(-8)}`;
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < ttlMs)
        return hit.value;
    const url = `${resolveOrigin(providerCfg.baseUrl)}/v1/token_plan/remains`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
        const res = await fetch(url, {
            method: 'GET',
            headers: { authorization: `Bearer ${key}` },
            signal: controller.signal,
        });
        if (!res.ok) {
            cache.set(cacheKey, { at: Date.now(), value: undefined });
            return undefined;
        }
        const payload = await res.json();
        if (payload?.base_resp?.status_code !== 0 && payload?.base_resp?.status_code !== undefined) {
            cache.set(cacheKey, { at: Date.now(), value: undefined });
            return undefined;
        }
        const entry = pickGeneralEntry(payload);
        if (!entry) {
            cache.set(cacheKey, { at: Date.now(), value: undefined });
            return undefined;
        }
        const fiveHour = percentRemaining(entry, 'current_interval_remaining_percent', 'current_interval_total_count', 'current_interval_usage_count');
        const weekly = percentRemaining(entry, 'current_weekly_remaining_percent', 'current_weekly_total_count', 'current_weekly_usage_count');
        const value = fiveHour === undefined && weekly === undefined
            ? undefined
            : { fiveHour, weekly };
        cache.set(cacheKey, { at: Date.now(), value });
        return value;
    }
    catch {
        // Timeouts and network errors are not cached: the next reply retries.
        return undefined;
    }
    finally {
        clearTimeout(timer);
    }
}
/** Drop cached quota (tests and manual refresh). */
function clearQuotaCache() {
    cache.clear();
}
