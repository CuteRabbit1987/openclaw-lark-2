import { describe, it, expect } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { describePeakState } = require("../../src/core/peak-pricing.js");

const at = (iso: string) => new Date(iso);
/** Both sellers are always reported, in a fixed order. */
const marks = (iso: string) =>
  describePeakState({ provider: "minimax", now: at(iso) })
    .map((m: { label: string; peak: boolean }) => `${m.label}:${m.peak ? "peak" : "off"}`);

describe("peak pricing windows", () => {
  it("reports both sellers regardless of which one serves the reply", () => {
    expect(describePeakState({ provider: "deepseek", now: at("2026-12-14T02:00:00Z") })).toEqual([
      { id: "deepseek", label: "DeepSeek", peak: true },
      { id: "ollama", label: "Ollama", peak: false },
    ]);
    expect(describePeakState({ provider: "open-design", now: at("2026-12-14T02:00:00Z") })).toHaveLength(2);
  });

  it("marks DeepSeek peak on weekday Beijing working hours", () => {
    expect(marks("2026-12-14T02:00:00Z")).toEqual(["DeepSeek:peak", "Ollama:off"]); // 10:00
    expect(marks("2026-12-14T07:00:00Z")).toEqual(["DeepSeek:peak", "Ollama:off"]); // 15:00
  });

  it("treats DeepSeek's lunch break and evenings as off-peak", () => {
    expect(marks("2026-12-14T04:30:00Z")[0]).toBe("DeepSeek:off"); // 12:30
    expect(marks("2026-12-14T11:00:00Z")[0]).toBe("DeepSeek:off"); // 19:00
    expect(marks("2026-12-14T16:00:00Z")[0]).toBe("DeepSeek:off"); // Tuesday 00:00
  });

  it("keeps DeepSeek off-peak on weekends and Chinese holidays", () => {
    expect(marks("2026-12-12T03:00:00Z")[0]).toBe("DeepSeek:off"); // Saturday 11:00
    expect(marks("2026-10-02T03:00:00Z")[0]).toBe("DeepSeek:off"); // 国庆 11:00
  });

  it("bills DeepSeek at peak on a make-up working weekend", () => {
    // 2026-10-10 is a Saturday turned into a working day by 调休.
    expect(marks("2026-10-10T03:00:00Z")[0]).toBe("DeepSeek:peak");
  });

  it("judges Ollama in UTC, exactly as published", () => {
    expect(marks("2026-12-14T11:59:00Z")[1]).toBe("Ollama:off");
    expect(marks("2026-12-14T12:00:00Z")[1]).toBe("Ollama:peak");
    expect(marks("2026-12-14T17:59:00Z")[1]).toBe("Ollama:peak");
    expect(marks("2026-12-14T18:00:00Z")[1]).toBe("Ollama:off");
  });

  it("keeps Ollama peak on the Beijing after-midnight part of the same UTC day", () => {
    // Monday 17:00 UTC is Tuesday 01:00 Beijing and still inside 12:00-18:00 UTC.
    expect(marks("2026-12-14T17:00:00Z")[1]).toBe("Ollama:peak");
  });

  it("keeps Ollama off-peak all weekend in UTC", () => {
    expect(marks("2026-12-12T13:00:00Z")[1]).toBe("Ollama:off");
    expect(marks("2026-12-13T13:00:00Z")[1]).toBe("Ollama:off");
  });
});
