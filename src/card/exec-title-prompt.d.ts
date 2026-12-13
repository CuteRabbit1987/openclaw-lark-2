/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 */
export declare const EXEC_TITLE_RULE = "调用 exec 时必须填写 title 参数：用一句简短的中文说明这次操作的目的（不超过 30 字），不要写「执行命令」这类空泛的词，也不要在标题里写密钥。";
export declare function isFeishuSessionKey(sessionKey: unknown): boolean;
export declare function isExecTitlePromptEnabled(cfg: unknown): boolean;
export declare function buildExecTitlePromptResult(params: {
  event?: Record<string, unknown>;
  ctx?: Record<string, unknown>;
  cfg?: unknown;
}): { appendSystemContext: string } | undefined;
