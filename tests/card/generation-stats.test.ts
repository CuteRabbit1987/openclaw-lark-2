import { describe, it, expect } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { StreamingCardController } = require("../../src/card/streaming-card-controller.js");

const makeController = () => {
  const controller = Object.create(StreamingCardController.prototype);
  controller.dispatchStartTime = 1_000;
  controller.generation = {
    segments: [],
    current: null,
    nextStart: null,
    boundary: true,
    lastEventAt: null,
  };
  controller.recordGenerationDiagnostics = () => {};
  return controller;
};

describe("generation stats", () => {
  it("counts a thinking token as the call's first response", () => {
    const c = makeController();
    c.noteStreamEvent(undefined, 1_800); // thinking starts at 800ms
    c.noteStreamEvent(40, 2_500);        // answer text follows
    c.noteStreamEvent(300, 4_300);
    const stats = c.computeGenerationStats([{ output: 300, reasoning: 120 }]);
    expect(stats.latencyMs).toBe(800);
    // 300 tokens over 2.5s of thinking plus answering.
    expect(stats.tokensPerSec).toBeCloseTo(120, 5);
  });

  it("stops the clock when the model answers with a tool call", () => {
    const c = makeController();
    // Call 1 answers with a tool call after 400ms; the tool then runs for a while.
    c.noteStreamEvent(undefined, 1_400);
    c.closeGenerationSegment();
    // Call 2 starts once the run shows life again.
    c.generation.lastEventAt = 31_000;
    c.generation.nextStart = 31_000;
    c.noteStreamEvent(20, 31_600);
    c.noteStreamEvent(260, 32_600);
    const stats = c.computeGenerationStats([
      { output: 40, reasoning: 30 },
      { output: 220, reasoning: 60 },
    ]);
    // Waits of 400ms and 600ms; the 30s tool run is nobody's latency.
    expect(stats.latencyMs).toBe(500);
    // The first call answered in one event, so only the second has a window:
    // its 220 tokens over 1.0s.
    expect(stats.tokensPerSec).toBeCloseTo(220, 5);
  });

  it("prefers the transcript's request time over its own anchor", () => {
    const c = makeController();
    c.dispatchStartTime = 1_000;          // queue and context assembly start
    c.noteStreamEvent(undefined, 9_500);  // first sign of life, 8.5s later
    c.closeGenerationSegment();
    c.noteStreamEvent(80, 10_000);
    c.noteStreamEvent(400, 11_000);
    const stats = c.computeGenerationStats([
      { output: 120, reasoning: 30, start: 8_000 },  // the request went out here
      { output: 300, reasoning: 0, start: 9_600 },
    ]);
    // 1.5s and 0.4s from each request, not 8.5s from the channel's own anchor.
    expect(stats.latencyMs).toBeCloseTo(950, 5);
  });

  it("drops a call that produced a single event", () => {
    const c = makeController();
    c.noteStreamEvent(50, 1_300);
    const stats = c.computeGenerationStats([{ output: 100, reasoning: 0 }]);
    expect(stats.latencyMs).toBe(300);
    expect(stats.tokensPerSec).toBeUndefined();
  });

  it("gives nothing for a turn with no stream at all", () => {
    const c = makeController();
    expect(c.computeGenerationStats([])).toEqual({});
  });
});

describe("pairing segments with calls", () => {
  it("matches by time when a call produced no segment", () => {
    const c = makeController();
    c.dispatchStartTime = 1_000;
    c.noteStreamEvent(undefined, 200_000);
    c.noteStreamEvent(300, 202_000);
    c.closeGenerationSegment();
    c.noteStreamEvent(undefined, 260_000);
    c.noteStreamEvent(200, 262_000);
    const stats = c.computeGenerationStats([
      { output: 50, start: 150_000 },  // a call that only asked for a tool
      { output: 80, start: 190_000 },
      { output: 60, start: 240_000 },
      { output: 200, start: 258_000 },
    ]);
    // Waits measured from the 2nd and 4th requests, not from the 1st or 3rd.
    expect(stats.latencyMs).toBe(6_000);
    // 80 tokens over 2.0s plus 200 over 2.0s.
    expect(stats.tokensPerSec).toBeCloseTo(70, 5);
  });

  it("refuses a request stamped long before its own answer", () => {
    const c = makeController();
    c.dispatchStartTime = 1_000;
    c.noteStreamEvent(10, 400_000);
    c.noteStreamEvent(200, 402_000);
    const stats = c.computeGenerationStats([{ output: 100, start: 1_000 }]);
    // 399s of "wait" is a mispairing: no latency is reported rather than a wrong one.
    expect(stats.latencyMs).toBeUndefined();
    expect(stats.tokensPerSec).toBeCloseTo(50, 5);
  });
});

describe("tool calls and segments", () => {
  it("does not open a segment when a call only asks for a tool", () => {
    const c = makeController();
    c.noteStreamEvent(40, 1_500);
    c.noteStreamEvent(300, 2_500);
    c.closeGenerationSegment();          // answered, then called a tool
    c.closeGenerationSegment();          // tool start: nothing new to measure
    const stats = c.computeGenerationStats([
      { output: 200, reasoning: 0, start: 1_200 },
      { output: 90, reasoning: 0, start: 20_000 },
    ]);
    // One segment, one wait: the turn is not diluted by an unmeasureable call.
    expect(stats.latencyMs).toBe(300);
    expect(stats.tokensPerSec).toBeCloseTo(200, 5);
  });
});
