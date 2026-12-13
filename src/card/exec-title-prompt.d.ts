/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 */
export declare const EXEC_TITLE_RULE = "调用 exec 必须填 title（必填）：一句不超过 30 字的中文目的说明，如「查看系统负载」；不写「执行命令」，不写密钥，缺失会被拒绝。";
export declare function isFeishuSessionKey(sessionKey: unknown): boolean;
export declare function isExecTitlePromptEnabled(cfg: unknown): boolean;
export declare function buildExecTitlePromptResult(params: {
  event?: Record<string, unknown>;
  ctx?: Record<string, unknown>;
  cfg?: unknown;
}): { appendSystemContext: string } | undefined;
