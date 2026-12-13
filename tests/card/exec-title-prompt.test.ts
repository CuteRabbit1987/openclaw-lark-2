import { describe, it, expect } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const prompt = require("../../src/card/exec-title-prompt.js");

/**
 * The per-turn hint is what makes the card's step headline show the agent's own
 * reason instead of a generic "执行命令". It must reach Feishu conversations
 * only, stay switchable, and never throw.
 */

function resultFor(sessionKey: unknown, cfg: unknown = {}) {
  return prompt.buildExecTitlePromptResult({ ctx: { sessionKey }, cfg });
}

describe("exec title hint", () => {
  it("keeps the injected rule short", () => {
    expect(prompt.EXEC_TITLE_RULE.length).toBeLessThanOrEqual(40);
    expect(prompt.EXEC_TITLE_RULE).toContain("title");
  });

  it.each([
    "agent:main:feishu:direct:ou_1",
    "agent:main:feishu:group:oc_1",
    "agent:agent-coder:feishu:direct:ou_1",
    "agent:agent-invest:feishu:topic:om_1",
  ])("injects the hint into the Feishu session %s", (sessionKey) => {
    expect(resultFor(sessionKey)).toEqual({ appendSystemContext: prompt.EXEC_TITLE_RULE });
  });

  it.each([
    ["a subagent run", "agent:main:subagent:abc"],
    ["another channel", "agent:main:web:direct:u1"],
    ["a bare key", "main"],
    ["an empty key", ""],
    ["an unspecified key", undefined],
  ])("skips %s", (_label, sessionKey) => {
    expect(resultFor(sessionKey)).toBeUndefined();
  });

  it("skips the hint when the switch is off", () => {
    expect(resultFor("agent:main:feishu:direct:ou_1", { channels: { feishu: { execTitlePrompt: false } } })).toBeUndefined();
  });

  it("treats an unset or malformed config as enabled", () => {
    expect(resultFor("agent:main:feishu:direct:ou_1", undefined)).toBeDefined();
    expect(resultFor("agent:main:feishu:direct:ou_1", { channels: null })).toBeDefined();
  });

  it("never throws on a malformed call", () => {
    expect(prompt.buildExecTitlePromptResult(undefined)).toBeUndefined();
    expect(prompt.buildExecTitlePromptResult({ ctx: null, event: null, cfg: null })).toBeUndefined();
  });
});
