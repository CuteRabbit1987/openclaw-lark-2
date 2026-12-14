import { describe, it, expect } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { describePeakState } = require("../../src/core/peak-pricing.js");

const at = (iso: string) => new Date(iso);
/** Both sellers are always reported, in a fixed order. */
const marks = (iso: string) =>
  describePeakState({ now: at(iso) })
    .map((m: { label: string; peak: boolean }) => `${m.label}:${m.peak ? "peak" : "off"}`);

describe("peak pricing windows", () => {
  it("reports both sellers in a fixed order", () => {
    expect(describePeakState({ now: at("2026-12-14T02:00:00Z") })).toEqual([
      { id: "deepseek", label: "DeepSeek", peak: true },
      { id: "ollama", label: "Ollama", peak: false },
    ]);
    expect(describePeakState({ now: at("2026-12-14T02:00:00Z") })).toHaveLength(2);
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

describe("2027 statutory holidays", () => {
  it("treats every 2027 holiday window as off-peak", () => {
    // 元旦 1/1-1/3, 春节 2/5-2/13, 清明 4/3-4/5, 劳动 5/1-5/5,
    // 端午 6/9, 中秋 9/15, 国庆 10/1-10/7 — all at Beijing 10:00.
    for (const day of [
      "2027-01-01", "2027-02-05", "2027-02-13", "2027-04-05",
      "2027-05-04", "2027-06-09", "2027-09-15", "2027-10-07",
    ]) {
      expect(marks(`${day}T02:00:00Z`)[0]).toBe("DeepSeek:off");
    }
  });

  it("bills the 2027 make-up weekends at peak", () => {
    for (const day of ["2027-01-31", "2027-02-14", "2027-05-08", "2027-09-26", "2027-10-09"]) {
      expect(marks(`${day}T02:00:00Z`)[0]).toBe("DeepSeek:peak");
    }
  });

  it("returns to peak on the first working day after the holiday", () => {
    expect(marks("2027-01-04T02:00:00Z")[0]).toBe("DeepSeek:peak");
    expect(marks("2027-10-08T02:00:00Z")[0]).toBe("DeepSeek:peak");
  });
});

describe("2026 table matches the official notice", () => {
  it("covers the full 春节 and 国庆 windows", () => {
    // 春节 2/15-2/23 (9 days); 10/8 is an ordinary working day, not a holiday.
    for (const day of ["2026-02-15", "2026-02-23"]) {
      expect(marks(`${day}T02:00:00Z`)[0]).toBe("DeepSeek:off");
    }
    expect(marks("2026-10-08T02:00:00Z")[0]).toBe("DeepSeek:peak");
  });

  it("lists the six make-up workdays from the notice", () => {
    for (const day of ["2026-01-04", "2026-02-14", "2026-02-28", "2026-05-09", "2026-09-20", "2026-10-10"]) {
      expect(marks(`${day}T02:00:00Z`)[0]).toBe("DeepSeek:peak");
    }
  });
});

describe("holiday judgement source", () => {
  it("reads the shared china-holidays skill", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { holidaySource } = require("../../src/core/peak-pricing.js");
    expect(holidaySource()).toBe("skill");
  });

  it("agrees with the skill on a 调休 weekend and a holiday weekday", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const skill = require("/opt/sftp/MySkills/china-holidays/lib/holidays.js");
    expect(skill.isWorkingDay("2026-02-14")).toBe(true);
    expect(marks("2026-02-14T02:00:00Z")[0]).toBe("DeepSeek:peak");
    expect(skill.dayKind("2026-10-01")).toBe("holiday");
    expect(marks("2026-10-01T02:00:00Z")[0]).toBe("DeepSeek:off");
  });
});
