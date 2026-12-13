/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 */
export declare const EXEC_TITLE_REQUIRED_REASON = "exec \u8C03\u7528\u88AB\u62D2\u7EDD\uFF1A\u7F3A\u5C11 title \u53C2\u6570\u3002\u8BF7\u7528 title \u5199\u4E00\u53E5\u4E0D\u8D85\u8FC7 30 \u5B57\u7684\u4E2D\u6587\uFF0C\u8BF4\u660E\u8FD9\u6B21\u64CD\u4F5C\u7684\u76EE\u7684\uFF08\u4F8B\u5982\u300C\u67E5\u770B\u7CFB\u7EDF\u8D1F\u8F7D\u300D\uFF09\uFF0C\u7136\u540E\u91CD\u8BD5\u540C\u4E00\u6761\u547D\u4EE4\u3002";
export declare function shouldBlockMissingTitle(params: {
  toolName?: string;
  params?: Record<string, unknown>;
  sessionKey?: string;
  cfg?: unknown;
  now?: number;
}): { block: true; blockReason: string } | undefined;
export declare function resetExecTitleGate(): void;
