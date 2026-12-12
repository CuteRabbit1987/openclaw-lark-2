import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cardkit = require("../../src/card/cardkit.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  StreamingCardController,
  ensureStreamingCardForSession,
} = require("../../src/card/streaming-card-controller.js");

/**
 * A message-tool send during a streaming turn must wait until the turn's
 * streaming card is posted; otherwise the card lands between the chunks of
 * that send.
 */

const FOOTER_OFF = { status: false, elapsed: false, tokens: false, cache: false, context: false, model: false };

let seq = 0;
function makeController(opts: { activityOnly?: boolean } = {}) {
  const sessionKey = `agent:main:feishu:direct:ou_order_${(seq += 1)}`;
  const controller = new StreamingCardController({
    cfg: {},
    agentId: "main",
    sessionKey,
    accountId: "default",
    chatId: "oc_x",
    replyToMessageId: "om_in",
    replyInThread: false,
    toolUseDisplay: { showToolUse: false },
    resolvedFooter: FOOTER_OFF,
    activityOnly: opts.activityOnly ?? false,
  });
  return { controller, sessionKey };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ensureStreamingCardForSession", () => {
  it("posts the streaming card before returning", async () => {
    const events: string[] = [];
    vi.spyOn(cardkit, "createCardEntity").mockImplementation(async () => {
      events.push("create");
      await new Promise((r) => setTimeout(r, 20));
      return "card_1";
    });
    vi.spyOn(cardkit, "sendCardByCardId").mockImplementation(async () => {
      events.push("send-card");
      return { messageId: "om_card", chatId: "oc_x" };
    });
    const { controller, sessionKey } = makeController();
    await ensureStreamingCardForSession(sessionKey);
    events.push("tool-send");
    expect(events).toEqual(["create", "send-card", "tool-send"]);
    expect(controller.cardMessageId).toBe("om_card");
  });

  it("returns immediately when the card already exists", async () => {
    const create = vi.spyOn(cardkit, "createCardEntity");
    const { controller, sessionKey } = makeController();
    controller.cardKit.cardMessageId = "om_card";
    await ensureStreamingCardForSession(sessionKey);
    expect(create).not.toHaveBeenCalled();
  });

  it("does nothing for unknown sessions and activity-only cards", async () => {
    const create = vi.spyOn(cardkit, "createCardEntity");
    await ensureStreamingCardForSession("agent:main:feishu:direct:nobody");
    await ensureStreamingCardForSession(undefined);
    const { sessionKey } = makeController({ activityOnly: true });
    await ensureStreamingCardForSession(sessionKey);
    expect(create).not.toHaveBeenCalled();
  });

  it("gives up after 5 seconds instead of blocking the tool", async () => {
    vi.useFakeTimers();
    vi.spyOn(cardkit, "createCardEntity").mockImplementation(() => new Promise(() => {}));
    const { sessionKey } = makeController();
    let done = false;
    const p = ensureStreamingCardForSession(sessionKey).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(4_900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await p;
    expect(done).toBe(true);
  });

  it("never throws when card creation fails", async () => {
    vi.spyOn(cardkit, "createCardEntity").mockRejectedValue(new Error("boom"));
    // IM fallback also fails.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const send = require("../../src/messaging/outbound/send.js");
    vi.spyOn(send, "sendCardFeishu").mockRejectedValue(new Error("boom2"));
    const { sessionKey } = makeController();
    await expect(ensureStreamingCardForSession(sessionKey)).resolves.toBeUndefined();
  });

  it("forgets the controller once the turn has finished", async () => {
    vi.spyOn(cardkit, "setCardStreamingMode").mockResolvedValue(undefined);
    vi.spyOn(cardkit, "updateCardKitCard").mockResolvedValue(undefined);
    const create = vi.spyOn(cardkit, "createCardEntity");
    const { controller, sessionKey } = makeController();
    controller.cardKit.cardMessageId = "om_card";
    controller.cardKit.cardKitCardId = "c1";
    controller.cardKit.originalCardKitCardId = "c1";
    controller.phase = "streaming";
    controller.text.completedText = "done";
    controller.markFullyComplete();
    vi.spyOn(controller.imageResolver, "resolveImagesAwait").mockImplementation(async (t: string) => t);
    await controller.onIdle();
    // A later send in the same session (new turn not started yet) must not
    // try to create a card on the finished controller.
    controller.cardKit.cardMessageId = null;
    await ensureStreamingCardForSession(sessionKey);
    expect(create).not.toHaveBeenCalled();
  });
});
