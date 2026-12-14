import { describe, it, expect } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { formatFooterRuntimeSegments } = require("../../src/card/builder.js");

const FOOTER = {
  status: true,
  elapsed: true,
  tokens: true,
  cache: true,
  context: true,
  model: true,
  provider: true,
  cost: true,
  costCurrency: "CNY",
  costRate: 7.0,
  thinking: true,
  quota: true,
  quotaTtlMs: 60000,
  peak: true,
  latency: true,
  speed: true,
};

/** One turn = three model calls; the sums describe the turn. */
const TURN_METRICS = {
  inputTokens: 1034,
  outputTokens: 1200,
  cacheRead: 134016,
  cacheWrite: 0,
  calls: 3,
  contextUsed: 135499,
  contextTokens: 512000,
  costTotal: 0.004123,
  model: "deepseek-flash",
  provider: "minimax",
  thinkingSupported: true,
  thinkingLevel: "medium",
  quota: { fiveHour: 72, weekly: 90 },
};

const render = (metrics: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
  formatFooterRuntimeSegments({
    footer: FOOTER,
    metrics,
    elapsedMs: 12300,
    isError: false,
    isAborted: false,
    ...overrides,
  });

describe("footer runtime segments", () => {
  it("lays the turn out across four lines", () => {
    // Peak markers are covered separately; switch them off to pin the layout.
    const { primaryZh, detailZh, modelZh, ambientZh } = render(TURN_METRICS, {
      footer: { ...FOOTER, peak: false },
    });
    expect(primaryZh).toEqual(["3 次调用", "耗时 12.3s", "¥0.029"]);
    // ↑ only carries fresh input: the cached 134k is spelled out separately.
    expect(detailZh).toEqual([
      "入 1.0k 出 1.2k",
      "缓存 134k/135k (99.2%)",
      "上下文 135k/512k (26.5%)",
    ]);
    expect(modelZh).toEqual([
      "minimax/deepseek-flash",
      "思考 medium",
    ]);
    expect(ambientZh).toEqual(["套餐剩余 5h 72% / 周 90%"]);
  });

  it("stays quiet when the reply simply completed", () => {
    const { primaryZh } = render(TURN_METRICS);
    expect(primaryZh.some((part: string) => part.includes("完成"))).toBe(false);
  });

  it("prefixes the status only for error and abort", () => {
    expect(render(TURN_METRICS, { isError: true }).primaryZh[0]).toBe("⚠ 出错");
    expect(render(TURN_METRICS, { isAborted: true }).primaryZh[0]).toBe("⏹ 已停止");
  });

  it("reads thinking support from the model, not the provider", () => {
    const unsupported = render({
      ...TURN_METRICS,
      provider: "deepseek",
      model: "deepseek-flash",
      thinkingSupported: false,
      thinkingLevel: "off",
      quota: undefined,
    });
    expect(unsupported.modelZh).toEqual(["deepseek/deepseek-flash", "思考 false"]);

    const supported = render({ ...TURN_METRICS, provider: "magpie", model: "kiro/claude-opus-5.5", thinkingLevel: "high", quota: undefined });
    expect(supported.modelZh).toEqual(["magpie/kiro/claude-opus-5.5", "思考 high"]);
  });

  it("omits the quota segment when the lookup produced nothing", () => {
    const { modelZh } = render({ ...TURN_METRICS, quota: undefined });
    expect(modelZh).toEqual(["minimax/deepseek-flash", "思考 medium"]);
  });

  it("shows whichever quota window the provider reported", () => {
    const weeklyOnly = render({ ...TURN_METRICS, quota: { weekly: 90 } });
    expect(weeklyOnly.ambientZh[0]).toBe("套餐剩余 周 90%");
  });

  it("mentions cache writes only when the turn wrote cache", () => {
    const { detailZh } = render({ ...TURN_METRICS, cacheWrite: 3200 });
    expect(detailZh.some((part: string) => part.includes("缓存 134k/138k (96.9%)"))).toBe(true);
  });

  it("switches the cost back to USD when asked", () => {
    const { primaryZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, costCurrency: "USD" },
      metrics: TURN_METRICS,
      elapsedMs: 1000,
      isError: false,
      isAborted: false,
    });
    expect(primaryZh).toContain("$0.0041");
  });

  it("honours the per-item switches", () => {
    const { primaryZh, detailZh, modelZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, tokens: false, cache: false, context: false, cost: false, model: false, provider: false, elapsed: false, thinking: false, quota: false, peak: false, latency: false, speed: false },
      metrics: TURN_METRICS,
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    expect(primaryZh).toEqual([]);
    expect(detailZh).toEqual([]);
    expect(modelZh).toEqual([]);
  });
});

describe("footer peak marker", () => {
  it("sits on the fourth line, after the plan quota", () => {
    const { primaryZh, ambientZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, peak: true },
      metrics: { ...TURN_METRICS, provider: "minimax", quota: { fiveHour: 92, weekly: 85 } },
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    expect(primaryZh.some((part: string) => part.includes("DeepSeek"))).toBe(false);
    expect(ambientZh[0]).toMatch(/^\u5957\u9910\u5269\u4f59 /);
    expect(ambientZh[1]).toMatch(/^DeepSeek (\u5cf0|\u8c37) \/ Ollama (\u5cf0|\u8c37)$/);
  });

  it("can be switched off", () => {
    const { ambientZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, peak: false },
      metrics: TURN_METRICS,
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    expect(ambientZh.some((part: string) => part.includes("DeepSeek"))).toBe(false);
  });
});

describe("footer metrics gate", () => {
  // The controller only fetches metrics when this predicate holds, so a footer
  // that shows cost or thinking must also trigger the lookup.
  it("keeps fetching when only cost, thinking or quota are on", async () => {
    const { StreamingCardController } = require("../../src/card/streaming-card-controller.js");
    const deps = {
      cfg: {},
      agentId: "main",
      sessionKey: "s",
      chatId: "c",
      resolvedFooter: {
        status: true, elapsed: true, tokens: false, cache: false, context: false,
        model: false, provider: false, cost: true,
        thinking: true, quota: true, peak: true, quotaTtlMs: 60000,
      },
    };
    const controller = Object.create(StreamingCardController.prototype);
    controller.deps = deps;
    expect(controller.needsFooterMetrics()).toBe(true);

    controller.deps = { ...deps, resolvedFooter: { ...deps.resolvedFooter, cost: false, thinking: false, quota: false } };
    expect(controller.needsFooterMetrics()).toBe(false);
  });
});

describe("footer peak marker without a price", () => {
  it("still shows the window when the provider recorded no cost", () => {
    const { primaryZh, ambientZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, peak: true },
      metrics: { ...TURN_METRICS, provider: "open-design", model: "deepseek-v4.1-flash", costTotal: undefined },
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    expect(primaryZh.some((part: string) => part.startsWith("\u00a5"))).toBe(false);
    expect(ambientZh.some((part: string) => /^DeepSeek (\u5cf0|\u8c37) \/ Ollama (\u5cf0|\u8c37)$/.test(part))).toBe(true);
  });
});

describe("footer latency and speed", () => {
  it("closes the first line, after the cost", () => {
    const { primaryZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, peak: true },
      metrics: { ...TURN_METRICS, latencyMs: 3520, tokensPerSec: 120.4 },
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    expect(primaryZh[primaryZh.length - 1]).toBe("\u5ef6\u65f6 3.5s \u00b7 \u901f\u7387 120 /s");
  });

  it("can be switched off item by item", () => {
    const { primaryZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, speed: false },
      metrics: { ...TURN_METRICS, latencyMs: 3520, tokensPerSec: 120.4 },
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    expect(primaryZh[primaryZh.length - 1]).toBe("\u5ef6\u65f6 3.5s");
  });

  it("stays away from a failed turn with no stream", () => {
    const { primaryZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER },
      metrics: { ...TURN_METRICS, latencyMs: undefined, tokensPerSec: undefined },
      elapsedMs: 12300,
      isError: true,
      isAborted: false,
    });
    expect(primaryZh.some((part: string) => part.includes("\u5ef6\u65f6"))).toBe(false);
  });
});
