/**
 * SPDX-License-Identifier: MIT
 *
 * Message format for plugin-sent text: a Markdown card (default; direct chats
 * without @-mentions only) or rich-text `post`.
 */
import type { ClawdbotConfig } from 'openclaw/plugin-sdk';
export type MessageFormat = 'card' | 'post';
export declare const CARD_MAX_BYTES: number;
export declare const CARD_MAX_TABLES: number;
export declare function resolveMessageFormat(feishuCfg?: {
    messageFormat?: unknown;
}): MessageFormat;
export declare function hasMention(text?: string): boolean;
export declare function isDirectTargetByPrefix(to?: string): boolean | undefined;
export declare function resolveIsDirectChat(params: {
    cfg: ClawdbotConfig;
    to: string;
    accountId?: string;
    knownChatType?: string;
}): Promise<boolean>;
export declare function shouldSendAsCard(params: {
    cfg: ClawdbotConfig;
    to: string;
    accountId?: string;
    text: string;
    knownChatType?: string;
}): Promise<boolean>;
export declare function buildTextCard(text: string): Record<string, unknown>;
export declare function cardContentBytes(text: string): number;
export declare function splitTextForCards(text: string): Array<{
    text: string;
    fitsCard: boolean;
}>;
export declare function isCardFallbackError(err: unknown): boolean;
