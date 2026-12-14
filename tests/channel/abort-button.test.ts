import { describe, it, expect, vi, afterEach } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const builder = require("../../src/card/builder.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { handleCardActionEvent } = require("../../src/channel/event-handlers.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { buildQueueKey, registerActiveDispatcher, unregisterActiveDispatcher } = require("../../src/channel/chat-queue.js");

const ACCOUNT = "cli_test";

/** Walk a card and collect every button, whatever container it sits in. */
function collectButtons(node: unknown, out: any[] = []): any[] {
  if (!node || typeof node !== "object") return out;
  const value = node as Record<string, unknown>;
  if (value.tag === "button") out.push(value);
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) child.forEach((entry) => collectButtons(entry, out));
    else if (child && typeof child === "object") collectButtons(child, out);
  }
  return out;
}

describe("stop button on the streaming card", () => {
  it("renders a danger button that calls back with the abort action", () => {
    const card = builder.buildStreamingPreAnswerCard({ text: "正在写", showToolUse: false });
    const buttons = collectButtons(card);
    const stop = buttons.find((b) => String(b.text?.content ?? "").includes("停止生成"));
    expect(stop).toBeTruthy();
    expect(stop.type).toBe("danger");
    // Card 2.0 ignores the 1.x value field, so the click must ride on behaviors.
    expect(stop.behaviors?.[0]?.type).toBe("callback");
    expect(stop.behaviors?.[0]?.value?.action).toBe(builder.ABORT_SESSION_ACTION);
    expect(stop.value).toBeUndefined();
  });

  it("uses the 1.x value field on the legacy streaming card", () => {
    const card = builder.buildCardContent("streaming", { text: "部分内容", showToolUse: false });
    const stop = collectButtons(card).find((b) => String(b.text?.content ?? "").includes("停止生成"));
    expect(stop?.value?.action).toBe(builder.ABORT_SESSION_ACTION);
  });

  it("leaves the finished card without a stop button", () => {
    const card = builder.buildCardContent("complete", {
      text: "完成",
      elapsedMs: 1200,
      footer: { status: false, elapsed: true, tokens: false, cache: false, context: false, model: false },
    });
    const stop = collectButtons(card).find((b) => String(b.text?.content ?? "").includes("停止生成"));
    expect(stop).toBeUndefined();
  });
});

describe("stop button click", () => {
  const chatId = "oc_test_chat";

  afterEach(() => {
    unregisterActiveDispatcher(buildQueueKey(ACCOUNT, chatId));
  });

  it("aborts the running reply and reports success", async () => {
    const abort = vi.fn();
    const abortCard = vi.fn().mockResolvedValue(undefined);
    registerActiveDispatcher(buildQueueKey(ACCOUNT, chatId), abortedDispatcher({ abort, abortCard }));

    const result = await handleCardActionEvent(
      { accountId: ACCOUNT, cfg: {} },
      { action: { value: { action: "abort_session" } }, open_chat_id: chatId },
    );

    expect(abort).toHaveBeenCalledTimes(1);
    expect(abortCard).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ toast: { type: "info", content: "已停止生成" } });
  });

  it("stays calm when nothing is running", async () => {
    const result = await handleCardActionEvent(
      { accountId: ACCOUNT, cfg: {} },
      { action: { value: { action: "abort_session" } }, open_chat_id: chatId },
    );
    expect(result).toEqual({ toast: { type: "info", content: "任务已结束或已停止" } });
  });

  it("does not wait on abortCard to answer the click", async () => {
    let resolveCard: () => void = () => {};
    const abortCard = vi.fn(() => new Promise<void>((resolve) => {
      resolveCard = resolve;
    }));
    registerActiveDispatcher(buildQueueKey(ACCOUNT, chatId), abortedDispatcher({ abort: vi.fn(), abortCard }));

    const result = await handleCardActionEvent(
      { accountId: ACCOUNT, cfg: {} },
      { action: { value: { action: "abort_session" } }, open_chat_id: chatId },
    );
    // The toast comes back immediately; the card finishes repainting in the
    // background, because card.action.trigger has a short response budget.
    expect(result).toEqual({ toast: { type: "info", content: "已停止生成" } });
    resolveCard();
  });
});

function abortedDispatcher(overrides: Record<string, unknown>) {
  return {
    abortController: { abort: overrides.abort },
    abortCard: overrides.abortCard,
  };
}
