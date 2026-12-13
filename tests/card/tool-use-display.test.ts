import { describe, it, expect } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const display = require("../../src/card/tool-use-display.js");

/**
 * Step headlines inside the single tool-use panel:
 * 1. the agent's own intent (`description`, then `title`) when present,
 * 2. otherwise a Chinese action name from the descriptor table,
 * 3. otherwise the tool name with separators turned into spaces.
 */

type Params = Record<string, unknown>;

function step(toolName: string, params: Params | undefined, durationMs = 7000) {
  const result = display.normalizeToolUseDisplay({
    traceSteps: [{ toolName, params, durationMs, status: "success" }],
  });
  return result.steps[0];
}

describe("tool-use step title", () => {
  it("promotes exec title to the headline and keeps the command as detail", () => {
    const s = step("exec", { title: "查看临时目录文件", command: "cd /tmp && ls -la" });
    expect(s.title).toBe("查看临时目录文件 (7.0 s)");
    expect(s.detail).toBe("cd tmp && ls -la");
  });

  it("prefers description over title, and skips it in the detail", () => {
    const s = step("exec", { description: "对比归档状态", title: "另一个标题", command: "ls" });
    expect(s.title).toBe("对比归档状态 (7.0 s)");
    expect(s.detail).toBe("ls");
  });

  it("falls back to the Chinese action name when there is no intent", () => {
    const s = step("exec", { command: "cd /a/b && ls" });
    expect(s.title).toBe("执行命令 (7.0 s)");
    expect(s.detail).toBe("cd b && ls");
  });

  it("shows script as detail when description took the headline", () => {
    const s = step("exec", { description: "跑脚本", script: "echo hi" });
    expect(s.title).toBe("跑脚本 (7.0 s)");
    expect(s.detail).toBe("echo hi");
  });

  it.each([
    ["skill", { skill: "weather" }, "调用技能"],
    ["read", { file_path: "/home/u/notes/a.md" }, "读取文件"],
    ["edit", { file_path: "/home/u/notes/a.md" }, "编辑文件"],
    ["web_search", { query: "防腐剂 市场" }, "联网搜索"],
    ["web_fetch", { url: "https://example.com" }, "抓取网页"],
    ["grep", { pattern: "TODO", path: "/home/u/notes" }, "搜索文本"],
    ["glob", { pattern: "**/*.ts" }, "搜索文件"],
    ["browser", { url: "https://example.com" }, "浏览器操作"],
    ["agent", { task: "整理文件" }, "运行子代理"],
  ])("uses the mapped Chinese name for %s", (toolName, params, expected) => {
    expect(step(toolName, params as Params).title).toBe(`${expected} (7.0 s)`);
  });

  it("keeps the tool name, spaced, for unmapped tools", () => {
    expect(step("sessions_spawn", { task: "x" }).title).toBe("Sessions spawn (7.0 s)");
    expect(step("unknown_tool", undefined).title).toBe("Unknown tool (7.0 s)");
  });

  it("truncates a long intent", () => {
    const s = step("exec", { title: "x".repeat(100), command: "ls" });
    expect(s.title).toBe(`${"x".repeat(60)}… (7.0 s)`);
  });

  it("redacts secrets in the intent", () => {
    const s = step("exec", { title: "部署 token=abc123 到服务器", command: "ls" });
    expect(s.title).not.toContain("abc123");
    expect(s.title).toContain("部署 token=");
  });

  it("keeps the left side of an arrow in the intent", () => {
    const s = step("exec", { title: "把 A -> B 改名", command: "ls" });
    expect(s.title).toBe("把 A -> B 改名 (7.0 s)");
  });

  it("treats a blank intent as absent", () => {
    const s = step("exec", { title: "   ", command: "ls" });
    expect(s.title).toBe("执行命令 (7.0 s)");
    expect(s.detail).toBe("ls");
  });

  it("does not repeat the intent in the detail", () => {
    const s = step("exec", { description: "只看目录", command: "ls" });
    expect(s.detail).not.toBe("只看目录");
  });
});
