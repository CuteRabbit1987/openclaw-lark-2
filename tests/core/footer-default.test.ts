import { describe, it, expect } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DEFAULT_FOOTER_CONFIG, resolveFooterConfig } = require("../../src/core/footer-config.js");

const ALL_ON = { status: true, elapsed: true, tokens: true, cache: true, context: true, model: true, provider: true, cost: true, costCurrency: "CNY", costRate: 7.0, thinking: true, quota: true, quotaTtlMs: 60000, peak: true, latency: true, speed: true };

describe("footer defaults", () => {
  it("shows every footer item by default", () => {
    expect(DEFAULT_FOOTER_CONFIG).toEqual(ALL_ON);
    expect(resolveFooterConfig(undefined)).toEqual(ALL_ON);
    expect(resolveFooterConfig({})).toEqual(ALL_ON);
  });

  it("lets config hide individual items", () => {
    expect(resolveFooterConfig({ tokens: false, provider: false })).toEqual({ ...ALL_ON, tokens: false, provider: false });
  });
});
