import { parseSubscription } from "@subboost/core/parser";
import {
  buildSourceNodesSnapshot,
  diffSourceNodesSnapshot,
  type SourceImportDiff,
} from "@subboost/core/subscription/source-node-refresh";
import {
  hasClientUpdatePlaceholderError,
  looksLikeClientUpdatePlaceholderNodes,
} from "@subboost/core/parser/placeholder";
import {
  createSubscriptionImportErrorInfo,
  inferSubscriptionImportErrorCategory,
  sanitizePublicErrorText,
  type SubscriptionImportErrorInfo,
} from "@subboost/core/subscription/import-error";
import { tryNormalizeSubscriptionUrlInput } from "@subboost/core/subscription/url-input";
import type { ParseResult, ParsedNode } from "@subboost/core/types/node";
import { shouldTryClashMetaForV2raynPayload } from "./fetch-profile-heuristics";
import { SUBSCRIPTION_IMPORT_USER_AGENTS } from "./user-agents";

export type SourceImportPurpose = "content" | "userinfo";

export type SourceImportTransportRequest = {
  url: string;
  userAgent: string;
  purpose: SourceImportPurpose;
  timeoutMs: number;
  maxBytes: number;
};

export type SourceImportTransportResult = {
  ok: boolean;
  content?: string;
  headers?: Record<string, string>;
  error?: string;
  errorInfo?: SubscriptionImportErrorInfo | null;
  responseStatus?: number;
  publicReason?: string | null;
};

export type SourceImportRequest = {
  url: string;
  userinfoUrl?: string;
  userinfoUserAgent?: string;
  /**
   * 导入差异对比（Wave 2 E，可选）：调用方传入该源上一版已有的节点，
   * 成功时返回新旧节点的差异摘要；不传则不计算差异。
   * sourceId 仅用于给差异/快照打上来源标记，不参与抓取。
   */
  sourceId?: string;
  previousNodes?: ParsedNode[];
};

export type SourceImportSuccess = {
  ok: true;
  content: string;
  headers: Record<string, string>;
  parsedNodes: ParsedNode[];
  parseErrors: string[];
  /** 成功抓取的 HTTP 状态码（供源健康记录 lastFetch.httpStatus 使用）。 */
  responseStatus?: number;
  /** 仅当请求传入 previousNodes 时才有：新增/删除/修改的数量与名字。 */
  diff?: SourceImportDiff;
};

export type SourceImportFailure = {
  ok: false;
  error: string;
  errorInfo: SubscriptionImportErrorInfo;
  responseStatus?: number;
  publicReason?: string | null;
};

export type SourceImportResult = SourceImportSuccess | SourceImportFailure;

export function buildSourceImportParseResult(
  result: Pick<SourceImportSuccess, "parsedNodes" | "parseErrors">
): ParseResult {
  const nodes = result.parsedNodes;
  const errors = result.parseErrors;
  return {
    nodes,
    errors,
    totalParsed: nodes.length,
    totalFailed: errors.length,
  };
}

type ParsedAttempt =
  | {
      ok: true;
      userAgent: string;
      content: string;
      headers: Record<string, string>;
      parsed: ParseResult;
      responseStatus?: number;
    }
  | {
      ok: false;
      userAgent: string;
      error: string;
      errorInfo?: SubscriptionImportErrorInfo | null;
      responseStatus?: number;
      publicReason?: string | null;
    };

function createErrorInfo(message: string, httpStatus?: number): SubscriptionImportErrorInfo {
  return createSubscriptionImportErrorInfo({
    category: inferSubscriptionImportErrorCategory(message),
    message,
    detail: message,
    httpStatus,
  });
}

function isUsableParsedAttempt(attempt: ParsedAttempt): attempt is Extract<ParsedAttempt, { ok: true }> {
  return attempt.ok && attempt.parsed.nodes.length > 0 && !looksLikeClientUpdatePlaceholderNodes(attempt.parsed.nodes);
}

function shouldContinueAfterCleanAttempt(params: {
  attempt: ParsedAttempt;
  currentUserAgent: string;
  nextUserAgent?: string;
}): boolean {
  const { attempt, currentUserAgent, nextUserAgent } = params;
  if (!isUsableParsedAttempt(attempt) || attempt.parsed.errors.length > 0) return true;
  if (
    currentUserAgent === SUBSCRIPTION_IMPORT_USER_AGENTS[0] &&
    nextUserAgent === SUBSCRIPTION_IMPORT_USER_AGENTS[1]
  ) {
    return shouldTryClashMetaForV2raynPayload(attempt.content, attempt.parsed);
  }
  return false;
}

function toFailure(attempt: ParsedAttempt | null, fallback = "获取 url 失败"): SourceImportFailure {
  if (!attempt) {
    return {
      ok: false,
      error: fallback,
      errorInfo: createErrorInfo(fallback),
    };
  }

  if (!attempt.ok) {
    const message = sanitizePublicErrorText(attempt.error) || fallback;
    return {
      ok: false,
      error: message,
      errorInfo: attempt.errorInfo ?? createErrorInfo(message, attempt.responseStatus),
      responseStatus: attempt.responseStatus,
      publicReason: attempt.publicReason ?? null,
    };
  }

  const parseError = attempt.parsed.errors[0] || "未解析到有效节点";
  const message = hasClientUpdatePlaceholderError(attempt.parsed.errors) ||
    looksLikeClientUpdatePlaceholderNodes(attempt.parsed.nodes)
    ? "订阅服务返回了客户端更新提示占位内容，未导入该结果"
    : parseError;
  return {
    ok: false,
    error: message,
    errorInfo: createSubscriptionImportErrorInfo({
      category: "parse",
      message,
      detail: parseError,
    }),
  };
}

function pickBetterAttempt(current: ParsedAttempt | null, next: ParsedAttempt): ParsedAttempt {
  if (!current) return next;
  const currentUsable = isUsableParsedAttempt(current);
  const nextUsable = isUsableParsedAttempt(next);
  if (currentUsable !== nextUsable) return nextUsable ? next : current;
  if (current.ok !== next.ok) return next.ok ? next : current;
  if (!current.ok || !next.ok) return current;
  if (current.parsed.nodes.length !== next.parsed.nodes.length) {
    return next.parsed.nodes.length > current.parsed.nodes.length ? next : current;
  }
  if (current.parsed.errors.length !== next.parsed.errors.length) {
    return next.parsed.errors.length < current.parsed.errors.length ? next : current;
  }
  return current;
}

function normalizeHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers || {})) {
    const normalizedKey = key.toLowerCase().trim();
    if (!normalizedKey || typeof value !== "string") continue;
    out[normalizedKey] = value;
  }
  return out;
}

async function fetchAndParseWithUserAgent(
  url: string,
  userAgent: string,
  options: {
    timeoutMs: number;
    maxBytes: number;
    fetchText: (request: SourceImportTransportRequest) => Promise<SourceImportTransportResult>;
  }
): Promise<ParsedAttempt> {
  const response = await options.fetchText({
    url,
    userAgent,
    purpose: "content",
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes,
  });
  if (!response.ok || typeof response.content !== "string") {
    const message = sanitizePublicErrorText(response.error) || "获取 url 失败";
    return {
      ok: false,
      userAgent,
      error: message,
      errorInfo: response.errorInfo,
      responseStatus: response.responseStatus,
      publicReason: response.publicReason ?? null,
    };
  }

  return {
    ok: true,
    userAgent,
    content: response.content,
    headers: normalizeHeaders(response.headers),
    parsed: parseSubscription(response.content),
    responseStatus: response.responseStatus,
  };
}

async function fetchSupplementalUserInfoHeaders(
  request: SourceImportRequest,
  options: {
    timeoutMs: number;
    maxBytes: number;
    fetchText: (request: SourceImportTransportRequest) => Promise<SourceImportTransportResult>;
  },
  fallbackUrl: string
): Promise<Record<string, string>> {
  if (!request.userinfoUrl && !request.userinfoUserAgent) return {};
  const configuredUrl = request.userinfoUrl
    ? tryNormalizeSubscriptionUrlInput(request.userinfoUrl)
    : null;
  if (request.userinfoUrl && !configuredUrl) return {};

  // 专用 userinfo 地址失效（机场换域名、域名被墙）时不能直接放弃：
  // 回退到订阅主地址再抓一次，很多机场在主地址上同样会带 subscription-userinfo。
  const candidates: string[] = [];
  if (configuredUrl) candidates.push(configuredUrl);
  const normalizedFallbackUrl = tryNormalizeSubscriptionUrlInput(fallbackUrl);
  if (normalizedFallbackUrl && !candidates.includes(normalizedFallbackUrl)) {
    candidates.push(normalizedFallbackUrl);
  }

  const userAgent = request.userinfoUserAgent?.trim() || SUBSCRIPTION_IMPORT_USER_AGENTS[0];
  let firstSuccessfulHeaders: Record<string, string> | null = null;
  for (const url of candidates) {
    const response = await options.fetchText({
      url,
      userAgent,
      purpose: "userinfo",
      timeoutMs: Math.min(options.timeoutMs, 8000),
      maxBytes: options.maxBytes,
    });
    if (!response.ok) continue;
    const headers = normalizeHeaders(response.headers);
    if (headers["subscription-userinfo"]) return headers;
    firstSuccessfulHeaders ??= headers;
  }
  return firstSuccessfulHeaders ?? {};
}

export async function importSubscriptionFromUrl(
  request: SourceImportRequest,
  options: {
    timeoutMs?: number;
    maxBytes?: number;
    userAgents?: readonly string[];
    fetchText: (request: SourceImportTransportRequest) => Promise<SourceImportTransportResult>;
  }
): Promise<SourceImportResult> {
  const url = tryNormalizeSubscriptionUrlInput(request.url);
  if (!url) {
    return {
      ok: false,
      error: "无效的 url 格式",
      errorInfo: createSubscriptionImportErrorInfo({
        category: "format",
        message: "无效的 url 格式",
      }),
    };
  }
  const parsedUrl = new URL(url);
  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    return {
      ok: false,
      error: "只支持 HTTP/HTTPS url",
      errorInfo: createSubscriptionImportErrorInfo({
        category: "format",
        message: "只支持 HTTP/HTTPS url",
      }),
    };
  }

  const timeoutMs = options.timeoutMs ?? 15000;
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const userAgents = options.userAgents?.length ? options.userAgents : SUBSCRIPTION_IMPORT_USER_AGENTS;
  let best: ParsedAttempt | null = null;

  for (let index = 0; index < userAgents.length; index += 1) {
    const userAgent = userAgents[index];
    const attempt = await fetchAndParseWithUserAgent(url, userAgent, {
      timeoutMs,
      maxBytes,
      fetchText: options.fetchText,
    });
    best = pickBetterAttempt(best, attempt);
    if (
      !shouldContinueAfterCleanAttempt({
        attempt,
        currentUserAgent: userAgent,
        nextUserAgent: userAgents[index + 1],
      })
    ) {
      break;
    }
  }

  if (!best || !best.ok || !isUsableParsedAttempt(best)) {
    return toFailure(best);
  }

  const supplementalHeaders = await fetchSupplementalUserInfoHeaders(request, {
    timeoutMs,
    maxBytes,
    fetchText: options.fetchText,
  }, url);

  const diff = Array.isArray(request.previousNodes)
    ? diffSourceNodesSnapshot(
        buildSourceNodesSnapshot(request.sourceId ?? "", request.previousNodes),
        best.parsed.nodes
      )
    : undefined;

  return {
    ok: true,
    content: best.content,
    headers: { ...best.headers, ...supplementalHeaders },
    parsedNodes: best.parsed.nodes,
    parseErrors: best.parsed.errors,
    responseStatus: best.responseStatus,
    ...(diff ? { diff } : {}),
  };
}
