import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cardkit = require("../../src/card/cardkit.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const builder = require("../../src/card/builder.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const trace = require("../../src/card/tool-use-trace-store.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { StreamingCardController } = require("../../src/card/streaming-card-controller.js");

/**
 * The streaming card must keep its tool-use panel live for the whole turn:
 * - after answer text has started streaming (previously the panel froze),
 * - when a tool finishes (core only reports tool starts),
 * - without dropping updates inside the throttle window,
 * - without racing the answer stream for CardKit sequence numbers.
 */

const FOOTER_OFF = {
  status: false,
  elapsed: false,
  tokens: false,
  cache: false,
  context: false,
  model: false,
};

let keySeq = 0;

type Call = { api: string; sequence: number; args: Record<string, unknown> };

function setup() {
  const sessionKey = `agent:main:feishu:direct:ou_panel_${(keySeq += 1)}`;
  trace.startToolUseTraceRun(sessionKey);
  const calls: Call[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const record = (api: string) => async (args: Record<string, unknown>) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    calls.push({ api, sequence: args.sequence as number, args });
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight -= 1;
  };
  vi.spyOn(cardkit, "streamCardContent").mockImplementation(record("content"));
  vi.spyOn(cardkit, "updateCardKitElement").mockImplementation(record("element"));
  vi.spyOn(cardkit, "updateCardKitCard").mockImplementation(record("card"));
  vi.spyOn(cardkit, "setCardStreamingMode").mockResolvedValue(undefined);

  const controller = new StreamingCardController({
    cfg: {},
    agentId: "main",
    sessionKey,
    accountId: "default",
    chatId: "ou_x",
    replyToMessageId: "om_in",
    replyInThread: false,
    toolUseDisplay: { showToolUse: true, showToolResultDetails: true, showFullPaths: false },
    resolvedFooter: FOOTER_OFF,
    activityOnly: false,
  });
  // Simulate a CardKit card that is already streaming.
  controller.cardKit.cardMessageId = "om_card";
  controller.cardKit.cardKitCardId = "c1";
  controller.cardKit.originalCardKitCardId = "c1";
  controller.cardKit.cardKitSequence = 1;
  controller.phase = "streaming";
  controller.flush.setCardMessageReady(true);
  return { controller, sessionKey, calls, maxInFlight: () => maxInFlight };
}

async function settle(ms = 50) {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("tool-use trace store", () => {
  it("merges the hook start and the core start of the same call", () => {
    const k = "agent:main:feishu:direct:ou_dedup";
    trace.startToolUseTraceRun(k);
    trace.recordToolUseStart({ sessionKey: k, toolName: "exec", toolParams: { command: "ls" }, toolCallId: "c1", runId: "r1" });
    trace.recordToolUseStart({ sessionKey: k, toolName: "exec", toolParams: { command: "ls" }, toolCallId: "c1" });
    trace.recordToolUseEnd({ sessionKey: k, toolName: "exec", toolParams: { command: "ls" }, toolCallId: "c1", runId: "r1", result: "ok" });
    expect(trace.getToolUseTraceSteps(k).map((s: { status: string }) => s.status)).toEqual(["success"]);
  });

  it("keeps concurrent calls with different call ids apart", () => {
    const k = "agent:main:feishu:direct:ou_concurrent";
    trace.startToolUseTraceRun(k);
    trace.recordToolUseStart({ sessionKey: k, toolName: "exec", toolParams: { command: "ls" }, toolCallId: "c1" });
    trace.recordToolUseStart({ sessionKey: k, toolName: "exec", toolParams: { command: "ls" }, toolCallId: "c2" });
    expect(trace.getToolUseTraceSteps(k)).toHaveLength(2);
  });

  it("marks a result with an explicit failure status as failed", () => {
    const k = "agent:main:feishu:direct:ou_failed";
    trace.startToolUseTraceRun(k);
    trace.recordToolUseStart({ sessionKey: k, toolName: "exec", toolParams: { command: "false" }, toolCallId: "c1" });
    trace.recordToolUseEnd({
      sessionKey: k,
      toolName: "exec",
      toolParams: { command: "false" },
      toolCallId: "c1",
      result: { details: { status: "failed", exitCode: 1 } },
    });
    expect(trace.getToolUseTraceSteps(k)[0].status).toBe("error");
  });

  it("notifies subscribers on start and end, and stops after unsubscribe", () => {
    const k = "agent:main:feishu:direct:ou_notify";
    trace.startToolUseTraceRun(k);
    const listener = vi.fn();
    const unsubscribe = trace.subscribeToolUseTrace(k, listener);
    trace.recordToolUseStart({ sessionKey: k, toolName: "exec", toolParams: { command: "ls" }, toolCallId: "c1" });
    trace.recordToolUseEnd({ sessionKey: k, toolName: "exec", toolParams: { command: "ls" }, toolCallId: "c1", result: "ok" });
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    trace.recordToolUseStart({ sessionKey: k, toolName: "exec", toolParams: { command: "pwd" }, toolCallId: "c2" });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("streaming card tool-use panel refresh", () => {
  it("redraws the full card before any answer text, as before", async () => {
    const { controller, calls } = setup();
    await controller.onToolStart({ name: "exec", phase: "start", args: { command: "ls" }, toolCallId: "c1" });
    await settle();
    const card = calls.find((c) => c.api === "card");
    expect(card).toBeDefined();
    const elements = (card!.args.card as { body: { elements: Record<string, unknown>[] } }).body.elements;
    expect(elements[0].element_id).toBe(builder.TOOL_USE_PANEL_ELEMENT_ID);
    // Collapsed during streaming too; only a manual click expands it.
    expect(elements[0].expanded).toBe(false);
    expect(calls.some((c) => c.api === "element")).toBe(false);
  });

  it("keeps updating only the panel element after answer text is visible", async () => {
    const { controller, calls } = setup();
    await controller.onPartialReply({ text: "我先查一下。" });
    await settle(400);
    expect(calls.filter((c) => c.api === "content")).toHaveLength(1);

    await controller.onToolStart({ name: "exec", phase: "start", args: { command: "ls" }, toolCallId: "c1" });
    await settle();
    const element = calls.find((c) => c.api === "element");
    expect(element).toBeDefined();
    expect(element!.args.elementId).toBe(builder.TOOL_USE_PANEL_ELEMENT_ID);
    const panel = element!.args.element as Record<string, unknown>;
    expect(panel.element_id).toBe(builder.TOOL_USE_PANEL_ELEMENT_ID);
    expect(panel.expanded).toBe(false);
    // The answer must not be resent or blanked by a full-card update.
    expect(calls.filter((c) => c.api === "card")).toHaveLength(0);
    expect(calls.filter((c) => c.api === "content")).toHaveLength(1);
  });

  it("refreshes when a tool finishes (after_tool_call path)", async () => {
    const { controller, sessionKey, calls } = setup();
    await controller.onPartialReply({ text: "我先查一下。" });
    await settle(400);
    await controller.onToolStart({ name: "exec", phase: "start", args: { command: "ls" }, toolCallId: "c1" });
    await settle();
    const before = calls.filter((c) => c.api === "element").length;

    // Only the plugin hook reports completion; core sends no callback.
    trace.recordToolUseEnd({ sessionKey, toolName: "exec", toolParams: { command: "ls" }, toolCallId: "c1", result: "a.txt" });
    await settle(2000);
    const elements = calls.filter((c) => c.api === "element");
    expect(elements.length).toBe(before + 1);
    expect(JSON.stringify(elements[elements.length - 1].args.element)).toContain("Succeeded");
  });

  it("does not drop a change that arrives inside the throttle window", async () => {
    const { controller, sessionKey, calls } = setup();
    await controller.onPartialReply({ text: "我先查一下。" });
    await settle(400);
    await controller.onToolStart({ name: "exec", phase: "start", args: { command: "ls" }, toolCallId: "c1" });
    await settle();
    await controller.onToolStart({ name: "exec", phase: "start", args: { command: "pwd" }, toolCallId: "c2" });
    await settle();
    // Second start is inside the 1.5s window: no immediate redraw ...
    expect(calls.filter((c) => c.api === "element")).toHaveLength(1);
    // ... but a trailing redraw shows both steps.
    await settle(1600);
    const elements = calls.filter((c) => c.api === "element");
    expect(elements).toHaveLength(2);
    const last = JSON.stringify(elements[1].args.element);
    expect(last).toContain("ls");
    expect(last).toContain("pwd");
    void sessionKey;
  });

  it("serialises panel and answer updates with strictly increasing sequences", async () => {
    const { controller, sessionKey, calls, maxInFlight } = setup();
    await controller.onPartialReply({ text: "第一段" });
    for (let i = 0; i < 5; i += 1) {
      void controller.onPartialReply({ text: `第一段${"字".repeat(i + 1)}` });
      trace.recordToolUseStart({ sessionKey, toolName: "exec", toolParams: { command: `cmd${i}` }, toolCallId: `c${i}` });
      await settle(800);
    }
    await settle(3000);
    expect(calls.some((c) => c.api === "element")).toBe(true);
    expect(calls.some((c) => c.api === "content")).toBe(true);
    const sequences = calls.map((c) => c.sequence);
    for (let i = 1; i < sequences.length; i += 1) {
      expect(sequences[i]).toBeGreaterThan(sequences[i - 1]);
    }
    expect(maxInFlight()).toBe(1);
  });

  it("falls back to full-card updates carrying the answer when element updates are rejected", async () => {
    const { controller, calls } = setup();
    vi.spyOn(cardkit, "updateCardKitElement").mockRejectedValue(
      Object.assign(new Error("cardkit cardElement.update FAILED: code=300309"), { code: 300309 }),
    );
    await controller.onPartialReply({ text: "我先查一下。" });
    await settle(400);
    await controller.onToolStart({ name: "exec", phase: "start", args: { command: "ls" }, toolCallId: "c1" });
    await settle();
    const card = calls.find((c) => c.api === "card");
    expect(card).toBeDefined();
    const elements = (card!.args.card as { body: { elements: Record<string, unknown>[] } }).body.elements;
    const streaming = elements.find((e) => e.element_id === builder.STREAMING_ELEMENT_ID);
    expect(streaming!.content).toContain("我先查一下");
    expect(elements[0].expanded).toBe(false);

    // Later redraws go straight to full-card updates.
    await controller.onToolStart({ name: "exec", phase: "start", args: { command: "pwd" }, toolCallId: "c2" });
    await settle(1600);
    expect(cardkit.updateCardKitElement).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.api === "card")).toHaveLength(2);
  });

  it("stops listening once the card reaches a terminal phase", { timeout: 5000 }, async () => {
    const { controller, sessionKey, calls } = setup();
    await controller.onPartialReply({ text: "答案" });
    await settle(400);
    controller.markFullyComplete();
    // onIdle waits up to 15s for images; resolve immediately under fake timers.
    vi.spyOn(controller.imageResolver, "resolveImagesAwait").mockImplementation(async (t: string) => t);
    // The mocked CardKit calls wait on (fake) timers, so advance them while onIdle runs.
    const idle = controller.onIdle();
    await settle(100);
    await idle;
    const count = calls.length;
    trace.startToolUseTraceRun(sessionKey);
    trace.recordToolUseStart({ sessionKey, toolName: "exec", toolParams: { command: "late" }, toolCallId: "late" });
    await settle(2000);
    expect(calls.length).toBe(count);
  });
});
