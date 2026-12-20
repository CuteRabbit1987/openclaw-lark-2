import { afterEach, describe, expect, it, vi } from "vitest";

const quota = require("../../src/core/quota.js");

describe("magpie codex quota", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("matches only codex models served by magpie", () => {
    expect(quota.isMagpieCodexModel("magpie", "codex/gpt-6-luna")).toBe(true);
    expect(quota.isMagpieCodexModel("MAGPIE", " CODEX/gpt-6-luna ")).toBe(true);
    expect(quota.isMagpieCodexModel("magpie", "kiro/gpt-6-luna")).toBe(false);
    expect(quota.isMagpieCodexModel("openai", "codex/gpt-6-luna")).toBe(false);
  });

  it("maps 5-hour and weekly windows to the shared footer quota shape", async () => {
    const fiveAt = "2026-12-18T17:12:47+08:00";
    const weekAt = "2026-12-25T12:12:47+08:00";
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          {
            provider: "codex",
            windows: [
              { name: "5 hours", remaining: 4.6, resetsAt: fiveAt },
              { name: "7 days", remaining: 8.2, resetsAt: weekAt },
              { name: "Image generation", remaining: 100 },
            ],
          },
          { provider: "kiro", windows: [{ name: "Credits", remaining: 0 }] },
        ],
      }),
    })));

    const result = await quota.fetchMagpieCodexQuota({
      cfg: { models: { providers: { magpie: { apiKey: "local-test-key", baseUrl: "http://127.0.0.1:3425/v1" } } } },
    });

    expect(result).toEqual({
      fiveHour: 4.6,
      weekly: 8.2,
      fiveHourResetsAt: Date.parse(fiveAt),
      weeklyResetsAt: Date.parse(weekAt),
    });
  });

  it("clamps percentages and omits malformed reset times", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [{
          provider: "codex",
          windows: [
            { name: "5 hours", remaining: 120, resetsAt: "not-a-date" },
            { name: "7 days", remaining: -2, resetsAt: "2026-12-25T12:12:47Z" },
          ],
        }],
      }),
    })));

    const result = await quota.fetchMagpieCodexQuota({
      cfg: { models: { providers: { magpie: { apiKey: "local-test-key-2", baseUrl: "http://127.0.0.1:3425/v1" } } } },
    });

    expect(result).toEqual({
      fiveHour: 100,
      weekly: 0,
      fiveHourResetsAt: undefined,
      weeklyResetsAt: Date.parse("2026-12-25T12:12:47Z"),
    });
  });
});
