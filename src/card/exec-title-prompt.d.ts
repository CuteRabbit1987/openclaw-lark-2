/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 */
export declare const EXEC_TITLE_RULE = "\u8C03\u7528 exec \u5FC5\u987B\u586B title\uFF1A\u4E00\u53E5\u4E2D\u6587\u8BF4\u660E\u76EE\u7684\uFF0C\u4E0D\u5199\u7A7A\u6CDB\u8BCD\uFF0C\u4E0D\u5199\u5BC6\u94A5\u3002";
export declare function isFeishuSessionKey(sessionKey: unknown): boolean;
export declare function isExecTitlePromptEnabled(cfg: unknown): boolean;
export declare function buildExecTitlePromptResult(params: {
  event?: Record<string, unknown>;
  ctx?: Record<string, unknown>;
  cfg?: unknown;
}): { appendSystemContext: string } | undefined;
