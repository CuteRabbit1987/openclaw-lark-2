import { describe, it, expect, beforeEach } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const gate = require("../../src/card/exec-title-gate.js");

/**
 * A missing exec title is refused once per command so the model retries with
 * one; the retry always passes, so nothing can loop forever. Feishu only.
 */

const FEISHU = "agent:main:feishu:direct:ou_1";

function check(toolName: string, params: Record<string, unknown>, sessionKey = FEISHU, cfg: unknown = {}) {
  return gate.shouldBlockMissingTitle({ toolName, params, sessionKey, cfg });
}

beforeEach(() => gate.resetExecTitleGate());

describe("exec title gate", () => {
  it("refuses an exec call without a title", () => {
    const decision = check("exec", { command: "ls -la" });
    expect(decision?.block).toBe(true);
    expect(decision?.blockReason).toContain("title");
  });

  it("lets the same command retry through", () => {
    expect(check("exec", { command: "ls -la" })).toBeDefined();
    expect(check("exec", { command: "ls -la" })).toBeUndefined();
  });

  it("still refuses a different command in the same session", () => {
    expect(check("exec", { command: "ls -la" })).toBeDefined();
    expect(check("exec", { command: "df -h" })).toBeDefined();
  });

  it("lets a titled call through without recording anything", () => {
    expect(check("exec", { command: "ls", title: "查看目录" })).toBeUndefined();
    expect(check("exec", { command: "ls" })).toBeDefined();
  });

  it("treats a blank title as missing", () => {
    expect(check("exec", { command: "ls", title: "   " })?.block).toBe(true);
  });

  it.each([
    ["another tool", "read", { path: "/a" }],
    ["a non-Feishu session", "exec", { command: "ls" }, "agent:main:subagent:x"],
    ["an empty command", "exec", { command: "" }],
  ])("ignores %s", (_label, toolName, params, sessionKey) => {
    expect(check(toolName as string, params as Record<string, unknown>, (sessionKey as string) ?? FEISHU)).toBeUndefined();
  });

  it("is disabled by the same switch as the hint", () => {
    expect(check("exec", { command: "ls" }, FEISHU, { channels: { feishu: { execTitlePrompt: false } } })).toBeUndefined();
  });

  it("lets the command through after the retry window", () => {
    const now = Date.now();
    expect(gate.shouldBlockMissingTitle({ toolName: "exec", params: { command: "ls" }, sessionKey: FEISHU, cfg: {}, now })).toBeDefined();
    expect(gate.shouldBlockMissingTitle({ toolName: "exec", params: { command: "ls" }, sessionKey: FEISHU, cfg: {}, now: now + 3 * 60 * 1000 })).toBeDefined();
  });

  it("never throws on a malformed call", () => {
    expect(gate.shouldBlockMissingTitle(undefined)).toBeUndefined();
    expect(gate.shouldBlockMissingTitle({ toolName: "exec", params: null, sessionKey: null })).toBeUndefined();
  });
});
