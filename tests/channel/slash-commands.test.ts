import { describe, it, expect } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { syncSlashCommands, resolveSlashCommandEntries } = require("../../src/channel/slash-commands.js");

const CFG = { channels: { feishu: { slashCommands: { only: ["help", "model", "stop"] } } } };

function item(command: string, id: string) {
  return { command, command_id: id, description: { default_value: command } };
}

describe("slash command ordering", () => {
  it("resolves catalog entries in alphabetical order", () => {
    const names = resolveSlashCommandEntries(undefined).map((entry: { command: string }) => entry.command);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
  });

  it("deletes and recreates managed commands in reverse alphabetical order", async () => {
    const calls: Array<{ method: string; url: string; data?: any }> = [];
    const client = {
      request: async (req: { method: string; url: string; data?: any }) => {
        calls.push(req);
        if (req.method === "GET") {
          return { code: 0, data: { items: [item("stop", "3"), item("model", "2"), item("help", "1")] } };
        }
        return { code: 0 };
      },
    };
    const out = await syncSlashCommands({ client, cfg: CFG, delayMs: 0 });
    expect(out.reordered).toBe(true);
    const created = calls.filter((c) => c.method === "POST").map((c) => c.data.command);
    expect(created).toEqual(["stop", "model", "help"]);
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual([
      "/open-apis/application/v7/app_slash_commands/3",
      "/open-apis/application/v7/app_slash_commands/2",
      "/open-apis/application/v7/app_slash_commands/1",
    ]);
  });

  it("leaves an already alphabetical panel alone", async () => {
    const calls: Array<{ method: string }> = [];
    const client = {
      request: async (req: { method: string; url: string }) => {
        calls.push(req);
        if (req.method === "GET") {
          return { code: 0, data: { items: [item("help", "1"), item("model", "2"), item("stop", "3")] } };
        }
        return { code: 0 };
      },
    };
    const out = await syncSlashCommands({ client, cfg: CFG, delayMs: 0 });
    expect(out.reordered).toBe(false);
    expect(calls.some((c) => c.method === "DELETE" || c.method === "POST")).toBe(false);
  });
});
