"use strict";
/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Default values and resolution logic for the Feishu card footer configuration.
 *
 * Each boolean flag controls whether a particular metadata item is displayed
 * in the card footer (e.g. elapsed time, model name).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_FOOTER_CONFIG = void 0;
exports.resolveFooterConfig = resolveFooterConfig;
// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------
/**
 * The default footer configuration.
 *
 * By default every metadata item is shown (status, elapsed time, tokens,
 * cache, context, model, provider, cost). Set an item to `false` to hide it.
 */
exports.DEFAULT_FOOTER_CONFIG = {
    status: true,
    elapsed: true,
    tokens: true,
    cache: true,
    context: true,
    model: true,
    provider: true,
    cost: true,
    costCurrency: 'CNY',
    costRate: 7.0,
    thinking: true,
    quota: true,
    quotaTtlMs: 60000,
    peak: true,
    latency: true,
    speed: true,
};
// ---------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------
/**
 * Merge a partial footer configuration with `DEFAULT_FOOTER_CONFIG`.
 *
 * Fields present in the input take precedence; anything absent falls back
 * to the default value.
 */
function resolveFooterConfig(cfg) {
    if (!cfg)
        return { ...exports.DEFAULT_FOOTER_CONFIG };
    return {
        status: cfg.status ?? exports.DEFAULT_FOOTER_CONFIG.status,
        elapsed: cfg.elapsed ?? exports.DEFAULT_FOOTER_CONFIG.elapsed,
        tokens: cfg.tokens ?? exports.DEFAULT_FOOTER_CONFIG.tokens,
        cache: cfg.cache ?? exports.DEFAULT_FOOTER_CONFIG.cache,
        context: cfg.context ?? exports.DEFAULT_FOOTER_CONFIG.context,
        model: cfg.model ?? exports.DEFAULT_FOOTER_CONFIG.model,
        provider: cfg.provider ?? exports.DEFAULT_FOOTER_CONFIG.provider,
        cost: cfg.cost ?? exports.DEFAULT_FOOTER_CONFIG.cost,
        costCurrency: cfg.costCurrency ?? exports.DEFAULT_FOOTER_CONFIG.costCurrency,
        costRate: cfg.costRate ?? exports.DEFAULT_FOOTER_CONFIG.costRate,
        thinking: cfg.thinking ?? exports.DEFAULT_FOOTER_CONFIG.thinking,
        quota: cfg.quota ?? exports.DEFAULT_FOOTER_CONFIG.quota,
        quotaTtlMs: cfg.quotaTtlMs ?? exports.DEFAULT_FOOTER_CONFIG.quotaTtlMs,
        peak: cfg.peak ?? exports.DEFAULT_FOOTER_CONFIG.peak,
        latency: cfg.latency ?? exports.DEFAULT_FOOTER_CONFIG.latency,
        speed: cfg.speed ?? exports.DEFAULT_FOOTER_CONFIG.speed,
    };
}
