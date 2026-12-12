/** Default on; only an explicit `false` keeps the notices. */
export declare function isHideBackgroundToolNoticesEnabled(cfg: unknown): boolean;
/** True for a payload that carries nothing but text (no media, buttons, cards, channel data). */
export declare function isPlainTextPayload(payload: unknown): boolean;
/** Whether a `reply_payload_sending` event is a background tool notice to cancel. Never throws. */
export declare function shouldHideBackgroundToolNotice(event: unknown, ctx: unknown, cfg: unknown): boolean;
