import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cardkit = require("../../src/card/cardkit.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const send = require("../../src/messaging/outbound/send.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  StreamingCardController,
  noteMessageToolSend,
  ANSWER_MOVED_NOTICE,
} = require("../../src/card/streaming-card-controller.js");

/**
 * When the message tool sent into the turn's chat, the streaming card ends
 * up above those messages. At turn end the answer moves to new card(s) at the
 * bottom; the streaming card keeps its panel and footer and shows
 * ANSWER_MOVED_NOTICE instead of the answer.
 */

const FOOTER_OFF = { status: false, elapsed: false, tokens: false, cache: false, context: false, model: false };
const toolResult = (details: Record<string, unknown>) => ({
  content: [{ type: "text", text: JSON.stringify(details) }],
  details,
});

let seq = 0;
function makeController(showToolUse = true) {
  const sessionKey = `agent:main:feishu:direct:ou_below_${(seq += 1)}`;
  const deliverFallbackText = vi.fn().mockResolvedValue(undefined);
  const controller = new StreamingCardController({
    cfg: {},
    agentId: "main",
    sessionKey,
    accountId: "default",
    chatId: "oc_chat",
    replyToMessageId: "om_in",
    replyInThread: false,
    toolUseDisplay: { showToolUse },
    resolvedFooter: FOOTER_OFF,
    activityOnly: false,
    deliverFallbackText,
  });
  controller.cardKit.cardMessageId = "om_card";
  controller.cardKit.cardKitCardId = "c1";
  controller.cardKit.originalCardKitCardId = "c1";
  controller.cardKit.cardKitSequence = 5;
  controller.phase = "streaming";
  vi.spyOn(controller.imageResolver, "resolveImagesAwait").mockImplementation(async (t: string) => t);
  return { controller, sessionKey, deliverFallbackText };
}

let order: string[];
let finalCard: any;
let sentCards: any[];

beforeEach(() => {
  vi.restoreAllMocks();
  order = [];
  sentCards = [];
  finalCard = undefined;
  vi.spyOn(cardkit, "setCardStreamingMode").mockResolvedValue(undefined);
  vi.spyOn(cardkit, "updateCardKitCard").mockImplementation(async (args: any) => {
    order.push("update-original");
    finalCard = args.card;
  });
  vi.spyOn(send, "sendCardFeishu").mockImplementation(async (args: any) => {
    order.push("send-answer-card");
    sentCards.push(args);
    return { messageId: `om_ans_${sentCards.length}`, chatId: "oc_chat" };
  });
  vi.spyOn(send, "sendMessageFeishu").mockImplementation(async () => {
    order.push("send-answer-post");
    return { messageId: "om_post", chatId: "oc_chat" };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function markdownContents(card: any): string[] {
  const out: string[] = [];
  const walk = (n: any) => {
    if (Array.isArray(n)) n.forEach(walk);
    else if (n && typeof n === "object") {
      if (n.tag === "markdown" && typeof n.content === "string") out.push(n.content);
      Object.values(n).forEach(walk);
    }
  };
  walk(card);
  return out;
}

async function finish(controller: any, text: string) {
  controller.text.completedText = text;
  controller.text.accumulatedText = text;
  controller.markFullyComplete();
  await controller.onIdle();
}

describe("answer below message-tool sends", () => {
  it("keeps the normal single card when the message tool was not used", async () => {
    const { controller } = makeController();
    await finish(controller, "这是正文");
    expect(order).toEqual(["update-original"]);
    expect(markdownContents(finalCard).some((c) => c.includes("这是正文"))).toBe(true);
  });

  it("moves the answer to a new card at the bottom and leaves the notice", async () => {
    const { controller, sessionKey } = makeController();
    noteMessageToolSend(sessionKey, toolResult({ ok: true, messageId: "om_sent", chatId: "oc_chat" }));
    await finish(controller, "这是正文");
    expect(order).toEqual(["send-answer-card", "update-original"]);
    expect(markdownContents(sentCards[0].card).join("")).toContain("这是正文");
    expect(sentCards[0].to).toBe("oc_chat");
    const contents = markdownContents(finalCard);
    expect(contents.some((c) => c.includes(ANSWER_MOVED_NOTICE))).toBe(true);
    expect(contents.some((c) => c.includes("这是正文"))).toBe(false);
  });

  it("uses the normal body size for the notice (no notation text_size)", async () => {
    const { controller, sessionKey } = makeController();
    noteMessageToolSend(sessionKey, toolResult({ ok: true, messageId: "om_sent", chatId: "oc_chat" }));
    await finish(controller, "这是正文");
    const find = (n: any): any => {
      if (Array.isArray(n)) {
        for (const x of n) {
          const r = find(x);
          if (r) return r;
        }
      } else if (n && typeof n === "object") {
        if (n.tag === "markdown" && n.content === ANSWER_MOVED_NOTICE) return n;
        for (const v of Object.values(n)) {
          const r = find(v);
          if (r) return r;
        }
      }
      return undefined;
    };
    const el = find(finalCard);
    expect(el).toBeDefined();
    expect(el.text_size).toBeUndefined();
  });

  it("also moves the answer when tool use is hidden (verbose off)", async () => {
    const { controller, sessionKey } = makeController(false);
    noteMessageToolSend(sessionKey, toolResult({ ok: true, messageId: "om_sent", chatId: "oc_chat" }));
    await finish(controller, "这是正文");
    expect(order).toEqual(["send-answer-card", "update-original"]);
  });

  it("ignores sends into another chat and failed sends", async () => {
    const { controller, sessionKey } = makeController();
    noteMessageToolSend(sessionKey, toolResult({ ok: true, messageId: "om_x", chatId: "oc_other" }));
    noteMessageToolSend(sessionKey, toolResult({ ok: false }));
    noteMessageToolSend(sessionKey, undefined);
    await finish(controller, "这是正文");
    expect(order).toEqual(["update-original"]);
  });

  it("reads the tool result from its text content when details are absent", async () => {
    const { controller, sessionKey } = makeController();
    noteMessageToolSend(sessionKey, { content: [{ type: "text", text: JSON.stringify({ ok: true, messageId: "om_s", chatId: "oc_chat" }) }] });
    await finish(controller, "这是正文");
    expect(order[0]).toBe("send-answer-card");
  });

  it("keeps the answer in the card when the new card cannot be sent", async () => {
    vi.spyOn(send, "sendCardFeishu").mockRejectedValue(new Error("boom"));
    const { controller, sessionKey } = makeController();
    noteMessageToolSend(sessionKey, toolResult({ ok: true, messageId: "om_sent", chatId: "oc_chat" }));
    await finish(controller, "这是正文");
    const contents = markdownContents(finalCard);
    expect(contents.some((c) => c.includes("这是正文"))).toBe(true);
    expect(contents.some((c) => c.includes(ANSWER_MOVED_NOTICE))).toBe(false);
  });

  it("splits a long answer into several bottom cards in order", async () => {
    const { controller, sessionKey } = makeController();
    noteMessageToolSend(sessionKey, toolResult({ ok: true, messageId: "om_sent", chatId: "oc_chat" }));
    const text = Array.from({ length: 3 }, (_, i) => `## 第${i + 1}节\n\n${"内容".repeat(6000)}`).join("\n\n");
    await finish(controller, text);
    expect(sentCards.length).toBeGreaterThan(1);
    expect(order[order.length - 1]).toBe("update-original");
    const firstSection = markdownContents(sentCards[0].card).join("").match(/第(\d)节/)?.[1];
    expect(firstSection).toBe("1");
  });

  it("does not move a NO_REPLY turn", async () => {
    const { controller, sessionKey } = makeController();
    noteMessageToolSend(sessionKey, toolResult({ ok: true, messageId: "om_sent", chatId: "oc_chat" }));
    controller.text.accumulatedText = "NO_REPLY";
    controller.markFullyComplete();
    await controller.onIdle();
    expect(sentCards).toHaveLength(0);
  });
});
