import {
  sanitizePublicErrorText,
  type SubscriptionImportErrorCategory,
} from "@subboost/core/subscription/import-error";

/**
 * 订阅源抓取健康状态模块（Wave 2 D 路：源健康状态与刷新诊断）。
 *
 * 每个订阅源在 `SavedSource.lastFetch` 上记录最近一次抓取的健康信息，
 * 随订阅配置一起持久化；UI 用 `SourceHealthBadge` / `SourceHealthDetails`
 *（packages/ui/src/product/subscription/source-health-badge.tsx）展示。
 *
 * 语义约定：
 * - `nodeCount` 是该源当前保留的节点数。抓取成功时为本次抓到的节点数；
 *   抓取失败时旧节点会被保留（刷新不丢旧节点），因此记为上次保留的数量，
 *   `nodeCountChange` 为 0，而不是“归零”。
 * - `nodeCountChange` 只有在知道上次节点数时才记录（首次抓取不写）。
 * - `useProxyProviders` 的源不在 SubBoost 内拉取节点，本次不记录健康，
 *   保留上一次的值。
 */

export type SourceFetchStatus = "healthy" | "failed";

/** UI 展示用的三态：无健康记录即“从未抓取”。 */
export type SourceHealthStatus = SourceFetchStatus | "never_fetched";

export type SourceFetchHealth = {
  status: SourceFetchStatus;
  /** 最近一次抓取完成的毫秒级时间戳（Date.now()）。 */
  lastFetchedAt: number;
  /** 最近一次抓取的 HTTP 状态码；静态源（yaml/nodes）没有 HTTP 抓取，不写。 */
  httpStatus?: number;
  /** 最近一次抓取耗时（毫秒）。 */
  durationMs: number;
  /** 该源当前保留的节点数（见文件头语义约定）。 */
  nodeCount: number;
  /** 本次节点数相对上次的变化（新增为正、减少为负）；首次抓取不写。 */
  nodeCountChange?: number;
  /** 最后一次失败的可读原因（已脱敏、截断，不含原始堆栈与密钥）。 */
  error?: string;
  errorCategory?: SubscriptionImportErrorCategory;
  /** 失败时给用户的下一步操作建议；成功时不写。 */
  suggestion?: string;
};

export function resolveSourceHealthStatus(
  health: SourceFetchHealth | undefined | null
): SourceHealthStatus {
  if (!health || typeof health !== "object") return "never_fetched";
  return health.status === "failed" ? "failed" : "healthy";
}

const MAX_ERROR_TEXT_LENGTH = 500;

function toFiniteInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.floor(value);
}

function normalizeErrorText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const sanitized = sanitizePublicErrorText(value);
  if (!sanitized) return undefined;
  return sanitized.length > MAX_ERROR_TEXT_LENGTH
    ? `${sanitized.slice(0, MAX_ERROR_TEXT_LENGTH - 1)}…`
    : sanitized;
}

function normalizeHttpStatus(value: unknown): number | undefined {
  const parsed = toFiniteInt(value);
  if (parsed === undefined || parsed < 100 || parsed > 599) return undefined;
  return parsed;
}

function normalizeErrorCategory(value: unknown): SubscriptionImportErrorCategory | undefined {
  return value === "network" || value === "parse" || value === "format" || value === "security"
    ? value
    : undefined;
}

/**
 * 校验并清洗一份从配置里读到的健康记录；无效/缺失关键字段时返回 undefined，
 * 调用方直接丢弃该字段（不让脏数据随配置继续持久化）。
 */
export function normalizeSourceFetchHealth(value: unknown): SourceFetchHealth | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.status !== "healthy" && record.status !== "failed") return undefined;
  const lastFetchedAt = toFiniteInt(record.lastFetchedAt);
  if (lastFetchedAt === undefined || lastFetchedAt <= 0) return undefined;
  const durationMs = toFiniteInt(record.durationMs);
  if (durationMs === undefined || durationMs < 0) return undefined;
  const nodeCount = toFiniteInt(record.nodeCount);
  if (nodeCount === undefined || nodeCount < 0) return undefined;
  const nodeCountChange = toFiniteInt(record.nodeCountChange);
  const httpStatus = normalizeHttpStatus(record.httpStatus);
  const errorCategory = normalizeErrorCategory(record.errorCategory);
  const error = normalizeErrorText(record.error);
  const suggestion = normalizeErrorText(record.suggestion);

  const health: SourceFetchHealth = {
    status: record.status,
    lastFetchedAt,
    durationMs,
    nodeCount,
  };
  if (httpStatus !== undefined) health.httpStatus = httpStatus;
  if (nodeCountChange !== undefined) health.nodeCountChange = nodeCountChange;
  if (errorCategory !== undefined) health.errorCategory = errorCategory;
  // 失败原因与建议只在失败记录上保留；成功记录即使误带也丢弃，避免 UI 误报。
  if (record.status === "failed") {
    if (error !== undefined) health.error = error;
    if (suggestion !== undefined) health.suggestion = suggestion;
  }
  return health;
}

export type SourceFetchFailureInput = {
  /** 本次失败的原始错误文本（errorInfo.detail / message / error / 首条解析错误）。 */
  errorMessage?: string | null;
  errorCategory?: SubscriptionImportErrorCategory;
  httpStatus?: number;
  /** 已面向用户写好的原因（例如导入层返回的 publicReason），有则优先用作原因文本。 */
  publicReason?: string | null;
};

/**
 * 把一次抓取失败翻译成可操作的原因 + 下一步建议。
 * 只输出可读文本，不输出原始堆栈；不推测、不编造链接与 Token。
 */
export function classifySourceFetchFailure(input: SourceFetchFailureInput): {
  reason: string;
  suggestion: string;
  errorCategory: SubscriptionImportErrorCategory;
} {
  const rawMessage = typeof input.errorMessage === "string" ? input.errorMessage : "";
  const message = sanitizePublicErrorText(rawMessage);
  const lowerMessage = message.toLowerCase();
  const httpStatus = normalizeHttpStatus(input.httpStatus);
  const category = normalizeErrorCategory(input.errorCategory);
  const publicReason = normalizeErrorText(input.publicReason);

  const classified: { reason: string; suggestion: string; errorCategory: SubscriptionImportErrorCategory } | null = (() => {
    if (httpStatus === 401 || httpStatus === 403) {
      return {
        reason: `订阅服务拒绝访问（HTTP ${httpStatus}）`,
        suggestion: "检查订阅链接中的 Token 是否正确、订阅是否过期；确认链接没有被更换",
        errorCategory: "network" as const,
      };
    }
    if (httpStatus === 404) {
      return {
        reason: "订阅链接不存在（HTTP 404）",
        suggestion: "检查订阅链接是否正确，或联系订阅提供方确认链接有效性",
        errorCategory: "network" as const,
      };
    }
    if (httpStatus === 429) {
      return {
        reason: "请求过于频繁（HTTP 429）",
        suggestion: "稍后再试，并降低订阅更新频率",
        errorCategory: "network" as const,
      };
    }
    if (httpStatus !== undefined && httpStatus >= 500) {
      return {
        reason: `订阅服务器出错（HTTP ${httpStatus}）`,
        suggestion: "稍后重试；如持续出现请联系订阅提供方",
        errorCategory: "network" as const,
      };
    }
    if (httpStatus !== undefined && httpStatus >= 400) {
      return {
        reason: `订阅服务返回 HTTP ${httpStatus}`,
        suggestion: "检查订阅链接是否正确；如持续出现请联系订阅提供方",
        errorCategory: "network" as const,
      };
    }
    if (/timed?out|超时|etimedout|esockettimedout/.test(lowerMessage)) {
      return {
        reason: "抓取超时",
        suggestion: "检查网络连接，稍后重试",
        errorCategory: "network" as const,
      };
    }
    if (/enotfound|eai_again|dns|域名解析|getaddrinfo/.test(lowerMessage)) {
      return {
        reason: "域名解析失败",
        suggestion: "检查订阅链接的域名是否正确、网络 DNS 是否正常",
        errorCategory: "network" as const,
      };
    }
    if (/econnrefused|econnreset|econnaborted|拒绝连接|连接被重置|connection refused|connection reset/.test(lowerMessage)) {
      return {
        reason: "无法连接到订阅服务器",
        suggestion: "检查订阅链接的地址与端口，确认服务器在线",
        errorCategory: "network" as const,
      };
    }
    if (/ehostunreach|enetunreach|不可达|unreachable/.test(lowerMessage)) {
      return {
        reason: "无法到达订阅服务器",
        suggestion: "检查网络连接，稍后重试",
        errorCategory: "network" as const,
      };
    }
    if (category === "security" || /安全拦截|内网|只支持.*http/i.test(message)) {
      return {
        reason: "订阅链接被安全规则拦截",
        suggestion: "仅支持公网 HTTP/HTTPS 订阅链接，请勿使用本地/内网地址",
        errorCategory: "security" as const,
      };
    }
    if (
      category === "parse" ||
      /未解析到可用节点|解析失败|parse|yaml|json|base64|格式/i.test(message)
    ) {
      return {
        reason: "订阅内容解析失败，未得到可用节点",
        suggestion: "检查订阅链接返回的是否为有效订阅内容，或查看导入错误详情",
        errorCategory: "parse" as const,
      };
    }
    if (category === "format" || /无效.*url|url.*格式/i.test(message)) {
      return {
        reason: "订阅链接格式无效",
        suggestion: "检查订阅链接是否完整、是否为支持的 HTTP/HTTPS 订阅链接",
        errorCategory: "format" as const,
      };
    }
    return null;
  })();

  const fallback: { reason: string; suggestion: string } =
    category === "network"
      ? { reason: "网络请求失败", suggestion: "检查网络连接后重试" }
      : { reason: "抓取失败", suggestion: "稍后重试；如持续出现请检查订阅链接" };

  const resolved = classified ?? fallback;
  return {
    // publicReason 是导入层已经写好的面向用户的原因，优先采用；
    // 没有时用分类原因。原始错误文本不直接展示，避免堆栈与敏感信息外泄。
    reason: publicReason ?? resolved.reason,
    suggestion: resolved.suggestion,
    errorCategory: category ?? classified?.errorCategory ?? inferFallbackCategory(message),
  };
}

function inferFallbackCategory(message: string): SubscriptionImportErrorCategory {
  if (/未解析到可用节点|解析失败|parse|yaml|json|base64/i.test(message)) return "parse";
  return "network";
}

export type BuildSourceFetchHealthInput = {
  /** 本次抓取开始的毫秒时间戳（Date.now()）。 */
  startedAt: number;
  /** 本次抓取完成的毫秒时间戳（Date.now()）。 */
  now: number;
  httpStatus?: number;
  /** 本次抓取到的节点数；失败时传上次保留的数量（见文件头语义约定）。 */
  nodeCount: number;
  /** 上次记录的节点数；未知时不传，本次不写 nodeCountChange。 */
  previousNodeCount?: number;
};

function resolveNodeCountChange(nodeCount: number, previousNodeCount?: number): number | undefined {
  if (previousNodeCount === undefined || !Number.isFinite(previousNodeCount)) return undefined;
  return nodeCount - Math.max(0, Math.floor(previousNodeCount));
}

export function buildSourceFetchSuccessHealth(
  input: BuildSourceFetchHealthInput
): SourceFetchHealth {
  const health: SourceFetchHealth = {
    status: "healthy",
    lastFetchedAt: input.now,
    durationMs: Math.max(0, input.now - input.startedAt),
    nodeCount: Math.max(0, Math.floor(input.nodeCount)),
  };
  const httpStatus = normalizeHttpStatus(input.httpStatus);
  if (httpStatus !== undefined) health.httpStatus = httpStatus;
  const change = resolveNodeCountChange(health.nodeCount, input.previousNodeCount);
  if (change !== undefined) health.nodeCountChange = change;
  return health;
}

export function buildSourceFetchFailureHealth(
  input: BuildSourceFetchHealthInput & SourceFetchFailureInput
): SourceFetchHealth {
  const classified = classifySourceFetchFailure(input);
  const health: SourceFetchHealth = {
    status: "failed",
    lastFetchedAt: input.now,
    durationMs: Math.max(0, input.now - input.startedAt),
    nodeCount: Math.max(0, Math.floor(input.nodeCount)),
    error: classified.reason,
    errorCategory: classified.errorCategory,
    suggestion: classified.suggestion,
  };
  const httpStatus = normalizeHttpStatus(input.httpStatus);
  if (httpStatus !== undefined) health.httpStatus = httpStatus;
  const change = resolveNodeCountChange(health.nodeCount, input.previousNodeCount);
  if (change !== undefined) health.nodeCountChange = change;
  return health;
}
