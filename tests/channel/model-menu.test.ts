import { describe, it, expect } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  buildFeishuModelBrowseChannelData,
  buildFeishuModelsAddProviderChannelData,
  buildFeishuModelsListChannelData,
  buildFeishuModelsMenuChannelData,
  buildFeishuModelsProviderChannelData,
  CMD_PREFIX,
} = require("../../src/channel/model-menu.js");

type Option = { text: { content: string }; value: string };
type ChannelData = {
  feishu: {
    buttons?: Array<{ label: string; prompt: string }>;
    nativeCard?: { schema: string; body: { elements: Array<Record<string, unknown>> } };
  };
};

/** The dropdown options of the picker card. */
function optionsOf(channelData: ChannelData | null): Option[] {
  const elements = channelData?.feishu?.nativeCard?.body?.elements ?? [];
  const select = elements.find((element) => element.tag === "select_static") as
    | { options?: Option[] }
    | undefined;
  return select?.options ?? [];
}

const labels = (data: ChannelData | null) => optionsOf(data).map((option) => option.text.content);
const prompts = (data: ChannelData | null) =>
  optionsOf(data).map((option) => option.value.replace(CMD_PREFIX, ""));

describe("model picker → Feishu dropdown", () => {
  it("offers a browse button that opens the provider list", () => {
    const channelData: ChannelData = buildFeishuModelBrowseChannelData();
    expect(channelData.feishu.buttons?.map((button) => button.prompt)).toEqual(["/models providers"]);
  });

  it("lists the providers in one dropdown", () => {
    const channelData: ChannelData = buildFeishuModelsMenuChannelData({
      providers: [{ id: "openai", count: 3 }, { id: "minimax", count: 1 }],
    });
    expect(channelData.feishu.nativeCard?.schema).toBe("2.0");
    expect(labels(channelData)).toEqual(["openai (3)", "minimax (1)"]);
    expect(prompts(channelData)).toEqual(["/models openai", "/models minimax"]);
  });

  it("encodes each option as a command the channel can inject", () => {
    const channelData: ChannelData = buildFeishuModelsMenuChannelData({
      providers: [{ id: "openai" }],
    });
    expect(optionsOf(channelData)[0]?.value).toBe("cmd:/models openai");
  });

  it("uses the same provider card for the provider hook", () => {
    const params = { providers: [{ id: "openai", count: 1 }] };
    expect(buildFeishuModelsProviderChannelData(params)).toEqual(
      buildFeishuModelsMenuChannelData(params),
    );
  });

  it("returns nothing when no provider is available", () => {
    expect(buildFeishuModelsMenuChannelData({ providers: [] })).toBeNull();
    expect(buildFeishuModelsAddProviderChannelData({ providers: [] })).toBeNull();
  });

  it("adds a provider through the deprecated add command", () => {
    const channelData: ChannelData = buildFeishuModelsAddProviderChannelData({
      providers: [{ id: "openai" }],
    });
    expect(channelData.feishu.buttons?.map((button) => button.prompt)).toEqual(["/models add openai"]);
  });

  it("lists the models of a provider with a session-scoped selection", () => {
    const channelData: ChannelData = buildFeishuModelsListChannelData({
      provider: "openai",
      models: ["gpt-4o", "gpt-5"],
      currentModel: "openai/gpt-5",
      currentPage: 1,
      totalPages: 1,
      pageSize: 8,
    });
    expect(prompts(channelData)[0]).toBe("/model openai/gpt-4o -s");
    // The current model is marked so the user can see what is active.
    expect(labels(channelData)[1]).toBe("gpt-5 ✓");
    expect(prompts(channelData)[1]).toBe("/model openai/gpt-5 -s");
  });

  it("keeps a model id that contains slashes under its own provider", () => {
    const channelData: ChannelData = buildFeishuModelsListChannelData({
      provider: "magpie",
      models: ["kiro/claude-opus-5.5", "claude-sonnet-4"],
      currentModel: "magpie/kiro/claude-opus-5.5",
      currentPage: 1,
      totalPages: 1,
      pageSize: 8,
    });
    expect(prompts(channelData)[0]).toBe("/model magpie/kiro/claude-opus-5.5 -s");
    expect(labels(channelData)[0]).toBe("kiro/claude-opus-5.5 ✓");
    expect(prompts(channelData)[1]).toBe("/model magpie/claude-sonnet-4 -s");
  });

  it("does not double the provider of an already qualified model", () => {
    const channelData: ChannelData = buildFeishuModelsListChannelData({
      provider: "openai",
      models: ["openai/gpt-5"],
      currentPage: 1,
      totalPages: 1,
      pageSize: 8,
    });
    expect(prompts(channelData)[0]).toBe("/model openai/gpt-5 -s");
  });

  it("paginates and offers a way back to the provider list", () => {
    const channelData: ChannelData = buildFeishuModelsListChannelData({
      provider: "openai",
      models: ["a", "b", "c"],
      currentPage: 1,
      totalPages: 2,
      pageSize: 2,
    });
    expect(prompts(channelData)).toContain("/models openai 2");
    expect(prompts(channelData)).toContain("/models providers");
  });

  it("falls back to no card when the provider list is empty", () => {
    const channelData = buildFeishuModelsListChannelData({
      provider: "openai",
      models: [],
      currentPage: 1,
      totalPages: 1,
    });
    expect(channelData.feishu.buttons?.map((button: { prompt: string }) => button.prompt)).toEqual([
      "/models providers",
    ]);
  });
});
