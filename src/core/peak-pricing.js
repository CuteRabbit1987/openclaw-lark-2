"use strict";
/**
 * Peak / off-peak windows for the DeepSeek family, as published by each seller.
 *
 * A seller only matters when the current model is actually billed at its rates,
 * so the footer marks the vendor that serves the running model (the two windows
 * overlap badly, and a marker for a vendor you are not paying is noise).
 *
 * Times are Beijing time (UTC+8); weekday windows skip the seller's holidays.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.PEAK_VENDORS = void 0;
exports.resolvePeakVendors = resolvePeakVendors;
exports.describePeakState = describePeakState;
const BEIJING_OFFSET_MIN = 480;
/**
 * `windows` are half-open [startMin, endMin) in minutes of the Beijing day.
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
/**
 * Map a provider id to the sellers whose rates it bills at.
 *
 * `deepseek` is DeepSeek's own endpoint; `ollama` (and the `ollama-cloud` alias)
 * resell the same model. A proxy or an unrelated provider returns nothing, and
 * the footer stays quiet.
 */
function resolvePeakVendors(provider) {
    const id = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
    if (!id)
        return [];
    if (id === 'deepseek')
        return [exports.PEAK_VENDORS[0]];
    if (id === 'ollama' || id === 'ollama-cloud' || id === 'ollama_cloud')
        return [exports.PEAK_VENDORS[1]];
    return [];
}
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
    '2027-01-01', '2027-01-02', '2027-01-03',
]);
/** Weekend days turned into working days by 调休; they bill at peak rates. */
const CN_MAKEUP_WORKDAYS = new Set([
    '2026-02-14', '2026-02-15', '2026-02-28',
    '2026-04-26', '2026-05-09',
    '2026-09-19', '2026-10-10',
]);
function isChineseHoliday(dateKey) {
    return CN_HOLIDAYS.has(dateKey);
}
function isChineseMakeupWorkday(dateKey) {
    return CN_MAKEUP_WORKDAYS.has(dateKey);
}
/**
 * Whether `vendor` bills at peak rates right now.
 *
 * Returns `undefined` for a vendor we cannot judge (no rules, no holidays data).
 */
function isPeak(vendor, now) {
    const parts = beijingParts(now);
    const weekend = parts.weekday === 0 || parts.weekday === 6;
    let workingDay;
    let minutes = parts.minutes;
    if (vendor.utcBased) {
        // Ollama publishes UTC windows, but its "weekday" is the calendar day the
        // caller lives in: for a Beijing user Monday 20:00-23:59 and Tuesday
        // 00:00-02:00 are the same shift, and both bill at peak. Reading weekday
        // from UTC would drop that Tuesday-after-midnight tail.
        workingDay = !weekend;
        minutes = (parts.minutes - BEIJING_OFFSET_MIN + 1440) % 1440;
    }
    else {
        workingDay = !weekend;
        if (vendor.skipChineseHolidays) {
            if (isChineseHoliday(parts.dateKey))
                workingDay = false;
            else if (isChineseMakeupWorkday(parts.dateKey))
                workingDay = true;
        }
    }
    if (!workingDay)
        return false;
    return vendor.windows.some(([start, end]) => minutes >= start && minutes < end);
}
/**
 * Peak / off-peak markers for the vendors that bill the running model.
 *
 * Empty when the provider is neither DeepSeek nor Ollama, so nothing is shown
 * for models that have no time-based pricing at all.
 */
function describePeakState(params) {
    const now = params?.now ?? new Date();
    const vendors = resolvePeakVendors(params?.provider);
    if (vendors.length === 0)
        return [];
    return vendors.map((vendor) => {
        const peak = isPeak(vendor, now);
        return { id: vendor.id, label: vendor.label, peak };
    });
}
