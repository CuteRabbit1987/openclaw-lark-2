import { describe, it, expect } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  buildFeishuModelBrowseChannelData,
  buildFeishuModelsAddProviderChannelData,
  buildFeishuModelsListChannelData,
  buildFeishuModelsMenuChannelData,
  buildFeishuModelsProviderChannelData,
  buildDoneCard,
  MP_PROVIDER_PREFIX,
  MP_MODEL_PREFIX,
} = require("../../src/channel/model-menu.js");

type Element = Record<string, unknown>;
type Option = { text: { content: string }; value: string };
type ChannelData = {
  feishu: {
    buttons?: Array<{ label: string; prompt: string }>;
    nativeCard?: { schema: string; body: { elements: Element[] } };
  };
};

const elementsOf = (data: ChannelData | null): Element[] => data?.feishu?.nativeCard?.body?.elements ?? [];
const selectsOf = (data: ChannelData | null) =>
  elementsOf(data).filter((element) => element.tag === "select_static") as Array<
    Element & { options: Option[]; disabled?: boolean; initial_option?: string }
  >;
const optionsOf = (data: ChannelData | null): Option[] => selectsOf(data)[0]?.options ?? [];
const labels = (data: ChannelData | null) => optionsOf(data).map((option) => option.text.content);
const values = (data: ChannelData | null) => optionsOf(data).map((option) => option.value);

const PROVIDERS = [
  { id: "magpie", count: 7 },
  { id: "open-design", count: 6 },
];

describe("model picker → Feishu dropdown", () => {
  it("offers a browse button that opens the provider list", () => {
    const channelData: ChannelData = buildFeishuModelBrowseChannelData();
    expect(channelData.feishu.buttons?.map((button) => button.prompt)).toEqual(["/models providers"]);
  });

  it("lists the providers in one dropdown", () => {
    const channelData: ChannelData = buildFeishuModelsMenuChannelData({ providers: PROVIDERS });
    expect(channelData.feishu.nativeCard?.schema).toBe("2.0");
    expect(labels(channelData)).toEqual(["magpie (7)", "open-design (6)"]);
    expect(values(channelData)).toEqual([
      `${MP_PROVIDER_PREFIX}magpie`,
      `${MP_PROVIDER_PREFIX}open-design`,
    ]);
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
    expect(values(channelData)[0]).toBe(`${MP_MODEL_PREFIX}openai/gpt-4o`);
    // The current model is marked so the user can see what is active.
    expect(labels(channelData)[1]).toBe("gpt-5 ✓");
    expect(values(channelData)[1]).toBe(`${MP_MODEL_PREFIX}openai/gpt-5`);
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
    expect(values(channelData)[0]).toBe(`${MP_MODEL_PREFIX}magpie/kiro/claude-opus-5.5`);
    expect(labels(channelData)[0]).toBe("kiro/claude-opus-5.5 ✓");
    expect(values(channelData)[1]).toBe(`${MP_MODEL_PREFIX}magpie/claude-sonnet-4`);
  });

  it("does not double the provider of an already qualified model", () => {
    const channelData: ChannelData = buildFeishuModelsListChannelData({
      provider: "openai",
      models: ["openai/gpt-5"],
      currentPage: 1,
      totalPages: 1,
      pageSize: 8,
    });
    expect(values(channelData)[0]).toBe(`${MP_MODEL_PREFIX}openai/gpt-5`);
  });

  it("paginates through the model options", () => {
    const channelData: ChannelData = buildFeishuModelsListChannelData({
      provider: "openai",
      models: ["a", "b", "c"],
      currentPage: 1,
      totalPages: 2,
      pageSize: 2,
    });
    expect(values(channelData)).toContain("cmd:/models openai 2");
  });

  it("locks the provider dropdown when the model card follows a pick", () => {
    const channelData: ChannelData = buildFeishuModelsListChannelData({
      provider: "magpie",
      models: ["kiro/claude-opus-5.5"],
      providers: PROVIDERS,
      providerLocked: true,
      currentPage: 1,
      totalPages: 1,
      pageSize: 8,
    });
    const selects = selectsOf(channelData);
    expect(selects).toHaveLength(2);
    expect(selects[0]?.disabled).toBe(true);
    expect(selects[0]?.initial_option).toBe(`${MP_PROVIDER_PREFIX}magpie`);
  });

  it("puts both choices on the finished card", () => {
    const card = buildDoneCard({ provider: "magpie", model: "kiro/claude-opus-5.5", providers: PROVIDERS });
    const elements = card.body.elements;
    expect(elements.some((element: Element) => element.tag === "markdown"
      && String(element.content).includes("已切换到 magpie/kiro/claude-opus-5.5"))).toBe(true);
    const selects = elements.filter((element: Element) => element.tag === "select_static");
    expect(selects).toHaveLength(2);
    expect(selects.every((element: Element) => element.disabled === true)).toBe(true);
  });
});
