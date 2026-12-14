import { describe, it, expect } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const builder = require("../../src/card/builder.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { handleCardActionEvent } = require("../../src/channel/event-handlers.js");

const ACCOUNT = "cli_test";

/** Collect every button in a card, whatever container it sits in. */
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

const callbackAction = (button: any) => button?.behaviors?.[0]?.value?.action;

const buildComplete = (extra: Record<string, unknown>) =>
  builder.buildCardContent("complete", {
    text: "内容",
    elapsedMs: 900,
    footer: { status: true, elapsed: true, tokens: false, cache: false, context: false, model: false },
    ...extra,
  });

describe("turn action buttons", () => {
  it("offers retry on a failed turn", () => {
    const buttons = collectButtons(buildComplete({ isError: true }));
    const actions = buttons.map(callbackAction);
    expect(actions).toContain(builder.RETRY_TURN_ACTION);
    expect(actions).not.toContain(builder.CONTINUE_TURN_ACTION);
  });

  it("offers continue and discard on an interrupted turn", () => {
    const actions = collectButtons(buildComplete({ isAborted: true })).map(callbackAction);
    expect(actions).toContain(builder.CONTINUE_TURN_ACTION);
    expect(actions).toContain(builder.DISCARD_TURN_ACTION);
    expect(actions).not.toContain(builder.RETRY_TURN_ACTION);
  });

  it("leaves a normal turn alone", () => {
    const actions = collectButtons(buildComplete({})).map(callbackAction);
    expect(actions).not.toContain(builder.RETRY_TURN_ACTION);
    expect(actions).not.toContain(builder.CONTINUE_TURN_ACTION);
    expect(actions).not.toContain(builder.DISCARD_TURN_ACTION);
  });

  it("keeps every button click on behaviors, which is what 2.0 delivers", () => {
    for (const button of collectButtons(buildComplete({ isAborted: true }))) {
      expect(button.behaviors?.[0]?.type).toBe("callback");
      expect(button.value).toBeUndefined();
    }
  });
});

describe("turn action clicks", () => {
  it("replaces the card when the answer is discarded", async () => {
    const result: any = await handleCardActionEvent(
      { accountId: ACCOUNT, cfg: {} },
      { action: { value: { action: "discard_turn" } }, open_chat_id: "oc_x" },
    );
    expect(result.toast).toEqual({ type: "info", content: "已丢弃" });
    expect(result.card?.type).toBe("raw");
    expect(JSON.stringify(result.card.data)).toContain("已丢弃");
  });

  it("refuses to retry without a real sender identity", async () => {
    // A Schema-2 callback may carry only operator.user_id; injecting a message
    // in that state would corrupt session routing, so the handler fails closed.
    const result: any = await handleCardActionEvent(
      { accountId: ACCOUNT, cfg: {} },
      {
        action: { value: { action: "retry_turn" } },
        open_chat_id: "oc_x",
        operator: { user_id: "u_1" },
      },
    );
    expect(result.toast?.type).toBe("error");
  });
});
