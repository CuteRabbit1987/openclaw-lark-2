import { describe, it, expect } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { StreamingCardController } = require("../../src/card/streaming-card-controller.js");

const makeController = () => {
  const controller = Object.create(StreamingCardController.prototype);
  controller.dispatchStartTime = 1_000;
  controller.generation = { segments: [], current: null, nextStart: null, boundary: true };
  return controller;
};

describe("generation stats", () => {
  it("measures the wait to the first token and the speed of the answer", () => {
    const c = makeController();
    // One call: first token 300ms after the turn started.
    c.noteAnswerChunk(10, 1_300);
    c.noteAnswerChunk(50, 1_800);
    c.noteAnswerChunk(120, 2_300);
    const stats = c.computeGenerationStats([{ output: 100, reasoning: 20 }]);
    expect(stats.latencyMs).toBe(300);
    // 80 answer tokens over 1.0s of streaming.
    expect(stats.tokensPerSec).toBeCloseTo(80, 5);
  });

  it("averages the waits and skips tool time between calls", () => {
    const c = makeController();
    c.noteAnswerChunk(10, 1_300);
    c.noteAnswerChunk(120, 2_300);
    // A tool runs for a while, then the second call starts.
    c.generation.nextStart = 9_000;
    c.closeGenerationSegment();
    c.noteAnswerChunk(5, 9_800);
    c.noteAnswerChunk(90, 10_300);
    const stats = c.computeGenerationStats([
      { output: 100, reasoning: 20 },
      { output: 60, reasoning: 0 },
    ]);
    // Waits of 300ms and 800ms; the 6.7s tool gap is not counted as latency.
    expect(stats.latencyMs).toBe(550);
    // (80 + 60) tokens over (1.0s + 0.5s).
    expect(stats.tokensPerSec).toBeCloseTo(93.33, 1);
  });

  it("does not count a tool run as model latency", () => {
    const c = makeController();
    // The turn spent 30s in a tool before the model could answer at all.
    c.generation.lastToolEndAt = 31_000;
    c.generation.nextStart = 31_000;
    c.noteAnswerChunk(50, 31_500);
    c.noteAnswerChunk(500, 32_500);
    const stats = c.computeGenerationStats([{ output: 200, reasoning: 0 }]);
    expect(stats.latencyMs).toBe(500);
    expect(stats.tokensPerSec).toBeCloseTo(200, 5);
  });

  it("drops a call that never streamed text", () => {
    const c = makeController();
    c.noteAnswerChunk(10, 1_300); // single chunk, no window
    const stats = c.computeGenerationStats([{ output: 100, reasoning: 0 }]);
    expect(stats.latencyMs).toBe(300);
    expect(stats.tokensPerSec).toBeUndefined();
  });

  it("gives nothing for a turn with no answer text", () => {
    const c = makeController();
    expect(c.computeGenerationStats([])).toEqual({});
  });
});
