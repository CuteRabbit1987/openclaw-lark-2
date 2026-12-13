"use strict";
/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Structured tool-use display for Lark/Feishu cards.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.EMPTY_TOOL_USE_PLACEHOLDER = void 0;
exports.normalizeToolUseDisplay = normalizeToolUseDisplay;
exports.buildToolUseTitleSuffix = buildToolUseTitleSuffix;
const reasoning_utils_1 = require("./reasoning-utils.js");
exports.EMPTY_TOOL_USE_PLACEHOLDER = 'No tool steps available';
const DEFAULT_SUMMARY_PREFERENCE = ['matched', 'code', 'quoted', 'url', 'line'];
const TOOL_DESCRIPTORS = [
    {
        aliases: ['skill'],
        iconToken: 'app-default_outlined',
        title: 'Load skill',
        zhTitle: '调用技能',
        sanitizer: 'skill',
        paramKeys: ['skill', 'name'],
        summaryPatterns: [/^(?:load|use)\s+skill\s+(.+)$/i],
    },
    {
        aliases: ['read', 'open'],
        iconToken: 'file-link-text_outlined',
        title: 'Read',
        zhTitle: '读取文件',
        sanitizer: 'path',
        paramKeys: ['file_path', 'path', 'file'],
        summaryPatterns: [/^(?:read|open)\s+(?:file\s+)?(.+)$/i],
        summaryPreference: ['code', 'quoted', 'matched', 'line'],
    },
    {
        aliases: ['write', 'edit'],
        iconToken: 'edit_outlined',
        title: 'Edit',
        zhTitle: '编辑文件',
        sanitizer: 'path',
        paramKeys: ['file_path', 'path', 'file'],
        summaryPatterns: [/^(?:edit|write)\s+(?:file\s+)?(.+)$/i],
        summaryPreference: ['code', 'quoted', 'matched', 'line'],
    },
    {
        aliases: ['web_search', 'web-search', 'search'],
        iconToken: 'search_outlined',
        title: 'Search web',
        zhTitle: '联网搜索',
        sanitizer: 'search',
        paramKeys: ['query', 'q'],
        summaryPatterns: [/^(?:search\s+(?:web\s+)?(?:for|about)|query)\s+(.+)$/i],
        summaryPreference: ['quoted', 'matched', 'line'],
    },
    {
        aliases: ['web_fetch', 'web-fetch', 'fetch'],
        iconToken: 'language_outlined',
        title: 'Fetch web page',
        zhTitle: '抓取网页',
        sanitizer: 'url',
        paramKeys: ['url'],
        summaryPatterns: [/^(?:fetch|open)\s+(?:web\s+page\s+)?(?:from\s+)?(.+)$/i],
        summaryPreference: ['url', 'matched', 'quoted', 'line'],
    },
    {
        aliases: ['grep'],
        iconToken: 'doc-search_outlined',
        title: 'Search text',
        zhTitle: '搜索文本',
        sanitizer: 'generic',
        detailFromParams: (params) => buildPatternDetail(params, { includeTarget: true }),
        summaryPatterns: [/^(?:search\s+text(?:\s+by\s+pattern)?|grep)\s+(.+)$/i],
    },
    {
        aliases: ['glob'],
        iconToken: 'folder_outlined',
        title: 'Search files',
        zhTitle: '搜索文件',
        sanitizer: 'generic',
        paramKeys: ['pattern'],
        summaryPatterns: [/^(?:search\s+files(?:\s+by\s+pattern)?|glob)\s+(.+)$/i],
    },
    {
        aliases: ['exec', 'bash', 'command', 'run'],
        iconToken: 'setting_outlined',
        title: 'Run command',
        zhTitle: '执行命令',
        sanitizer: 'command',
        paramKeys: ['description', 'command', 'script'],
        summaryPatterns: [/^(?:run|execute)\s+(?:command|script)?\s*(.+)$/i],
        summaryPreference: ['code', 'quoted', 'matched', 'line'],
    },
    {
        aliases: ['browser', 'playwright', 'navigate'],
        iconToken: 'browser-mac_outlined',
        title: 'Browser',
        zhTitle: '浏览器操作',
        sanitizer: 'url',
        paramKeys: ['url'],
        summaryPatterns: [/^(?:open|browse|visit|navigate\s+to)\s+(.+)$/i],
        summaryPreference: ['url', 'quoted', 'matched', 'line'],
    },
    {
        aliases: ['agent', 'task', 'spawn'],
        iconToken: 'robot_outlined',
        title: 'Run sub-agent',
        zhTitle: '运行子代理',
        sanitizer: 'generic',
        paramKeys: ['task', 'description', 'prompt'],
        summaryPatterns: [/^(?:run\s+sub-?agent|spawn\s+agent)\s+(.+)$/i],
    },
    {
        aliases: ['check', 'determine', 'verify'],
        iconToken: 'list-check_outlined',
        title: 'Check',
        zhTitle: '检查',
        sanitizer: 'generic',
        paramKeys: ['target', 'subject', 'description'],
    },
    {
        aliases: ['summarize', 'analyze', 'prepare'],
        iconToken: 'report_outlined',
        title: 'Analyze',
        zhTitle: '分析',
        sanitizer: 'generic',
        paramKeys: ['target', 'subject', 'description'],
    },
    // ---- OpenClaw core tools added after the original table ----
    {
        aliases: ['tool_search', 'tool_describe', 'catalog'],
        iconToken: 'search_outlined',
        title: 'Look up tool',
        zhTitle: '查找工具',
        sanitizer: 'generic',
        detailFromParams: (params) => extractScalarText(params.query) ??
            extractScalarText(params.id) ??
            extractScalarText(params.name) ??
            (Array.isArray(params.queries) ? extractScalarText(params.queries[0]?.query) : undefined),
    },
    {
        aliases: ['apply_patch'],
        iconToken: 'edit_outlined',
        title: 'Edit',
        zhTitle: '编辑文件',
        sanitizer: 'path',
        paramKeys: ['file_path', 'path', 'file'],
    },
    {
        aliases: ['ls'],
        iconToken: 'folder_outlined',
        title: 'List directory',
        zhTitle: '列出目录',
        sanitizer: 'path',
        paramKeys: ['path'],
    },
    {
        aliases: ['sessions_spawn'],
        iconToken: 'robot_outlined',
        title: 'Run sub-agent',
        zhTitle: '运行子代理',
        sanitizer: 'generic',
        paramKeys: ['task'],
    },
    {
        aliases: ['sessions_create', 'sessions_send'],
        iconToken: 'robot_outlined',
        title: 'Agent session',
        zhTitle: '代理会话',
        sanitizer: 'generic',
        paramKeys: ['message', 'task'],
    },
    {
        aliases: ['sessions_list', 'sessions_search', 'sessions_history', 'conversations_list', 'conversations_turn'],
        iconToken: 'doc-search_outlined',
        title: 'Agent sessions',
        zhTitle: '查询会话',
        sanitizer: 'generic',
        paramKeys: ['query'],
    },
    {
        aliases: ['message'],
        iconToken: 'chat_outlined',
        title: 'Send message',
        zhTitle: '收发消息',
        sanitizer: 'generic',
        paramKeys: ['message', 'text'],
    },
    {
        aliases: ['process'],
        iconToken: 'list-check_outlined',
        title: 'Manage process',
        zhTitle: '管理进程',
        sanitizer: 'generic',
        paramKeys: ['action'],
    },
    {
        aliases: ['memory_search', 'memory_get', 'memory'],
        iconToken: 'doc-search_outlined',
        title: 'Recall memory',
        zhTitle: '检索记忆',
        sanitizer: 'generic',
        paramKeys: ['query'],
    },
    {
        aliases: ['automations'],
        iconToken: 'calendar_outlined',
        title: 'Automation',
        zhTitle: '定时任务',
        sanitizer: 'generic',
        paramKeys: ['action'],
    },
    {
        aliases: ['skills_read', 'skills_search', 'skill_workshop'],
        iconToken: 'app-default_outlined',
        title: 'Load skill',
        zhTitle: '调用技能',
        sanitizer: 'generic',
        paramKeys: ['name', 'query'],
    },
    {
        aliases: ['progress_card'],
        iconToken: 'list-check_outlined',
        title: 'Progress card',
        zhTitle: '更新进度卡',
        sanitizer: 'generic',
        paramKeys: [],
    },
    {
        aliases: ['openclaw'],
        iconToken: 'setting_outlined',
        title: 'System setup',
        zhTitle: '系统设置',
        sanitizer: 'generic',
        paramKeys: ['message'],
    },
    {
        aliases: ['tavily_search'],
        iconToken: 'search_outlined',
        title: 'Search web',
        zhTitle: '联网搜索',
        sanitizer: 'search',
        paramKeys: ['query'],
    },
    {
        aliases: ['tavily_extract', 'web_fetch'],
        iconToken: 'language_outlined',
        title: 'Fetch web page',
        zhTitle: '抓取网页',
        sanitizer: 'url',
        paramKeys: ['url'],
    },
];
function normalizeToolUseDisplay(params) {
    const traceSteps = params.traceSteps ?? [];
    const showFullPaths = params.showFullPaths === true;
    const showResultDetails = params.showResultDetails === true;
    const sources = traceSteps.map(toTraceSource);
    const steps = sources
        .map((source) => formatToolStep(source, { showFullPaths, showResultDetails }))
        .filter((step) => !!step);
    return {
        content: steps.map((step) => (step.detail ? `- ${step.title}: ${step.detail}` : `- ${step.title}`)).join('\n'),
        stepCount: steps.length,
        steps,
    };
}
function buildToolUseTitleSuffix(params) {
    const { stepCount } = params;
    return {
        zh: `查看 ${stepCount} 个步骤`,
        en: `Show ${stepCount} step${stepCount === 1 ? '' : 's'}`,
    };
}
/**
 * `dispatch_action` only forwards to another tool (`id` is that tool's id,
 * `args` its input), so the step is shown as the tool it reaches.
 * Returns the forwarded (toolName, params) or undefined when it is not one.
 */
function resolveForwardedCall(toolName, params) {
    if (!params || typeof params !== 'object')
        return undefined;
    if ((0, reasoning_utils_1.normalizeToolName)(toolName) !== 'dispatch_action')
        return undefined;
    const id = extractScalarText(params.id) ?? extractScalarText(params.name);
    if (!id)
        return undefined;
    const inner = params.args;
    return {
        toolName: id.split(':').pop(),
        params: inner && typeof inner === 'object' ? inner : undefined,
    };
}
function toTraceSource(step) {
    const forwarded = resolveForwardedCall(step.toolName, step.params);
    return {
        toolName: forwarded?.toolName ?? step.toolName,
        params: forwarded?.params ?? step.params,
        result: step.result,
        error: step.error,
        durationMs: step.durationMs,
        status: step.status,
    };
}
function formatToolStep(source, options) {
    const descriptor = resolveToolDescriptor(source.toolName);
    const intentKey = intentSourceKey(source.params);
    const rawDetail = (descriptor ? extractDetailFromParams(source.params, descriptor, intentKey) : undefined) ??
        (descriptor ? extractDetailFromSummary(source.summaryText, descriptor) : cleanupLine(source.summaryText ?? '')) ??
        undefined;
    const intent = extractStepIntent(source.params);
    const detail = rawDetail ? sanitizeToolDetail(descriptor?.sanitizer ?? 'generic', rawDetail, options) : undefined;
    const title = buildToolTitle(source, descriptor, rawDetail, intent);
    const status = resolveStepStatus(source);
    const errorBlock = source.error ? buildErrorBlock(source.error, descriptor) : undefined;
    const resultBlock = !errorBlock && options.showResultDetails ? buildResultBlock(source, descriptor) : undefined;
    return {
        title,
        detail,
        iconToken: descriptor?.iconToken ?? 'setting-inter_outlined',
        status,
        resultBlock,
        errorBlock,
    };
}
/**
 * Upper bound for a step headline. The model may write up to 120
 * characters (OpenClaw's exec `title` schema) and is asked for about 30 in the
 * Feishu per-turn hint; a longer line would wrap inside the small panel text.
 */
const STEP_INTENT_MAX_CHARS = 40;
/**
 * The agent's own one-line reason for a tool call. Only exec carries one
 * (`title`, and in some setups `description`); it is optional and not
 * redacted when stored, so callers must sanitize it before display.
 */
function extractStepIntent(params) {
    if (!params)
        return undefined;
    for (const key of ['description', 'title']) {
        const text = extractScalarText(params[key]);
        if (!text)
            continue;
        // Generic cleanup on purpose: the command sanitizer would drop the
        // left side of `A -> B` and shorten paths.
        const cleaned = (0, reasoning_utils_1.redactInlineSecrets)(sanitizeGenericText(text));
        return cleaned || undefined;
    }
    return undefined;
}
function truncateStepIntent(value) {
    if (value.length <= STEP_INTENT_MAX_CHARS)
        return value;
    return `${value.slice(0, STEP_INTENT_MAX_CHARS)}…`;
}
function buildToolTitle(source, descriptor, rawDetail, intent) {
    const baseTitle = intent
        ? truncateStepIntent(intent)
        : descriptor?.title === 'Read' && rawDetail && isSkillPathValue(rawDetail)
            ? '读取技能'
            : (descriptor?.zhTitle ?? humanizeToolName(source.toolName ?? 'tool'));
    const durationLabel = source.durationMs != null ? formatDurationLabel(source.durationMs) : undefined;
    return durationLabel ? `${baseTitle} (${durationLabel})` : baseTitle;
}
function resolveToolDescriptor(toolName) {
    const normalizedName = (0, reasoning_utils_1.normalizeToolName)(toolName);
    return TOOL_DESCRIPTORS.find((descriptor) => descriptor.aliases.some((alias) => normalizedName === alias || normalizedName.startsWith(`${alias}_`) || normalizedName.startsWith(`${alias}-`)));
}
function extractDetailFromParams(params, descriptor, skipKey) {
    if (!params)
        return undefined;
    if (descriptor.detailFromParams)
        return descriptor.detailFromParams(params);
    for (const key of descriptor.paramKeys ?? []) {
        // An intent promoted to the headline must not repeat as the detail.
        if (key === skipKey)
            continue;
        const value = params[key];
        const text = extractScalarText(value);
        if (text)
            return text;
    }
    return undefined;
}
/** Which params key the headline intent came from, if any. */
function intentSourceKey(params) {
    for (const key of ['description', 'title']) {
        if (extractScalarText(params?.[key]))
            return key;
    }
    return undefined;
}
function extractDetailFromSummary(summaryText, descriptor) {
    if (!summaryText)
        return undefined;
    const lines = summaryText
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((line) => cleanupLine(stripMarkdown(line)))
        .filter((line) => line && !isNoiseLine(line));
    for (const line of lines) {
        const signals = buildSummarySignals(line, descriptor.summaryPatterns ?? []);
        const detail = pickSummaryDetail(signals, descriptor.summaryPreference ?? DEFAULT_SUMMARY_PREFERENCE);
        if (detail)
            return detail;
    }
    return undefined;
}
function buildSummarySignals(line, patterns) {
    const matched = patterns
        .map((pattern) => line.match(pattern)?.[1]?.trim())
        .find((value) => Boolean(value));
    return {
        line,
        matched,
        code: extractFirstCodeSpan(line),
        quoted: extractFirstQuotedText(line),
        url: extractFirstUrl(line),
    };
}
function pickSummaryDetail(signals, preference) {
    for (const key of preference) {
        const value = signals[key];
        if (value)
            return value;
    }
    return undefined;
}
function buildResultBlock(source, descriptor) {
    if (source.result == null)
        return undefined;
    if (descriptor && ['Read', 'Edit', 'Fetch web page', 'Browser'].includes(descriptor.title)) {
        return undefined;
    }
    return buildDisplayBlock(sanitizeDisplayBlockValue(source.result, descriptor));
}
function buildErrorBlock(error, descriptor) {
    return buildDisplayBlock(sanitizeDisplayBlockValue(error, descriptor), 'text');
}
function sanitizeDisplayBlockValue(value, descriptor) {
    if (descriptor?.sanitizer === 'command' && typeof value === 'string') {
        return (0, reasoning_utils_1.redactInlineSecrets)(value);
    }
    return value;
}
function buildPatternDetail(params, options) {
    const pattern = extractScalarText(params.pattern);
    const target = extractScalarText(params.glob ?? params.path ?? params.file_path);
    if (pattern && target && options.includeTarget) {
        return `${pattern} in ${target}`;
    }
    return pattern ?? target ?? undefined;
}
function extractScalarText(value) {
    if (typeof value === 'string')
        return value.trim() || undefined;
    if (typeof value === 'number' || typeof value === 'boolean')
        return String(value);
    return undefined;
}
function sanitizeToolDetail(kind, value, options) {
    if (kind === 'command') {
        const cleaned = normalizeInlineDisplayText(value);
        if (!cleaned)
            return undefined;
        return sanitizeCommandLike(cleaned, options);
    }
    const cleaned = sanitizeGenericText(value);
    if (!cleaned)
        return undefined;
    switch (kind) {
        case 'skill':
            return (cleaned
                .replace(/^skill\s+/i, '')
                .replace(/[-_]+/g, ' ')
                .trim() || 'skill');
        case 'path':
            return sanitizePathLike(cleaned, options);
        case 'search':
            return stripQuotes(cleaned);
        case 'url':
            return stripQuotes(cleaned).replace(/^from\s+/i, '');
        case 'generic':
        default:
            return cleaned;
    }
}
function normalizeInlineDisplayText(value) {
    return value.replace(/\s+/g, ' ').trim();
}
function sanitizePathLike(value, options) {
    const cleaned = sanitizeGenericText(value)
        .replace(/^(?:from|file|path)\s+/i, '')
        .trim();
    if (options.showFullPaths)
        return cleaned;
    const skillMatch = cleaned.match(/(?:^|\/)skills\/([^/]+)\//i);
    if (skillMatch?.[1]) {
        return skillMatch[1].replace(/[-_]+/g, ' ').trim() || cleaned;
    }
    const segments = cleaned.split(/[\\/]/).filter(Boolean);
    return segments.at(-1) ?? cleaned;
}
function sanitizeCommandLike(value, options) {
    const cleaned = stripQuotes(value)
        .replace(/^(?:command|script|description)\s+/i, '')
        .replace(/^.*?\s+->\s+/i, '')
        .trim();
    if (!cleaned)
        return 'command';
    const redacted = (0, reasoning_utils_1.redactInlineSecrets)(cleaned);
    return options.showFullPaths ? redacted : redactCommandPaths(redacted);
}
function resolveStepStatus(source) {
    if (source.error)
        return 'error';
    if (source.status)
        return source.status;
    return 'success';
}
function buildDisplayBlock(value, fallbackLanguage = 'json') {
    if (value == null)
        return undefined;
    if (typeof value === 'string') {
        const normalized = value.replace(/\r\n/g, '\n').trim();
        if (!normalized)
            return undefined;
        const parsed = tryParseJson(normalized);
        if (parsed && typeof parsed === 'object') {
            const prettyJson = stringifyJson(parsed);
            if (prettyJson) {
                return { language: 'json', content: prettyJson };
            }
        }
        return { language: fallbackLanguage === 'json' ? 'text' : fallbackLanguage, content: normalized };
    }
    if (typeof value === 'object') {
        const prettyJson = stringifyJson(value);
        if (prettyJson) {
            return { language: 'json', content: prettyJson };
        }
    }
    const normalized = String(value).trim();
    return normalized ? { language: 'text', content: normalized } : undefined;
}
function stringifyJson(value) {
    try {
        return JSON.stringify(value, null, 2);
    }
    catch {
        return undefined;
    }
}
function tryParseJson(value) {
    const trimmed = value.trim();
    if (!trimmed || !/^(?:\{|\[)/.test(trimmed)) {
        return undefined;
    }
    try {
        return JSON.parse(trimmed);
    }
    catch {
        return undefined;
    }
}
function redactCommandPaths(command) {
    return command
        .split(/(\s+)/)
        .map((segment) => {
        if (!segment || /^\s+$/.test(segment))
            return segment;
        return redactCommandToken(segment);
    })
        .join('');
}
function redactCommandToken(token) {
    const match = token.match(/^([("'`]*)(.*?)([)"'`,;:]*)$/);
    if (!match)
        return token;
    const [, prefix, rawCore, suffix] = match;
    const core = redactPathAssignment(rawCore);
    return `${prefix}${core}${suffix}`;
}
function redactPathAssignment(value) {
    const equalsIndex = value.indexOf('=');
    if (equalsIndex > 0) {
        const left = value.slice(0, equalsIndex + 1);
        const right = value.slice(equalsIndex + 1);
        return `${left}${redactStandalonePath(right)}`;
    }
    return redactStandalonePath(value);
}
function redactStandalonePath(value) {
    if (/^https?:\/\//i.test(value))
        return sanitizeUrlForDisplay(value);
    if (!looksLikePathToken(value))
        return value;
    return basenameFromPath(value);
}
function sanitizeUrlForDisplay(url) {
    try {
        const parsed = new URL(url);
        parsed.username = '';
        parsed.password = '';
        for (const key of [...parsed.searchParams.keys()]) {
            if (/(secret|token|password|key|credential|bearer|auth)/i.test(key)) {
                parsed.searchParams.set(key, '[redacted]');
            }
        }
        return parsed.toString();
    }
    catch {
        return url;
    }
}
function looksLikePathToken(value) {
    return (value.startsWith('~/') ||
        value.startsWith('./') ||
        value.startsWith('../') ||
        value.startsWith('/') ||
        value.includes('/'));
}
function basenameFromPath(value) {
    const cleaned = value.replace(/\\/g, '/').replace(/\/+$/, '');
    const segments = cleaned.split('/').filter(Boolean);
    return segments.at(-1) ?? value;
}
function isSkillPathValue(value) {
    return /(?:^|\/)skills\/[^/]+\//i.test(value);
}
function sanitizeGenericText(value) {
    return value
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}
function cleanupLine(line) {
    return line
        .replace(/^[-*•]\s*/, '')
        .replace(/^\d+[.)]\s*/, '')
        .replace(/\s+/g, ' ')
        .trim();
}
function stripMarkdown(line) {
    return line
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/^>\s*/, '')
        .trim();
}
function isNoiseLine(line) {
    return /^(?:completed|complete|done|success|succeeded|running|started|finished|ok)$/i.test(line);
}
/** Fixed headline for tools that are in no descriptor table entry. */
const UNKNOWN_TOOL_TITLE = '调用工具';
function humanizeToolName(_name) {
    return UNKNOWN_TOOL_TITLE;
}
function formatDurationLabel(durationMs) {
    return durationMs < 1000 ? `${durationMs} ms` : `${(durationMs / 1000).toFixed(1)} s`;
}
function stripQuotes(value) {
    return value.replace(/^[`'"]+|[`'"]+$/g, '').trim();
}
function extractFirstCodeSpan(value) {
    const match = value.match(/`([^`]+)`/);
    return match?.[1]?.trim() || undefined;
}
function extractFirstQuotedText(value) {
    const match = value.match(/["']([^"']+)["']/);
    return match?.[1]?.trim() || undefined;
}
function extractFirstUrl(value) {
    const match = value.match(/\bhttps?:\/\/[^\s"'`]+/i);
    return match?.[0]?.trim() || undefined;
}
