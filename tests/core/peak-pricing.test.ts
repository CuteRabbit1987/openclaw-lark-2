import { describe, it, expect } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { describePeakState } = require("../../src/core/peak-pricing.js");

const at = (iso: string) => new Date(iso);
const mark = (provider: string, iso: string) => describePeakState({ provider, now: at(iso) });

describe("peak pricing windows", () => {
  it("marks DeepSeek peak during weekday working hours in Beijing time", () => {
    // Monday 10:00 Beijing = 02:00 UTC.
    expect(mark("deepseek", "2026-12-14T02:00:00Z")).toEqual([
      { id: "deepseek", label: "DeepSeek", peak: true },
    ]);
    // Monday 15:00 Beijing.
    expect(mark("deepseek", "2026-12-14T07:00:00Z")[0].peak).toBe(true);
  });

  it("treats the Beijing lunch break and evenings as off-peak", () => {
    expect(mark("deepseek", "2026-12-14T04:30:00Z")[0].peak).toBe(false); // 12:30
    expect(mark("deepseek", "2026-12-14T11:00:00Z")[0].peak).toBe(false); // 19:00
  });

  it("keeps DeepSeek off-peak on weekends and Chinese holidays", () => {
    expect(mark("deepseek", "2026-12-12T03:00:00Z")[0].peak).toBe(false); // Saturday 11:00
    expect(mark("deepseek", "2026-10-02T03:00:00Z")[0].peak).toBe(false); // 国庆 11:00
  });

  it("keeps the after-midnight tail of a weekday evening at peak", () => {
    // Beijing Tuesday 01:00 is the tail of Monday's 20:00-02:00 shift.
    expect(mark("ollama", "2026-12-14T17:00:00Z")[0].peak).toBe(true);
    // Beijing Sunday 00:00 belongs to the weekend, not to Friday's shift.
    expect(mark("ollama", "2026-12-18T16:00:00Z")[0].peak).toBe(false);
  });

  it("bills DeepSeek at peak on a make-up working weekend", () => {
    // 2026-10-10 is a Saturday turned into a working day by 调休.
    expect(mark("deepseek", "2026-10-10T03:00:00Z")[0].peak).toBe(true);
  });

  it("marks Ollama peak on the UTC window, which lands in the Beijing evening", () => {
    // 12:00 UTC = 20:00 Beijing.
    expect(mark("ollama", "2026-12-14T12:00:00Z")).toEqual([
      { id: "ollama", label: "Ollama", peak: true },
    ]);
    // 11:59 UTC is still off-peak.
    expect(mark("ollama", "2026-12-14T11:59:00Z")[0].peak).toBe(false);
    // 13:00 UTC is the middle of the window.
    expect(mark("ollama", "2026-12-14T13:00:00Z")[0].peak).toBe(true);
  });

  it("keeps Ollama off-peak all weekend", () => {
    expect(mark("ollama", "2026-12-12T13:00:00Z")[0].peak).toBe(false);
  });

  it("shows nothing for providers without time-based pricing", () => {
    expect(mark("minimax", "2026-12-14T02:00:00Z")).toEqual([]);
    expect(mark("open-design", "2026-12-14T02:00:00Z")).toEqual([]);
    expect(mark("", "2026-12-14T02:00:00Z")).toEqual([]);
  });

  it("treats the ollama-cloud alias like ollama", () => {
    expect(mark("ollama-cloud", "2026-12-14T13:00:00Z")).toEqual([
      { id: "ollama", label: "Ollama", peak: true },
    ]);
  });
});
