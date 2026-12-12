import { describe, it, expect, vi, beforeEach } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { normalizeFeishuNativeMessageId } = require("../../src/core/targets.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const deliver = require("../../src/messaging/outbound/deliver.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { feishuOutbound } = require("../../src/messaging/outbound/outbound.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { feishuPlugin } = require("../../src/channel/plugin.js");

/**
 * OpenClaw internal turns (exec completion, cron) carry an event UUID as the
 * current message ID. Feishu rejects it as a reply anchor (99992354), so only
 * native `om_` IDs may become reply targets.
 */

const UUID = "08e088fd-2530-4d0e-b1c3-1a6ac884b1fe";
const OM = "om_x100b7ee10e9db8a4c39293f1f73ff66";

describe("normalizeFeishuNativeMessageId", () => {
  it("keeps om_ ids and drops everything else", () => {
    expect(normalizeFeishuNativeMessageId(OM)).toBe(OM);
    expect(normalizeFeishuNativeMessageId(`  ${OM}  `)).toBe(OM);
    expect(normalizeFeishuNativeMessageId(UUID)).toBeUndefined();
    expect(normalizeFeishuNativeMessageId(`${UUID}:readmission-1`)).toBeUndefined();
    expect(normalizeFeishuNativeMessageId("")).toBeUndefined();
    expect(normalizeFeishuNativeMessageId(null)).toBeUndefined();
    expect(normalizeFeishuNativeMessageId(undefined)).toBeUndefined();
    expect(normalizeFeishuNativeMessageId(12345)).toBeUndefined();
  });
});

describe("threading adapter", () => {
  const threading = feishuPlugin.threading;

  it("drops a non-native current message id from the tool context", () => {
    const ctx = threading.buildToolContext({
      context: { To: "user:ou_x", CurrentMessageId: UUID },
      hasRepliedRef: { value: false },
    });
    expect(ctx.currentMessageId).toBeUndefined();
    const ok = threading.buildToolContext({
      context: { To: "user:ou_x", CurrentMessageId: OM },
      hasRepliedRef: { value: false },
    });
    expect(ok.currentMessageId).toBe(OM);
  });

  it("resolveReplyTransport returns null for a non-native reply target", () => {
    expect(threading.resolveReplyTransport({ cfg: {}, replyToId: UUID })).toEqual({ replyToId: null, threadId: null });
    expect(threading.resolveReplyTransport({ cfg: {}, replyToId: OM, threadId: "t1" })).toEqual({
      replyToId: OM,
      threadId: "t1",
    });
    expect(threading.resolveReplyTransport({ cfg: {} })).toEqual({ replyToId: null, threadId: null });
  });
});

describe("outbound sendText", () => {
  let captured: any[];
  beforeEach(() => {
    vi.restoreAllMocks();
    captured = [];
    vi.spyOn(deliver, "sendTextLark").mockImplementation(async (p: any) => {
      captured.push(p);
      return { messageId: "om_new", chatId: "oc_1" };
    });
  });

  it("sends a new message instead of replying to an event UUID", async () => {
    await feishuOutbound.sendText({ cfg: {}, to: "user:ou_x", text: "hi", replyToId: UUID });
    expect(captured).toHaveLength(1);
    expect(captured[0].replyToMessageId).toBeUndefined();
  });

  it("still replies to a native om_ message", async () => {
    await feishuOutbound.sendText({ cfg: {}, to: "user:ou_x", text: "hi", replyToId: OM });
    expect(captured[0].replyToMessageId).toBe(OM);
  });
});

describe("message tool send", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { feishuMessageActions } = require("../../src/messaging/outbound/actions.js");
  let captured: any[];
  beforeEach(() => {
    vi.restoreAllMocks();
    captured = [];
    vi.spyOn(deliver, "sendTextLark").mockImplementation(async (p: any) => {
      captured.push(p);
      return { messageId: "om_new", chatId: "oc_1" };
    });
  });
  const send = (params: Record<string, unknown>, toolContext: Record<string, unknown> = {}) =>
    feishuMessageActions.handleAction({ action: "send", params: { to: "user:ou_x", message: "hi", ...params }, cfg: {}, toolContext });

  it("ignores an event UUID passed as replyTo", async () => {
    await send({ replyTo: UUID });
    expect(captured[0].replyToMessageId).toBeUndefined();
  });

  it("ignores an event UUID inherited from a thread context", async () => {
    await send({}, { currentChannelId: "user:ou_x", currentThreadTs: "t1", currentMessageId: UUID });
    expect(captured[0].replyToMessageId).toBeUndefined();
  });

  it("keeps a native om_ replyTo", async () => {
    await send({ replyTo: OM });
    expect(captured[0].replyToMessageId).toBe(OM);
  });
});
