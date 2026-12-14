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
};

/** One turn = three model calls; only the sums belong in the footer. */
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
};

describe("footer runtime segments", () => {
  it("reports the whole turn, with only fresh input behind ↑", () => {
    const { detailZh, primaryZh } = formatFooterRuntimeSegments({
      footer: FOOTER,
      metrics: TURN_METRICS,
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    // ↑ is the turn's fresh input (1034); the cached 134k lives in the cache
    // segment instead of inflating the arrow.
    expect(detailZh).toEqual([
      "入 1.0k 出 1.2k",
      "缓存 134k/135k (99.2%)",
      "上下文 135k/512k (26.5%)",
      "¥0.029",
    ]);
    expect(primaryZh[0]).toBe("3 次调用");
    expect(primaryZh).toContain("minimax/deepseek-flash");
  });

  it("stays quiet when the reply simply completed", () => {
    const { primaryZh } = formatFooterRuntimeSegments({
      footer: FOOTER,
      metrics: TURN_METRICS,
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    expect(primaryZh.some((part: string) => part.includes("已完成"))).toBe(false);
  });

  it("prefixes the status only for error and abort", () => {
    const errored = formatFooterRuntimeSegments({
      footer: FOOTER,
      metrics: TURN_METRICS,
      elapsedMs: 900,
      isError: true,
      isAborted: false,
    });
    expect(errored.primaryZh[0]).toBe("⚠ 出错");

    const aborted = formatFooterRuntimeSegments({
      footer: FOOTER,
      metrics: TURN_METRICS,
      elapsedMs: 900,
      isError: false,
      isAborted: true,
    });
    expect(aborted.primaryZh[0]).toBe("⏹ 已停止");
  });

  it("mentions cache writes only when the turn wrote cache", () => {
    const { detailZh } = formatFooterRuntimeSegments({
      footer: FOOTER,
      metrics: { ...TURN_METRICS, cacheWrite: 3200 },
      elapsedMs: 1000,
      isError: false,
      isAborted: false,
    });
    // 134016 / (134016 + 3200 + 1034) = 96.9% — the write shows up as a lower rate.
    expect(detailZh.some((part: string) => part.includes("缓存 134k/138k (96.9%)"))).toBe(true);
  });

  it("switches the cost back to USD when asked", () => {
    const { detailZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, costCurrency: "USD" },
      metrics: TURN_METRICS,
      elapsedMs: 1000,
      isError: false,
      isAborted: false,
    });
    expect(detailZh).toContain("$0.0041");
  });

  it("honours the per-item switches", () => {
    const { detailZh, primaryZh } = formatFooterRuntimeSegments({
      footer: { ...FOOTER, tokens: false, cache: false, context: false, cost: false, model: false, provider: false, elapsed: false },
      metrics: TURN_METRICS,
      elapsedMs: 12300,
      isError: false,
      isAborted: false,
    });
    expect(detailZh).toEqual([]);
    expect(primaryZh).toEqual([]);
  });
});
