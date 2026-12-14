"use strict";
/**
 * Peak / off-peak windows for the DeepSeek family, as published by each seller.
 *
 * Both sellers are always reported so the two windows can be compared at a
 * glance; they barely overlap, and knowing which one is cheap right now is the
 * point. Each vendor states its own time base: DeepSeek publishes Beijing time
 * and observes Chinese holidays, Ollama publishes UTC.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.PEAK_VENDORS = void 0;
exports.describePeakState = describePeakState;
const BEIJING_OFFSET_MIN = 480;
const { join } = require('node:path');
const { homedir } = require('node:os');
const { readFileSync, statSync } = require('node:fs');
/**
 * Optional override file, so a future State Council notice needs no code change:
 *
 *   { "holidays": ["2028-01-01"], "makeupWorkdays": ["2028-01-29"] }
 *
 * Entries are unioned with the built-in table, so the file only has to carry
 * the years the code does not know yet.
 */
const CN_HOLIDAY_OVERRIDE = join(homedir(), '.openclaw', 'cn-holidays.json');
const OVERRIDE_RECHECK_MS = 60000;
let overrideCache = { checkedAt: 0, mtimeMs: -1, holidays: [], workdays: [] };
/**
 * `windows` are half-open [startMin, endMin) in minutes of the vendor's own
 * time base: Beijing day for DeepSeek, UTC day for Ollama.
 *
 * - DeepSeek official: weekday 09:00-12:00 and 14:00-18:00, excluding Chinese
 *   statutory holidays; weekends and holidays are off-peak all day.
 * - Ollama: weekday 12:00-18:00 UTC; weekends off-peak all day.
 */
exports.PEAK_VENDORS = [
    {
        id: 'deepseek',
        label: 'DeepSeek',
        utcBased: false,
        windows: [[540, 720], [840, 1080]],
        skipChineseHolidays: true,
    },
    {
        id: 'ollama',
        label: 'Ollama',
        utcBased: true,
        windows: [[720, 1080]],
        skipChineseHolidays: false,
    },
];
/** Beijing calendar parts for an instant, plus weekday and minutes-of-day. */
function beijingParts(now) {
    const shifted = new Date(now.getTime() + BEIJING_OFFSET_MIN * 60000);
    const weekday = shifted.getUTCDay(); // 0 = Sunday
    const minutes = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
    const dateKey = `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
    return { weekday, minutes, dateKey };
}
/**
 * Chinese statutory holidays (全休日) and make-up workdays that cannot be read
 * off a weekday alone. Date keys are Beijing dates.
 *
 * Kept as an explicit list rather than a lunar calendar: it is small, auditable,
 * and a wrong entry only mislabels one day's footer.
 */
const CN_HOLIDAYS = new Set([
    '2026-01-01', '2026-01-02', '2026-01-03',
    '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20',
    '2026-02-21', '2026-02-22',
    '2026-04-04', '2026-04-05', '2026-04-06',
    '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
    '2026-06-19', '2026-06-20', '2026-06-21',
    '2026-09-25', '2026-09-26', '2026-09-27',
    '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
    '2026-10-06', '2026-10-07', '2026-10-08',
    // 2027, per 国办发明电〔2026〕10 号 (published 2026-11-05).
    '2027-01-01', '2027-01-02', '2027-01-03',
    '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09',
    '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13',
    '2027-04-03', '2027-04-04', '2027-04-05',
    '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05',
    '2027-06-09',
    '2027-09-15',
    '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04', '2027-10-05',
    '2027-10-06', '2027-10-07',
]);
/** Weekend days turned into working days by 调休; they bill at peak rates. */
const CN_MAKEUP_WORKDAYS = new Set([
    '2026-02-14', '2026-02-15', '2026-02-28',
    '2026-04-26', '2026-05-09',
    '2026-09-19', '2026-10-10',
    '2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09',
]);
/**
 * Re-read the override file when it changes. A missing or malformed file simply
 * contributes nothing; the built-in table still answers.
 */
function readOverride() {
    const now = Date.now();
    if (now - overrideCache.checkedAt < OVERRIDE_RECHECK_MS)
        return overrideCache;
    try {
        const mtimeMs = statSync(CN_HOLIDAY_OVERRIDE).mtimeMs;
        if (mtimeMs !== overrideCache.mtimeMs) {
            const raw = JSON.parse(readFileSync(CN_HOLIDAY_OVERRIDE, 'utf8'));
            const pick = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);
            overrideCache = {
                checkedAt: now,
                mtimeMs,
                holidays: pick(raw?.holidays),
                workdays: pick(raw?.makeupWorkdays),
            };
        }
        else {
            overrideCache = { ...overrideCache, checkedAt: now };
        }
    }
    catch {
        overrideCache = { checkedAt: now, mtimeMs: -1, holidays: [], workdays: [] };
    }
    return overrideCache;
}
function isChineseHoliday(dateKey) {
    return CN_HOLIDAYS.has(dateKey) || readOverride().holidays.includes(dateKey);
}
function isChineseMakeupWorkday(dateKey) {
    return CN_MAKEUP_WORKDAYS.has(dateKey) || readOverride().workdays.includes(dateKey);
}
/** Whether `vendor` bills at peak rates right now. */
function isPeak(vendor, now) {
    if (vendor.utcBased) {
        // Ollama publishes its window in UTC, so judge the instant in UTC — no
        // conversion at all. Beijing 20:00-02:00 is the same span seen from +8,
        // not a window that wraps the local midnight.
        const utcWeekday = now.getUTCDay();
        const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
        if (utcWeekday === 0 || utcWeekday === 6)
            return false;
        return vendor.windows.some(([start, end]) => utcMinutes >= start && utcMinutes < end);
    }
    const parts = beijingParts(now);
    let workingDay = parts.weekday !== 0 && parts.weekday !== 6;
    if (vendor.skipChineseHolidays) {
        if (isChineseHoliday(parts.dateKey))
            workingDay = false;
        else if (isChineseMakeupWorkday(parts.dateKey))
            workingDay = true;
    }
    if (!workingDay)
        return false;
    return vendor.windows.some(([start, end]) => parts.minutes >= start && parts.minutes < end);
}
/** Peak / off-peak markers for both sellers, in a fixed order. */
function describePeakState(params) {
    const now = params?.now ?? new Date();
    return exports.PEAK_VENDORS.map((vendor) => {
        const peak = isPeak(vendor, now);
        return { id: vendor.id, label: vendor.label, peak };
    });
}
