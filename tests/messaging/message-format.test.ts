import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// CJS source modules load directly under vitest (same pattern as multi-image-post).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { LarkClient } = require("../../src/core/lark-client.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fmt = require("../../src/messaging/outbound/message-format.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const chatInfo = require("../../src/core/chat-info-cache.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const deliver = require("../../src/messaging/outbound/deliver.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FeishuConfigSchema } = require("../../src/core/config-schema.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findMarkdownTablesOutsideCodeBlocks } = require("../../src/card/card-error.js");

/**
 * `messageFormat: "card"` sends plugin-sent text as Markdown cards in direct
 * chats without @-mentions; everything else stays a rich-text post.
 */

function cfgWith(feishu: Record<string, unknown> = {}) {
  return { channels: { feishu: { appId: "cli_test", appSecret: "sec", ...feishu } } };
}

type Sent = { api: "create" | "reply"; msgType: string; content: string; receiveId?: string };

let sent: Sent[];
let chatGet: ReturnType<typeof vi.fn>;
let failNext: Array<unknown>;

function mockSdk() {
  sent = [];
  failNext = [];
  chatGet = vi.fn().mockResolvedValue({ code: 0, data: { chat_mode: "group" } });
  const respond = (msgType: string) => {
    const err = failNext.shift();
    if (err) return Promise.reject(err);
    return Promise.resolve({ code: 0, data: { message_id: `om_${sent.length}`, chat_id: "oc_x" } });
  };
  const sdk = {
    im: {
      message: {
        create: vi.fn((req: { data: { msg_type: string; content: string; receive_id: string } }) => {
          sent.push({ api: "create", msgType: req.data.msg_type, content: req.data.content, receiveId: req.data.receive_id });
          return respond(req.data.msg_type);
        }),
        reply: vi.fn((req: { data: { msg_type: string; content: string } }) => {
          sent.push({ api: "reply", msgType: req.data.msg_type, content: req.data.content });
          return respond(req.data.msg_type);
        }),
      },
      chat: { get: chatGet },
    },
  };
  vi.spyOn(LarkClient, "fromCfg").mockReturnValue({ sdk } as never);
}

function cardError(code: number, msg = "") {
  return Object.assign(new Error(`code=${code}`), { code, msg, response: { data: { code, msg } } });
}

let chatSeq = 0;
const freshChat = () => `oc_fmt_${(chatSeq += 1)}`;

beforeEach(() => {
  chatInfo.clearChatInfoCache();
  mockSdk();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("config and pure helpers", () => {
  it("accepts messageFormat globally and per account, rejects unknown values", () => {
    expect(FeishuConfigSchema.safeParse({ messageFormat: "card", accounts: { a: { messageFormat: "post" } } }).success).toBe(true);
    expect(FeishuConfigSchema.safeParse({ messageFormat: "html" }).success).toBe(false);
  });

  it("defaults to card; only an explicit post keeps rich text", () => {
    expect(fmt.resolveMessageFormat(undefined)).toBe("card");
    expect(fmt.resolveMessageFormat({})).toBe("card");
    expect(fmt.resolveMessageFormat({ messageFormat: "card" })).toBe("card");
    expect(fmt.resolveMessageFormat({ messageFormat: "post" })).toBe("post");
    expect(fmt.resolveMessageFormat({ messageFormat: "x" })).toBe("card");
  });

  it("classifies targets by prefix", () => {
    expect(fmt.isDirectTargetByPrefix("ou_1")).toBe(true);
    expect(fmt.isDirectTargetByPrefix("user:ou_1")).toBe(true);
    expect(fmt.isDirectTargetByPrefix("oc_1")).toBeUndefined();
    expect(fmt.isDirectTargetByPrefix("chat:oc_1")).toBeUndefined();
  });

  it("splits long text into cards under the byte budget", () => {
    const parts = fmt.splitTextForCards("段落内容".repeat(12000));
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.fitsCard).toBe(true);
      expect(fmt.cardContentBytes(p.text)).toBeLessThanOrEqual(fmt.CARD_MAX_BYTES);
    }
  });

  it("keeps at most 3 tables per card and loses no text", () => {
    const table = (n: number) => `## 表 ${n}\n\n| a | b |\n|---|---|\n| ${n} | x |\n`;
    const text = ["开头", ...[1, 2, 3, 4, 5, 6, 7].map(table)].join("\n\n");
    const parts = fmt.splitTextForCards(text);
    expect(parts).toHaveLength(3);
    for (const p of parts) expect(findMarkdownTablesOutsideCodeBlocks(p.text).length).toBeLessThanOrEqual(3);
    // The heading of table 4 travels with table 4.
    expect(parts[1].text.startsWith("## 表 4")).toBe(true);
    expect(parts.map((p: { text: string }) => p.text).join("").replace(/\s+/g, "")).toBe(text.replace(/\s+/g, ""));
  });
});

describe("sendTextLark with messageFormat", () => {
  it("sends a card to a person when messageFormat is unset (default card)", async () => {
    await deliver.sendTextLark({ cfg: cfgWith(), to: "ou_user", text: "你好" });
    expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
  });

  it("sends a post when messageFormat is post", async () => {
    await deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "post" }), to: "ou_user", text: "你好" });
    expect(sent.map((s) => s.msgType)).toEqual(["post"]);
  });

  it("sends a card to a person when messageFormat is card", async () => {
    await deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "card" }), to: "ou_user", text: "**你好**" });
    expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
    const card = JSON.parse(sent[0].content);
    expect(card.schema).toBe("2.0");
    expect(card.body.elements[0]).toMatchObject({ tag: "markdown" });
    expect(card.body.elements[0].content).toContain("你好");
    expect(chatGet).not.toHaveBeenCalled();
  });

  it("looks a chat id up once, then uses the cache", async () => {
    const chat = freshChat();
    chatGet.mockResolvedValue({ code: 0, data: { chat_mode: "p2p" } });
    const cfg = cfgWith({ messageFormat: "card" });
    await deliver.sendTextLark({ cfg, to: chat, text: "一" });
    await deliver.sendTextLark({ cfg, to: chat, text: "二" });
    expect(sent.map((s) => s.msgType)).toEqual(["interactive", "interactive"]);
    expect(chatGet).toHaveBeenCalledTimes(1);
  });

  it("uses the chat type remembered from the inbound event without a lookup", async () => {
    const chat = freshChat();
    chatInfo.rememberChatMode({ accountId: "default", chatId: chat, chatType: "p2p" });
    await deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "card" }), to: chat, text: "一" });
    expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
    expect(chatGet).not.toHaveBeenCalled();
  });

  it("uses a known chatType param without a lookup", async () => {
    await deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "card" }), to: freshChat(), text: "一", chatType: "p2p" });
    expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
    expect(chatGet).not.toHaveBeenCalled();
  });

  it("keeps a post when the known chatType is a group (command replies in groups)", async () => {
    await deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "card" }), to: freshChat(), text: "一", chatType: "group" });
    expect(sent.map((s) => s.msgType)).toEqual(["post"]);
    expect(chatGet).not.toHaveBeenCalled();
  });

  it("keeps a post for group chats", async () => {
    await deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "card" }), to: freshChat(), text: "群消息" });
    expect(sent.map((s) => s.msgType)).toEqual(["post"]);
  });

  it("keeps a post when the chat lookup fails", async () => {
    chatGet.mockRejectedValue(new Error("network"));
    await deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "card" }), to: freshChat(), text: "一" });
    expect(sent.map((s) => s.msgType)).toEqual(["post"]);
  });

  it("keeps a post when the text @-mentions someone", async () => {
    await deliver.sendTextLark({
      cfg: cfgWith({ messageFormat: "card" }),
      to: "ou_user",
      text: '请 <at user_id="ou_peer">同事</at> 看一下',
    });
    expect(sent.map((s) => s.msgType)).toEqual(["post"]);
  });

  it("lets an account override the global setting", async () => {
    const cfg = {
      channels: {
        feishu: {
          messageFormat: "card",
          accounts: {
            a: { appId: "cli_a", appSecret: "s" },
            b: { appId: "cli_b", appSecret: "s", messageFormat: "post" },
          },
        },
      },
    };
    await deliver.sendTextLark({ cfg, to: "ou_user", text: "a", accountId: "a" });
    await deliver.sendTextLark({ cfg, to: "ou_user", text: "b", accountId: "b" });
    expect(sent.map((s) => s.msgType)).toEqual(["interactive", "post"]);
  });

  it("splits long text into several cards in order", async () => {
    const text = Array.from({ length: 4 }, (_, i) => `## 第${i + 1}节\n\n${"内容".repeat(6000)}`).join("\n\n");
    await deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "card" }), to: "ou_user", text });
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.every((s) => s.msgType === "interactive")).toBe(true);
    for (const s of sent) expect(Buffer.byteLength(s.content, "utf8")).toBeLessThanOrEqual(30 * 1024);
    const order = sent.map((s) => JSON.parse(s.content).body.elements[0].content.match(/第(\d)节/)?.[1]).filter(Boolean);
    expect(order).toEqual([...order].sort());
  });

  it("resends a rejected card chunk as a post and continues with cards", async () => {
    const text = Array.from({ length: 3 }, (_, i) => `## 第${i + 1}节\n\n${"内容".repeat(6000)}`).join("\n\n");
    failNext = [undefined, cardError(230099, "ErrCode: 11310; ErrMsg: card table number over limit")];
    // failNext[0] undefined → first card ok; second card rejected.
    const original = failNext;
    failNext = [];
    let call = 0;
    const sdk = (LarkClient.fromCfg as unknown as ReturnType<typeof vi.fn>)().sdk;
    const create = sdk.im.message.create;
    create.mockImplementation((req: { data: { msg_type: string; content: string } }) => {
      sent.push({ api: "create", msgType: req.data.msg_type, content: req.data.content });
      const err = original[call];
      call += 1;
      return err ? Promise.reject(err) : Promise.resolve({ code: 0, data: { message_id: `om_${call}`, chat_id: "oc_x" } });
    });
    await deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "card" }), to: "ou_user", text });
    const types = sent.map((s) => s.msgType);
    expect(types[0]).toBe("interactive");
    expect(types[1]).toBe("interactive");
    expect(types[2]).toBe("post");
    expect(types.slice(3).every((t) => t === "interactive")).toBe(true);
  });

  it("does not resend as a post on a rate-limit or permission error", async () => {
    failNext = [cardError(99991672, "no scope")];
    await expect(
      deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "card" }), to: "ou_user", text: "一" }),
    ).rejects.toBeTruthy();
    expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
  });

  it("returns the first message id", async () => {
    const r = await deliver.sendTextLark({ cfg: cfgWith({ messageFormat: "card" }), to: "ou_user", text: "一" });
    expect(r.messageId).toBe("om_1");
  });
});

describe("entry points route through the same decision", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { feishuMessageActions } = require("../../src/messaging/outbound/actions.js");
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { feishuOutbound } = require("../../src/messaging/outbound/outbound.js");
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const media = require("../../src/messaging/outbound/media.js");

  it("message tool send: text-only goes out as a card", async () => {
    await feishuMessageActions.handleAction({
      action: "send",
      params: { to: "ou_user", message: "你好" },
      cfg: cfgWith({ messageFormat: "card" }),
    });
    expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
  });

  it("message tool send: leading text is a card, media is still sent separately", async () => {
    const upload = vi.spyOn(media, "uploadAndSendMediaLark").mockResolvedValue({ messageId: "om_img", chatId: "oc_x" });
    await feishuMessageActions.handleAction({
      action: "send",
      params: { to: "ou_user", message: "配图说明", media: "https://cdn.example.com/a.png" },
      cfg: cfgWith({ messageFormat: "card" }),
      mediaLocalRoots: [],
    });
    expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("host-pushed text (outbound sendText) goes out as a card", async () => {
    await feishuOutbound.sendText({ cfg: cfgWith({ messageFormat: "card" }), to: "user:ou_user", text: "定时任务结果" });
    expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
  });

  it("host-pushed text is a card when messageFormat is unset (default card)", async () => {
    await feishuOutbound.sendText({ cfg: cfgWith(), to: "user:ou_user", text: "定时任务结果" });
    expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
  });

  it("host-pushed text stays a post when messageFormat is post", async () => {
    await feishuOutbound.sendText({ cfg: cfgWith({ messageFormat: "post" }), to: "user:ou_user", text: "定时任务结果" });
    expect(sent.map((s) => s.msgType)).toEqual(["post"]);
  });

  describe("system command replies", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { dispatchSystemCommand } = require("../../src/messaging/inbound/dispatch-commands.js");

    function commandContext(chatType: string, feishu: Record<string, unknown>) {
      const cfg = cfgWith(feishu);
      return {
        ctx: { chatId: freshChat(), chatType, messageId: "om_in", content: "/verbose on" },
        account: { accountId: "default", config: cfg.channels.feishu },
        accountScopedCfg: cfg,
        globalConfig: cfg,
        isThread: false,
        log: () => {},
        error: () => {},
        core: {
          channel: {
            reply: {
              dispatchReplyWithBufferedBlockDispatcher: async ({ dispatcherOptions }: any) => {
                await dispatcherOptions.deliver({ text: "⚙️ Verbose logging enabled." }, { kind: "final" });
              },
            },
          },
        },
      };
    }

    it("replies with a card in a direct chat", async () => {
      await dispatchSystemCommand(commandContext("p2p", { messageFormat: "card" }), {}, undefined);
      expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
      expect(chatGet).not.toHaveBeenCalled();
    });

    it("keeps a post in a group chat", async () => {
      await dispatchSystemCommand(commandContext("group", { messageFormat: "card" }), {}, undefined);
      expect(sent.map((s) => s.msgType)).toEqual(["post"]);
    });

    it("replies with a card when messageFormat is unset (default card)", async () => {
      await dispatchSystemCommand(commandContext("p2p", {}), {}, undefined);
      expect(sent.map((s) => s.msgType)).toEqual(["interactive"]);
    });

    it("keeps a post when messageFormat is post", async () => {
      await dispatchSystemCommand(commandContext("p2p", { messageFormat: "post" }), {}, undefined);
      expect(sent.map((s) => s.msgType)).toEqual(["post"]);
    });

    it("keeps a post in group chats even by default", async () => {
      await dispatchSystemCommand(commandContext("group", {}), {}, undefined);
      expect(sent.map((s) => s.msgType)).toEqual(["post"]);
    });
  });
});
