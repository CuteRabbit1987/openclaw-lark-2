import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const notice = require("../../src/card/background-tool-notice.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const controllerMod = require("../../src/card/streaming-card-controller.js");

/**
 * Exec-completion wakes run without a streaming card, so their plain-text
 * tool notices ("Exec", "Yield") would each become a message. They are
 * cancelled in `reply_payload_sending`; everything else passes.
 */

const SESSION = "agent:agent-coder:feishu:direct:ou_x";
const CFG = { channels: { feishu: {} } };
const ev = (over: Record<string, unknown> = {}) => ({
  kind: "tool",
  channel: "feishu",
  sessionKey: SESSION,
  payload: { text: "Exec" },
  ...over,
});

describe("background tool notices", () => {
  let active: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    active = vi.spyOn(controllerMod, "hasActiveStreamingCard").mockReturnValue(false);
  });
  afterEach(() => vi.restoreAllMocks());

  it("hides a plain-text tool notice when no streaming card is active", () => {
    expect(notice.shouldHideBackgroundToolNotice(ev(), {}, CFG)).toBe(true);
    expect(notice.shouldHideBackgroundToolNotice(ev({ payload: { text: "Yield" } }), {}, CFG)).toBe(true);
  });

  it("keeps tool notices of a turn with an active streaming card", () => {
    active.mockReturnValue(true);
    expect(notice.shouldHideBackgroundToolNotice(ev(), {}, CFG)).toBe(false);
  });

  it("keeps block and final payloads", () => {
    expect(notice.shouldHideBackgroundToolNotice(ev({ kind: "block", payload: { text: "三家都完成" } }), {}, CFG)).toBe(false);
    expect(notice.shouldHideBackgroundToolNotice(ev({ kind: "final", payload: { text: "完成" } }), {}, CFG)).toBe(false);
  });

  it("keeps tool results with media, structure, or errors", () => {
    const keep = [
      { text: "图", mediaUrl: "https://x/a.png" },
      { text: "图", mediaUrls: ["https://x/a.png"] },
      { text: "审批", channelData: { execApproval: { id: "1" } } },
      { text: "审批", presentation: { blocks: [] } },
      { text: "按钮", interactive: { buttons: [] } },
      { text: "失败", isError: true },
      { text: "" },
      {},
    ];
    for (const payload of keep) {
      expect(notice.shouldHideBackgroundToolNotice(ev({ payload }), {}, CFG)).toBe(false);
    }
  });

  it("only acts on the feishu channel and needs a session key", () => {
    expect(notice.shouldHideBackgroundToolNotice(ev({ channel: "telegram" }), {}, CFG)).toBe(false);
    expect(notice.shouldHideBackgroundToolNotice(ev({ sessionKey: undefined }), {}, CFG)).toBe(false);
    expect(notice.shouldHideBackgroundToolNotice(ev({ channel: undefined, sessionKey: undefined }), { channelId: "feishu", sessionKey: SESSION }, CFG)).toBe(true);
  });

  it("can be switched off", () => {
    const off = { channels: { feishu: { hideBackgroundToolNotices: false } } };
    expect(notice.shouldHideBackgroundToolNotice(ev(), {}, off)).toBe(false);
    expect(notice.isHideBackgroundToolNoticesEnabled(undefined)).toBe(true);
  });

  it("never throws on malformed input", () => {
    active.mockImplementation(() => {
      throw new Error("boom");
    });
    expect(notice.shouldHideBackgroundToolNotice(ev(), {}, CFG)).toBe(false);
    expect(notice.shouldHideBackgroundToolNotice(undefined, undefined, undefined)).toBe(false);
  });
});

describe("plugin hook wiring", () => {
  it("registers reply_payload_sending and cancels a background notice", async () => {
    vi.spyOn(controllerMod, "hasActiveStreamingCard").mockReturnValue(false);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const plugin = require("../../index.js");
    const entry = plugin.default ?? plugin;
    const handlers: Record<string, Function> = {};
    const api: any = new Proxy(
      {
        config: CFG,
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        on: (name: string, fn: Function) => {
          handlers[name] = fn;
        },
      },
      {
        get(target: any, prop) {
          if (prop in target) return target[prop];
          return () => undefined;
        },
      },
    );
    try {
      await entry.register?.(api);
    } catch {
      // other registrations may need a fuller host; only the hook matters here
    }
    const hook = handlers["reply_payload_sending"];
    expect(typeof hook).toBe("function");
    expect(hook(ev(), {})).toEqual({ cancel: true, reason: "feishu-background-tool-notice" });
    expect(hook(ev({ kind: "final" }), {})).toBeUndefined();
    vi.restoreAllMocks();
  });
});
