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
  it("lays the turn out across three lines", () => {
    const { primaryZh, detailZh, modelZh } = render(TURN_METRICS);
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
      "套餐剩余 5h 72% / 周 90%",
    ]);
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
    expect(weeklyOnly.modelZh[2]).toBe("套餐剩余 周 90%");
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
      footer: { ...FOOTER, tokens: false, cache: false, context: false, cost: false, model: false, provider: false, elapsed: false, thinking: false, quota: false },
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
  it("appends the vendor marker right after the cost", () => {
    const { primaryZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, peak: true },
      metrics: { ...TURN_METRICS, provider: "deepseek", model: "deepseek-flash" },
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    const costIndex = primaryZh.findIndex((part: string) => part.startsWith("¥"));
    expect(costIndex).toBeGreaterThan(-1);
    expect(primaryZh[costIndex + 1]).toMatch(/^DeepSeek (峰|谷)$/);
  });

  it("stays quiet for providers without time-based pricing", () => {
    const { primaryZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, peak: true },
      metrics: { ...TURN_METRICS, provider: "minimax" },
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    expect(primaryZh.some((part: string) => part.includes("峰") || part.includes("谷"))).toBe(false);
  });

  it("can be switched off", () => {
    const { primaryZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, peak: false },
      metrics: { ...TURN_METRICS, provider: "deepseek", model: "deepseek-flash" },
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    expect(primaryZh.some((part: string) => part.includes("DeepSeek"))).toBe(false);
  });
});
