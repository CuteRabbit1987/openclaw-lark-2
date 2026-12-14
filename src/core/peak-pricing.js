"use strict";
/**
 * Peak / off-peak windows for the DeepSeek family, as published by each seller.
 *
 * Both sellers are always reported so the two windows can be compared at a
 * glance; they barely overlap, and knowing which one is cheap right now is the
 * point. Each vendor states its own time base: DeepSeek publishes Beijing time
 * and observes Chinese holidays, Ollama publishes UTC.
 *
 * Holiday knowledge comes from the china-holidays skill, so there is one table
 * and one judgement, shared with everything else that needs to know whether a
 * day is a working day.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.PEAK_VENDORS = void 0;
exports.describePeakState = describePeakState;
exports.holidaySource = holidaySource;
const lark_logger_1 = require("./lark-logger.js");
const log = (0, lark_logger_1.larkLogger)('core/peak-pricing');
const BEIJING_OFFSET_MIN = 480;
/** Where the shared holiday judge lives; override for tests or a moved skill. */
const HOLIDAY_LIB = process.env.CHINA_HOLIDAYS_LIB
    || '/opt/sftp/MySkills/china-holidays/lib/holidays.js';
let holidayLib;
let holidayLibError;
function loadHolidayLib() {
    if (holidayLib !== undefined || holidayLibError)
        return holidayLib;
    try {
        holidayLib = require(HOLIDAY_LIB);
    }
    catch (err) {
        holidayLibError = err;
        log.warn('china-holidays skill unavailable, falling back to weekday-only peak rules', {
            path: HOLIDAY_LIB,
            error: String(err),
        });
    }
    return holidayLib;
}
/** `skill` when the shared holiday table is reachable, `none` otherwise. */
function holidaySource() {
    return loadHolidayLib() ? 'skill' : 'none';
}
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
        observesChineseCalendar: true,
    },
    {
        id: 'ollama',
        label: 'Ollama',
        utcBased: true,
        windows: [[720, 1080]],
        observesChineseCalendar: false,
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
 * Is `dateKey` a working day for billing purposes?
 *
 * The skill answers, because a weekday alone cannot: 调休 turns a Saturday into
 * a working day and a holiday turns a Tuesday into a rest day. Without the skill
 * the plain weekday rule is the best available answer.
 */
function isWorkingDay(dateKey, weekday) {
    const lib = loadHolidayLib();
    if (lib) {
        try {
            const kind = lib.dayKind(dateKey);
            return kind === 'workday' || kind === 'makeup-workday';
        }
        catch (err) {
            log.warn('china-holidays dayKind failed, using the weekday rule', {
                dateKey,
                error: String(err),
            });
        }
    }
    return weekday !== 0 && weekday !== 6;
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
    if (!isWorkingDay(parts.dateKey, parts.weekday))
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
