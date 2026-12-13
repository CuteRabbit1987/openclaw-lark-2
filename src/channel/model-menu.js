"use strict";
/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Model picker → Feishu buttons.
 *
 * OpenClaw core drives the model picker and asks the channel for the buttons
 * through the `ChannelCommandAdapter` hooks:
 *
 *   - `buildModelBrowseChannelData` — the "Browse providers" button shown with
 *     the bare `/model` reply.
 *   - `buildModelsMenuChannelData` / `buildModelsProviderChannelData` — the
 *     provider list shown by `/models`.
 *   - `buildModelsListChannelData` — the model list for one provider.
 *   - `buildModelsAddProviderChannelData` — the provider list for `/models add`.
 *
 * The Telegram channel answers these with an inline keyboard whose
 * `callback_data` drives a stateful in-place picker. Feishu has no native
 * command registration, so each button instead injects the equivalent command
 * text as a user message:
 *
 *   - provider → `/models <provider>`
 *   - model    → `/model <provider>/<model> -s` (session scope, the same scope
 *     the Telegram picker applies)
 *   - back     → `/models providers`
 *
 * Core then runs the ordinary command pipeline, so the selection is applied by
 * core itself instead of by plugin-local state.
 */

Object.defineProperty(exports, "__esModule", { value: true });
exports.buildFeishuModelBrowseChannelData = void 0;
exports.buildFeishuModelsAddProviderChannelData = void 0;
exports.buildFeishuModelsListChannelData = void 0;
exports.buildFeishuModelsMenuChannelData = void 0;
exports.buildFeishuModelsProviderChannelData = void 0;
/**
 * Wrap plugin-native buttons into the channelData shape core expects.
 *
 * `buttonsPerRow` controls the card layout: model labels are long, so the
 * model picker puts one button per row while short command labels share a
 * row.
 */
function withFeishuButtons(buttons, buttonsPerRow) {
    return { feishu: { buttons, ...buttonsPerRow ? { buttonsPerRow } : {} } };
}
/**
 * Option value prefixes. The card action handler reads them back:
 *   mp:provider:<id>          — a provider was picked; answer with its models
 *   mp:model:<provider>/<id>  — a model was picked; switch to it
 */
const MP_PROVIDER_PREFIX = 'mp:provider:';
const MP_MODEL_PREFIX = 'mp:model:';
/** Build a 2.0 card that holds the provider dropdown (plus a locked one). */
function buildPickerCard(params) {
    const { title, elements } = params;
    return {
        schema: '2.0',
        config: { update_multi: true },
        body: { elements: [{ tag: 'markdown', content: title }, ...elements] },
    };
}
/** A dropdown; `locked` renders it disabled with the chosen value shown. */
function selectElement(params) {
    const { placeholder, options, locked, initialOption } = params;
    const element = {
        tag: 'select_static',
        placeholder: { tag: 'plain_text', content: placeholder },
        options: options.map((option) => ({
            text: { tag: 'plain_text', content: option.label },
            value: option.value,
        })),
    };
    if (locked) {
        element.disabled = true;
        if (initialOption)
            element.initial_option = initialOption;
    }
    return element;
}
/** Wrap a card into the channelData shape core expects. */
function withFeishuCard(card) {
    return card ? { feishu: { nativeCard: card } } : null;
}
/** Provider card: one dropdown of providers. */
function buildProviderCard(params) {
    const { providers, currentModel, lockedProvider } = params;
    const options = providers.map((provider) => ({
        label: provider.count === undefined ? provider.id : `${provider.id} (${provider.count})`,
        value: MP_PROVIDER_PREFIX + provider.id,
    }));
    if (options.length === 0)
        return null;
    const elements = [];
    if (lockedProvider) {
        elements.push(selectElement({
            placeholder: '提供商',
            locked: true,
            initialOption: MP_PROVIDER_PREFIX + lockedProvider,
            options,
        }));
    }
    else {
        elements.push(selectElement({ placeholder: '选择提供商', options }));
    }
    return buildPickerCard({ title: '**切换模型**', elements });
}
/** Model card: optional locked provider dropdown plus the model dropdown. */
function buildModelCard(params) {
    const { provider, models, currentModel, providers, lockedProvider, navigation } = params;
    const options = models.map((model) => {
        const qualified = qualify(provider, model);
        const isCurrent = currentModel === qualified || currentModel === model;
        return { label: isCurrent ? `${model} ✓` : model, value: MP_MODEL_PREFIX + qualified };
    });
    if (Array.isArray(navigation)) {
        for (const item of navigation)
            options.push({ label: item.label, value: `cmd:${item.command}` });
    }
    const elements = [];
    if (lockedProvider && Array.isArray(providers)) {
        elements.push(selectElement({
            placeholder: '提供商',
            locked: true,
            initialOption: MP_PROVIDER_PREFIX + lockedProvider,
            options: providers.map((item) => ({
                label: item.count === undefined ? item.id : `${item.id} (${item.count})`,
                value: MP_PROVIDER_PREFIX + item.id,
            })),
        }));
    }
    elements.push({ tag: 'markdown', content: `已选供应商：**${provider}**` });
    elements.push(selectElement({ placeholder: '选择模型', options }));
    return buildPickerCard({ title: '**切换模型**', elements });
}
/** Both dropdowns locked, with the outcome written on the card. */
function buildDoneCard(params) {
    const { provider, model, providers } = params;
    const elements = [];
    if (Array.isArray(providers)) {
        elements.push(selectElement({
            placeholder: '提供商',
            locked: true,
            initialOption: MP_PROVIDER_PREFIX + provider,
            options: providers.map((item) => ({
                label: item.count === undefined ? item.id : `${item.id} (${item.count})`,
                value: MP_PROVIDER_PREFIX + item.id,
            })),
        }));
    }
    elements.push({ tag: 'markdown', content: `已选供应商：**${provider}**` });
    elements.push({ tag: 'markdown', content: `已选模型：**${model}**` });
    elements.push(selectElement({
        placeholder: '模型',
        locked: true,
        initialOption: MP_MODEL_PREFIX + qualify(provider, model),
        options: [{ label: model, value: MP_MODEL_PREFIX + qualify(provider, model) }],
    }));
    elements.push({ tag: 'markdown', content: `**已切换到 ${qualify(provider, model)}**` });
    return buildPickerCard({ title: '**切换模型**', elements });
}
/** A model id may carry slashes of its own; only prefix when absent. */
function qualify(provider, model) {
    return model === provider || model.startsWith(`${provider}/`) ? model : `${provider}/${model}`;
}
/** The provider list, shared by the menu and provider hooks. */
function buildProviderButtons(params) {
    const providers = Array.isArray(params?.providers) ? params.providers : [];
    const buttons = [];
    for (const provider of providers) {
        const id = typeof provider?.id === 'string' ? provider.id.trim() : '';
        if (!id)
            continue;
        const count = typeof provider?.count === 'number' ? provider.count : undefined;
        buttons.push({
            label: count === undefined ? id : `${id} (${count})`,
            prompt: `/models ${id}`,
        });
    }
    return buttons;
}
/**
 * The provider list shown by `/models` (and by the bare `/model` picker).
 */
function buildFeishuModelsMenuChannelData(params) {
    const providers = Array.isArray(params?.providers) ? params.providers : [];
    const card = buildProviderCard({ providers, currentModel: params?.currentModel });
    return withFeishuCard(card) ?? (buildProviderButtons(params).length ? withFeishuButtons(buildProviderButtons(params)) : null);
}
exports.buildFeishuModelsMenuChannelData = buildFeishuModelsMenuChannelData;
/** Alias of {@link buildFeishuModelsMenuChannelData} used by core's provider hook. */
function buildFeishuModelsProviderChannelData(params) {
    return buildFeishuModelsMenuChannelData(params);
}
exports.buildFeishuModelsProviderChannelData = buildFeishuModelsProviderChannelData;
/**
 * The provider list shown by `/models add <provider>`.
 */
function buildFeishuModelsAddProviderChannelData(params) {
    const providers = Array.isArray(params?.providers) ? params.providers : [];
    const buttons = [];
    for (const provider of providers) {
        const id = typeof provider?.id === 'string' ? provider.id.trim() : '';
        if (!id)
            continue;
        buttons.push({ label: id, prompt: `/models add ${id}` });
    }
    return buttons.length > 0 ? withFeishuButtons(buttons) : null;
}
exports.buildFeishuModelsAddProviderChannelData = buildFeishuModelsAddProviderChannelData;
/**
 * The model list for one provider, with pagination and a back button.
 */
function buildFeishuModelsListChannelData(params) {
    const provider = typeof params?.provider === 'string' ? params.provider.trim() : '';
    const models = Array.isArray(params?.models) ? params.models : [];
    if (!provider || models.length === 0) {
        return withFeishuButtons([{ label: '« Back', prompt: '/models providers' }], 1);
    }
    const pageSize = typeof params?.pageSize === 'number' && params.pageSize > 0 ? params.pageSize : 8;
    const totalPages = Math.max(1, typeof params?.totalPages === 'number' ? params.totalPages : 1);
    const currentPage = Math.min(Math.max(1, typeof params?.currentPage === 'number' ? params.currentPage : 1), totalPages);
    const currentModel = typeof params?.currentModel === 'string' ? params.currentModel.trim() : '';
    const modelNames = params?.modelNames instanceof Map ? params.modelNames : undefined;
    const startIndex = (currentPage - 1) * pageSize;
    const pageModels = models.slice(startIndex, startIndex + pageSize);
    const buttons = [];
    for (const model of pageModels) {
        const modelId = typeof model === 'string' ? model.trim() : '';
        if (!modelId)
            continue;
        // A model id may itself contain slashes (e.g. a vendor/model pair under a
        // gateway provider), so only skip the prefix when it is already there.
        const qualified = modelId === provider || modelId.startsWith(`${provider}/`)
            ? modelId
            : `${provider}/${modelId}`;
        const displayLabel = modelNames?.get(qualified) ?? modelId;
        // Same comparison the Telegram picker uses: a provider-qualified
        // selection matches `provider/model`, a bare one matches `model`.
        const isCurrent = currentModel.length > 0
            && currentModel === (currentModel.includes('/') ? qualified : modelId);
        buttons.push({
            label: isCurrent ? `${displayLabel} ✓` : displayLabel,
            prompt: `/model ${qualified} -s`,
        });
    }
    if (totalPages > 1) {
        if (currentPage > 1) {
            buttons.push({ label: '◀ Prev', prompt: `/models ${provider} ${currentPage - 1}` });
        }
        if (currentPage < totalPages) {
            buttons.push({ label: 'Next ▶', prompt: `/models ${provider} ${currentPage + 1}` });
        }
    }
    buttons.push({ label: '« Back', prompt: '/models providers' });
    const navigation = buttons
        .filter((button) => button.prompt.startsWith('/models'))
        .map((button) => ({ label: button.label, command: button.prompt }));
    const card = buildModelCard({
        provider,
        models: pageModels,
        currentModel,
        providers: params?.providers,
        lockedProvider: params?.providerLocked ? provider : undefined,
        navigation,
    });
    return withFeishuCard(card) ?? withFeishuButtons(buttons, 1);
}
exports.buildFeishuModelsListChannelData = buildFeishuModelsListChannelData;
/**
 * The "Browse providers" button shown with the bare `/model` reply.
 */
function buildFeishuModelBrowseChannelData() {
    return withFeishuButtons([{ label: 'Browse providers', prompt: '/models providers' }], 1);
}
exports.buildFeishuModelBrowseChannelData = buildFeishuModelBrowseChannelData;
exports.MP_PROVIDER_PREFIX = MP_PROVIDER_PREFIX;
exports.MP_MODEL_PREFIX = MP_MODEL_PREFIX;
exports.buildModelCard = buildModelCard;
exports.buildDoneCard = buildDoneCard;
exports.buildProviderCard = buildProviderCard;
