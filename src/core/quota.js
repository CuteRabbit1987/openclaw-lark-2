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
exports.isMinimaxProvider = isMinimaxProvider;
exports.fetchMinimaxQuota = fetchMinimaxQuota;
exports.isOpenDesignProvider = isOpenDesignProvider;
exports.fetchOpenDesignQuota = fetchOpenDesignQuota;
exports.isMagpieKiroModel = isMagpieKiroModel;
exports.fetchMagpieKiroQuota = fetchMagpieKiroQuota;
exports.isMagpieCodexModel = isMagpieCodexModel;
exports.fetchMagpieCodexQuota = fetchMagpieCodexQuota;
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
/** Provider ids that share the same MiniMax quota surface. */
const MINIMAX_PROVIDER_IDS = ['minimax', 'minimax-cn', 'minimax-portal', 'minimax-portal-cn'];
/** OpenDesign exposes plan windows through its console API, not the model API. */
const OPEN_DESIGN_PROVIDER_IDS = ['open-design'];
/**
 * Where the console session lives. The billing endpoint authenticates with the
 * browser session cookie, so it is captured once from a signed-in browser and
 * kept in a 0600 file the gateway user can read.
 */
const OPEN_DESIGN_QUOTA_FILE = process.env.OPEN_DESIGN_QUOTA_FILE || '/etc/open-design/quota.json';
const REQUEST_TIMEOUT_MS = 3000;
const cache = new Map();
function isMinimaxProvider(provider) {
    return typeof provider === 'string' && MINIMAX_PROVIDER_IDS.includes(provider.trim().toLowerCase());
}
function isOpenDesignProvider(provider) {
    return typeof provider === 'string' && OPEN_DESIGN_PROVIDER_IDS.includes(provider.trim().toLowerCase());
}
/** Magpie's kiro models all sit under the `kiro/` prefix (e.g. kiro/claude-opus-5.5). */
function isMagpieKiroModel(provider, model) {
    if (typeof provider !== 'string' || provider.trim().toLowerCase() !== 'magpie')
        return false;
    return typeof model === 'string' && model.trim().toLowerCase().startsWith('kiro/');
}
/** Magpie's ChatGPT subscription models use the `codex/` model prefix. */
function isMagpieCodexModel(provider, model) {
    if (typeof provider !== 'string' || provider.trim().toLowerCase() !== 'magpie')
        return false;
    return typeof model === 'string' && model.trim().toLowerCase().startsWith('codex/');
}
/**
 * Fetch Kiro's remaining credits through magpie's quota endpoint.
 *
 * Kiro reports three pools (plan credits, re:Invent bonus, trial). Their
 * percentages are rounded to whole credits for the footer. Cached for `ttlMs`;
 * anything unexpected returns `undefined` and the segment is omitted.
 */
async function fetchMagpieKiroQuota(params) {
    const ttlMs = typeof params?.ttlMs === 'number' && params.ttlMs > 0 ? params.ttlMs : 60000;
    const cacheKey = 'magpie:kiro';
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < ttlMs)
        return hit.value;
    const providerCfg = params?.cfg?.models?.providers?.magpie;
    if (!providerCfg)
        return undefined;
    const key = resolveProviderKey(providerCfg.apiKey);
    if (!key)
        return undefined;
    const url = `${resolveOrigin(providerCfg.baseUrl)}/v1/magpie/quotas`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
        const res = await fetch(url, {
            method: 'GET',
            headers: { accept: 'application/json', authorization: `Bearer ${key}` },
            signal: controller.signal,
        });
        if (!res.ok) {
            cache.set(cacheKey, { at: Date.now(), value: undefined });
            return undefined;
        }
        const payload = await res.json();
        const rows = Array.isArray(payload?.data) ? payload.data : [];
        const kiro = rows.find((r) => r && r.provider === 'kiro');
        if (!kiro)
            return undefined;
        const windows = Array.isArray(kiro.windows) ? kiro.windows : [];
        const remainingOf = (win) => {
            if (!win)
                return undefined;
            if (typeof win.runsOut === 'number' && Number.isFinite(win.runsOut))
                return win.runsOut;
            const pct = Number(win.remaining);
            const limit = Number(win.limit);
            if (Number.isFinite(pct) && Number.isFinite(limit) && limit > 0)
                return (pct / 100) * limit;
            return undefined;
        };
        const creditsWin = windows.find((w) => /^credits$/i.test(String(w?.name ?? '').trim()));
        const bonusWin = windows.find((w) => /bonus/i.test(String(w?.name ?? '')));
        const trialWin = windows.find((w) => /trial/i.test(String(w?.name ?? '')));
        const credits = remainingOf(creditsWin);
        const bonus = remainingOf(bonusWin);
        const trial = remainingOf(trialWin);
        if (credits === undefined && bonus === undefined && trial === undefined)
            return undefined;
        const value = {
            kiro: {
                credits: credits !== undefined ? Math.round(credits) : undefined,
                bonus: bonus !== undefined ? Math.round(bonus) : undefined,
                trial: trial !== undefined ? Math.round(trial) : undefined,
            },
        };
        cache.set(cacheKey, { at: Date.now(), value });
        return value;
    }
    catch {
        return undefined;
    }
    finally {
        clearTimeout(timer);
    }
}
/**
 * Fetch the ChatGPT subscription's 5-hour and 7-day remaining percentages
 * through magpie's quota endpoint; output is normalized to OpenDesign's shape.
 */
async function fetchMagpieCodexQuota(params) {
    const ttlMs = typeof params?.ttlMs === 'number' && params.ttlMs > 0 ? params.ttlMs : 60000;
    const providerCfg = params?.cfg?.models?.providers?.magpie;
    if (!providerCfg)
        return undefined;
    const key = resolveProviderKey(providerCfg.apiKey);
    if (!key)
        return undefined;
    const cacheKey = `magpie:codex:${key.slice(-8)}`;
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < ttlMs)
        return hit.value;
    const url = `${resolveOrigin(providerCfg.baseUrl)}/v1/magpie/quotas`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
        const res = await fetch(url, {
            method: 'GET',
            headers: { accept: 'application/json', authorization: `Bearer ${key}` },
            signal: controller.signal,
        });
        if (!res.ok) {
            cache.set(cacheKey, { at: Date.now(), value: undefined });
            return undefined;
        }
        const payload = await res.json();
        const rows = Array.isArray(payload?.data) ? payload.data : [];
        const codex = rows.find((r) => r && String(r.provider).toLowerCase() === 'codex');
        const windows = Array.isArray(codex?.windows) ? codex.windows : [];
        const fiveWin = windows.find((w) => /^5 hours?$/i.test(String(w?.name ?? '').trim()));
        const weekWin = windows.find((w) => /^(7 days?|1 week)$/i.test(String(w?.name ?? '').trim()));
        const percentage = (win) => {
            const value = Number(win?.remaining);
            return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : undefined;
        };
        const resetAt = (win) => {
            const value = Date.parse(String(win?.resetsAt ?? ''));
            return Number.isFinite(value) ? value : undefined;
        };
        const fiveHour = percentage(fiveWin);
        const weekly = percentage(weekWin);
        const value = fiveHour === undefined && weekly === undefined
            ? undefined
            : { fiveHour, weekly, fiveHourResetsAt: resetAt(fiveWin), weeklyResetsAt: resetAt(weekWin) };
        cache.set(cacheKey, { at: Date.now(), value });
        return value;
    }
    catch {
        return undefined;
    }
    finally {
        clearTimeout(timer);
    }
}
/**
 * Fetch OpenDesign's plan quota, cached for `ttlMs`.
 *
 * The console reports rolling 5-hour and 7-day credit windows; both are turned
 * into a remaining percentage so the footer reads the same for every provider.
 * Anything unexpected returns `undefined` and the segment is simply omitted.
 */
async function fetchOpenDesignQuota(params) {
    const ttlMs = typeof params?.ttlMs === 'number' && params.ttlMs > 0 ? params.ttlMs : 60000;
    const cacheKey = 'open-design:plan';
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < ttlMs)
        return hit.value;
    let session;
    try {
        session = JSON.parse(require('node:fs').readFileSync(OPEN_DESIGN_QUOTA_FILE, 'utf8'));
    }
    catch {
        return undefined;
    }
    const workspaceId = typeof session?.workspaceId === 'string' ? session.workspaceId.trim() : '';
    const cookie = typeof session?.cookie === 'string' ? session.cookie.trim() : '';
    if (!workspaceId || !cookie)
        return undefined;
    const url = `https://amr-api.open-design.ai/api/v1/workspaces/${encodeURIComponent(workspaceId)}/billing/snapshot`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
        const res = await fetch(url, {
            method: 'GET',
            headers: {
                accept: 'application/json',
                cookie,
                'x-vela-workspace-id': workspaceId,
            },
            signal: controller.signal,
        });
        if (!res.ok) {
            // A 401 means the stored session expired: keep it, but do not hammer.
            cache.set(cacheKey, { at: Date.now(), value: undefined });
            return undefined;
        }
        const payload = await res.json();
        const windows = Array.isArray(payload?.designPlanWindows) ? payload.designPlanWindows : [];
        let fiveHour;
        let weekly;
        let fiveHourResetsAt;
        let weeklyResetsAt;
        for (const win of windows) {
            const remaining = Number(win?.remainingCredits);
            const limit = Number(win?.limitCredits);
            if (!Number.isFinite(remaining) || !Number.isFinite(limit) || limit <= 0)
                continue;
            const percent = Math.max(0, Math.min(100, (remaining / limit) * 100));
            const resetsAt = Date.parse(win?.resetsAt);
            if (win.kind === '5h') {
                fiveHour = percent;
                fiveHourResetsAt = Number.isFinite(resetsAt) ? resetsAt : undefined;
            }
            else if (win.kind === '7d') {
                weekly = percent;
                weeklyResetsAt = Number.isFinite(resetsAt) ? resetsAt : undefined;
            }
        }
        const value = fiveHour === undefined && weekly === undefined
            ? undefined
            : { fiveHour, weekly, fiveHourResetsAt, weeklyResetsAt };
        cache.set(cacheKey, { at: Date.now(), value });
        return value;
    }
    catch {
        return undefined;
    }
    finally {
        clearTimeout(timer);
    }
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
        const fiveHourResetsAt = typeof entry.end_time === 'number' ? entry.end_time : undefined;
        const weeklyResetsAt = typeof entry.weekly_end_time === 'number' ? entry.weekly_end_time : undefined;
        const value = fiveHour === undefined && weekly === undefined
            ? undefined
            : { fiveHour, weekly, fiveHourResetsAt, weeklyResetsAt };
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
