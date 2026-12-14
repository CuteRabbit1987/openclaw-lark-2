import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cardkit = require("../../src/card/cardkit.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { StreamingCardController, EMPTY_REPLY_ERROR_TEXT, decideTurnFailure } = require("../../src/card/streaming-card-controller.js");

/**
 * A turn whose model call died finishes with no text at all: core writes the
 * error to the transcript but never forwards it to the channel, so the card used
 * to say "Done." with nothing to act on. It must render as a failure with retry.
 */

const ALL_FALSE_FOOTER = {
  status: false,
  elapsed: false,
  tokens: false,
  cache: false,
  context: false,
  model: false,
};

function makeController() {
  const controller = new StreamingCardController({
    cfg: {},
    agentId: "main",
    sessionKey: "agent:main:feishu:direct:ou_x",
    accountId: "default",
    chatId: "ou_x",
    replyToMessageId: "om_in",
    replyInThread: false,
    toolUseDisplay: { showToolUse: false },
    resolvedFooter: ALL_FALSE_FOOTER,
    activityOnly: false,
  });
  controller.cardKit.cardMessageId = "om_card";
  controller.cardKit.originalCardKitCardId = "c1";
  controller.cardKit.cardKitSequence = 10;
  controller.phase = "streaming";
  controller.markFullyComplete();
  // Never touch the real transcript database from a unit test.
  controller.getLastModelError = async () => undefined;
  return controller;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(cardkit, "setCardStreamingMode").mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("empty reply handling", () => {
  it("renders an error card with a retry button", async () => {
    const update = vi.spyOn(cardkit, "updateCardKitCard").mockResolvedValue(undefined);
    const controller = makeController();

    await controller.onIdle();

    const card = update.mock.calls[0]?.[0]?.card;
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("retry_turn");
    expect(serialized).toContain("模型没有返回任何内容");
    expect(EMPTY_REPLY_ERROR_TEXT).toContain("重试");
  });

  it("shows the provider's own error when the transcript has it", async () => {
    const update = vi.spyOn(cardkit, "updateCardKitCard").mockResolvedValue(undefined);
    const controller = makeController();
    controller.getLastModelError = async () => ({
      code: "403",
      type: "permission_error",
      message: "403 Your OpenCode Go subscription ended.",
    });

    await controller.onIdle();

    const serialized = JSON.stringify(update.mock.calls[0]?.[0]?.card);
    expect(serialized).toContain("OpenCode Go subscription ended");
    expect(serialized).toContain("retry_turn");
  });

  it("marks a turn as failed when the transcript recorded an error inside it", async () => {
    const update = vi.spyOn(cardkit, "updateCardKitCard").mockResolvedValue(undefined);
    const controller = makeController();
    // The provider's text arrived as ordinary content: still a failure.
    controller.text.completedText = "403 Your OpenCode Go subscription ended.";
    controller.getLastModelError = async () => ({
      code: "403",
      type: "permission_error",
      message: "403 Your OpenCode Go subscription ended.",
    });

    await controller.onIdle();

    const serialized = JSON.stringify(update.mock.calls[0]?.[0]?.card);
    expect(serialized).toContain("retry_turn");
    expect(serialized).toContain("OpenCode Go subscription ended");
  });

  it("still marks a real answer as a normal card", async () => {
    const update = vi.spyOn(cardkit, "updateCardKitCard").mockResolvedValue(undefined);
    const controller = makeController();
    controller.text.completedText = "这是一段正常回答";

    await controller.onIdle();

    const serialized = JSON.stringify(update.mock.calls[0]?.[0]?.card);
    expect(serialized).not.toContain("retry_turn");
    expect(serialized).toContain("这是一段正常回答");
  });

  it("does not turn an intentional silence into an error", async () => {
    const update = vi.spyOn(cardkit, "updateCardKitCard").mockResolvedValue(undefined);
    const controller = makeController();
    controller.text.accumulatedText = "NO_REPLY";

    await controller.onIdle();

    const serialized = JSON.stringify(update.mock.calls[0]?.[0]?.card ?? {});
    expect(serialized).not.toContain("retry_turn");
  });
});

describe("deciding whether a turn failed", () => {
  const now = 1_800_000_000_000;
  const error = {
    role: "assistant",
    stopReason: "error",
    errorCode: "403",
    errorType: "permission_error",
    errorMessage: "403 subscription ended",
    timestamp: now - 1_000,
  };
  const success = { role: "assistant", stopReason: "end", timestamp: now - 500 };

  it("flags a turn whose last model entry is an error", () => {
    expect(decideTurnFailure([error], { turnStart: now - 5_000, now })).toEqual({
      code: "403",
      type: "permission_error",
      message: "403 subscription ended",
    });
  });

  it("does not flag a turn that recovered after an internal retry", () => {
    // An error earlier in the run followed by a successful call is a normal turn.
    expect(decideTurnFailure([success, error], { turnStart: now - 5_000, now })).toBeUndefined();
  });

  it("ignores an error that happened before this turn", () => {
    expect(decideTurnFailure([error], { turnStart: now - 500, now })).toBeUndefined();
  });

  it("ignores a stale error", () => {
    const old = { ...error, timestamp: now - 3_600_000 };
    expect(decideTurnFailure([old], { turnStart: 0, now, maxAgeMs: 600_000 })).toBeUndefined();
  });
});
