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

  it("shows a fixed Chinese headline for tools with no table entry", () => {
    expect(step("unknown_tool", undefined).title).toBe("调用工具 (7.0 s)");
    expect(step("", undefined).title).toBe("调用工具 (7.0 s)");
  });

  it.each([
    ["tool_search", { query: "web search" }, "查找工具"],
    ["ls", { path: "/home/u/notes" }, "列出目录"],
    ["apply_patch", { file_path: "/home/u/notes/a.js" }, "编辑文件"],
    ["sessions_spawn", { task: "研究行情" }, "运行子代理"],
    ["message", { action: "send", message: "你好" }, "收发消息"],
    ["progress_card", { markdown: "x" }, "更新进度卡"],
    ["memory_search", { query: "上次的决定" }, "检索记忆"],
  ])("maps the later core tool %s to a Chinese name", (toolName, params, expected) => {
    expect(step(toolName, params as Params).title).toBe(`${expected} (7.0 s)`);
  });

  it("shows a forwarded call as the tool it reaches", () => {
    const s = step("dispatch_action", {
      id: "openclaw:core:web_search",
      args: { query: "上证指数 12月7日" },
    });
    expect(s.title).toBe("联网搜索 (7.0 s)");
    expect(s.detail).toBe("上证指数 12月7日");
    expect(s.iconToken).toBe("search_outlined");
  });

  it("uses the forwarded exec title as the headline", () => {
    const s = step("dispatch_action", {
      id: "openclaw:core:exec",
      args: { title: "查看目录", command: "ls" },
    });
    expect(s.title).toBe("查看目录 (7.0 s)");
    expect(s.detail).toBe("ls");
  });

  it("shows a fixed Chinese headline when the forwarded tool has no table entry", () => {
    expect(step("dispatch_action", { id: "some_unknown_tool", args: { a: 1 } }).title).toBe("调用工具 (7.0 s)");
    expect(step("dispatch_action", { id: "some_unknown_tool" }).title).toBe("调用工具 (7.0 s)");
  });

  it("keeps the inner search word when the forwarded call has no args", () => {
    const s = step("dispatch_action", { id: "openclaw:core:web_search" });
    expect(s.title).toBe("联网搜索 (7.0 s)");
  });

  it("truncates a long intent", () => {
    const s = step("exec", { title: "x".repeat(100), command: "ls" });
    expect(s.title).toBe(`${"x".repeat(40)}… (7.0 s)`);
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
