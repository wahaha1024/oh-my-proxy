import { stripImportedNodeControlFieldsFromList } from "@subboost/core/subscription/imported-node-controls";
import { parseNodeNameFilterConfig } from "@subboost/core/subscription/node-name-filter";
import { normalizeSubscriptionResponseInfo } from "@subboost/core/subscription/subscription-response-info";
import { tryNormalizeSubscriptionUrlInput } from "@subboost/core/subscription/url-input";
import type { ParsedNode } from "@subboost/core/types/node";
import { resolveSubscriptionAutoUpdateState, type SubscriptionAutoUpdateStateFields } from "./auto-update-state";
import { normalizeSavedSourcesForPersistence, type NormalizeSavedSourcesForPersistenceOptions } from "./saved-sources";
import { resolveSmartNodeMatchingEnabled } from "./refresh-node-snapshot";

export type SubscriptionConfigInput = {
  config?: unknown;
  smartNodeMatchingEnabled?: unknown;
};

export type NormalizeSubscriptionConfigOptions = NormalizeSavedSourcesForPersistenceOptions & {
  existingConfig?: Record<string, unknown>;
  mergeExistingConfig?: boolean;
  defaultSmartNodeMatchingEnabled?: boolean;
};

export type SubscriptionSummaryDataSource = {
  id: string;
  name: string;
  token: string;
  isPrimary: boolean;
  autoUpdateInterval?: number | null;
  autoUpdateState?: Partial<SubscriptionAutoUpdateStateFields> | null;
  lastUpdatedAt?: Date | string | null;
  lastAccessedAt?: Date | string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;
  cacheExpiresAt?: Date | string | null;
};

export type SubscriptionSecretsData = {
  urls: string[];
  nodes: unknown[];
  config: Record<string, unknown>;
  subscriptionInfo: Record<string, unknown>;
};

export type SerializeSubscriptionOptions = {
  subscriptionUrl: string;
  dateMode?: "preserve" | "iso";
  yamlUrl?: string;
  includeCounts?: boolean;
  includeFailureSourceState?: boolean;
  includeLastAttemptedAt?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function maybeIso(value: Date | string | null | undefined, mode: "preserve" | "iso") {
  if (value === null || value === undefined) return value ?? null;
  return mode === "iso" && value instanceof Date ? value.toISOString() : value;
}

export function normalizeSubscriptionName(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizeSubscriptionUrlList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => tryNormalizeSubscriptionUrlInput(item) ?? item.trim())
    .filter(Boolean);
}

export function normalizeSubscriptionNodeList(value: unknown): ParsedNode[] {
  return Array.isArray(value) ? stripImportedNodeControlFieldsFromList(value as ParsedNode[]) : [];
}

export function validateSubscriptionNodeList(value: unknown): ParsedNode[] {
  if (!Array.isArray(value)) throw new Error("节点列表必须是数组");

  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!isRecord(item)) throw new Error(`节点 #${index + 1} 必须是对象`);

    const name = typeof item.name === "string" ? item.name.trim() : "";
    const type = typeof item.type === "string" ? item.type.trim().toLowerCase() : "";
    if (!name) throw new Error(`节点 #${index + 1} 缺少有效名称`);
    if (!type) throw new Error(`节点 #${index + 1} 缺少有效类型`);

    if (type === "relay") {
      if (!Array.isArray(item.proxies) || item.proxies.length === 0 || item.proxies.some((proxy) => typeof proxy !== "string" || !proxy.trim())) {
        throw new Error(`节点 #${index + 1} 的 relay proxies 必须是非空字符串数组`);
      }
      continue;
    }

    if (type === "direct" || type === "dns") continue;

    if (typeof item.server !== "string" || !item.server.trim()) {
      throw new Error(`节点 #${index + 1} 缺少有效服务器地址`);
    }
    if (typeof item.port !== "number" || !Number.isInteger(item.port) || item.port < 1 || item.port > 65535) {
      throw new Error(`节点 #${index + 1} 的端口必须是 1 到 65535 的整数`);
    }
  }

  return stripImportedNodeControlFieldsFromList(value as ParsedNode[]);
}

export function normalizeSubscriptionInfoForPersistence(value: unknown): Record<string, unknown> | null {
  return normalizeSubscriptionResponseInfo(value);
}

export function areSubscriptionUrlListsEquivalent(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const a = left.slice().sort();
  const b = right.slice().sort();
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function normalizeSubscriptionConfigForPersistence(
  input: SubscriptionConfigInput,
  options: NormalizeSubscriptionConfigOptions = {}
): Record<string, unknown> {
  const existingConfig = options.existingConfig ?? {};
  const submittedConfig = isRecord(input.config) ? input.config : {};
  const baseConfig =
    input.config === undefined
      ? { ...existingConfig }
      : options.mergeExistingConfig === false
        ? { ...submittedConfig }
        : { ...existingConfig, ...submittedConfig };

  if ("sources" in baseConfig || options.fallbackUrls) {
    const sources = normalizeSavedSourcesForPersistence(baseConfig.sources, options);
    if (sources.length > 0) {
      baseConfig.sources = sources;
    } else {
      delete baseConfig.sources;
    }
  }

  if ("nodeNameFilter" in baseConfig) {
    baseConfig.nodeNameFilter = parseNodeNameFilterConfig(baseConfig.nodeNameFilter);
  }

  if (typeof input.smartNodeMatchingEnabled === "boolean") {
    baseConfig.smartNodeMatchingEnabled = input.smartNodeMatchingEnabled;
  } else if (typeof baseConfig.smartNodeMatchingEnabled !== "boolean" && options.defaultSmartNodeMatchingEnabled !== undefined) {
    baseConfig.smartNodeMatchingEnabled = options.defaultSmartNodeMatchingEnabled;
  }

  return baseConfig;
}

export function serializeSubscriptionAutoUpdateState(
  source: { autoUpdateState?: Partial<SubscriptionAutoUpdateStateFields> | null },
  mode: "preserve" | "iso" = "preserve",
  options: { includeFailureSourceState?: boolean; includeLastAttemptedAt?: boolean } = {}
) {
  const state = resolveSubscriptionAutoUpdateState(source);
  return {
    externalFailureCount: state.externalFailureCount,
    ...(options.includeFailureSourceState === false ? {} : { failureSourceState: state.failureSourceState }),
    lastFailedAt: maybeIso(state.lastFailedAt, mode),
    ...(options.includeLastAttemptedAt === false ? {} : { lastAttemptedAt: maybeIso(state.lastAttemptedAt, mode) }),
    nodeQuotaFailureCount: state.nodeQuotaFailureCount,
    lastNodeQuotaExceededAt: maybeIso(state.lastNodeQuotaExceededAt, mode),
    lastNodeQuotaActual: state.lastNodeQuotaActual,
    lastNodeQuotaLimit: state.lastNodeQuotaLimit,
    disabledAt: maybeIso(state.disabledAt, mode),
    disabledReason: state.disabledReason,
    disabledPreviousInterval: state.disabledPreviousInterval,
  };
}

function normalizeSourceExpireTimestampSeconds(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  const integer = Math.floor(value);
  // 与 packages/core/src/subscription/subscription-userinfo.ts 的校验口径一致：
  // 秒级须在 2000-01-01 之后、9999-12-31 之前；毫秒级先折算成秒。
  if (integer > 946684800 && integer <= 253402300799) return integer;
  if (integer > 946684800 * 1000 && integer <= 253402300799 * 1000) {
    return Math.floor(integer / 1000);
  }
  return undefined;
}

/**
 * 取各源 subscriptionUserInfo.expire 的最早值（秒级时间戳）。
 * 无有效到期时间时返回 null。仅供列表摘要序列化使用，不触碰存储逻辑。
 */
export function resolveEarliestSourceExpire(sources: unknown): number | null {
  if (!Array.isArray(sources)) return null;
  let earliest: number | undefined;
  for (const source of sources) {
    if (!isRecord(source)) continue;
    // 已禁用的来源不参与：它的过期时间不应再让整个订阅挂“已到期”。
    if (source.enabled === false) continue;
    const userInfo = source.subscriptionUserInfo;
    if (!isRecord(userInfo)) continue;
    const expire = normalizeSourceExpireTimestampSeconds(userInfo.expire);
    if (expire !== undefined && (earliest === undefined || expire < earliest)) earliest = expire;
  }
  return earliest ?? null;
}

export function serializeSubscriptionSummaryData(
  subscription: SubscriptionSummaryDataSource,
  secrets: Pick<SubscriptionSecretsData, "config" | "nodes">,
  options: SerializeSubscriptionOptions
) {
  const dateMode = options.dateMode ?? "preserve";
  const sources = Array.isArray(secrets.config.sources) ? secrets.config.sources : [];
  return {
    id: subscription.id,
    name: subscription.name,
    token: subscription.token,
    subscriptionUrl: options.subscriptionUrl,
    ...(options.yamlUrl ? { yamlUrl: options.yamlUrl } : {}),
    ...(options.includeCounts
      ? {
          nodeCount: secrets.nodes.length,
          sourceCount: sources.length,
          disabledSourceCount: sources.filter((source) => isRecord(source) && source.enabled === false).length,
        }
      : {}),
    isPrimary: subscription.isPrimary,
    autoUpdateInterval: subscription.autoUpdateInterval ?? null,
    smartNodeMatchingEnabled: resolveSmartNodeMatchingEnabled(secrets.config),
    // 列表摘要的到期时间：取各源 subscriptionUserInfo.expire 的最早值（秒级时间戳），
    // 与 mergeSubscriptionUserInfo 的“expire 取最早”口径一致。只补序列化输出，不改存储。
    // 无有效到期时间时为 null；详情接口本就带 config / subscriptionInfo，不受此影响。
    expire: resolveEarliestSourceExpire(sources),
    ...("cacheExpiresAt" in subscription ? { cacheExpiresAt: maybeIso(subscription.cacheExpiresAt, dateMode) } : {}),
    ...("lastAccessedAt" in subscription ? { lastAccessedAt: maybeIso(subscription.lastAccessedAt, dateMode) } : {}),
    ...("lastUpdatedAt" in subscription ? { lastUpdatedAt: maybeIso(subscription.lastUpdatedAt, dateMode) } : {}),
    ...(subscription.createdAt !== undefined ? { createdAt: maybeIso(subscription.createdAt, dateMode) } : {}),
    ...(subscription.updatedAt !== undefined ? { updatedAt: maybeIso(subscription.updatedAt, dateMode) } : {}),
    autoUpdateState: serializeSubscriptionAutoUpdateState(subscription, dateMode, {
      includeFailureSourceState: options.includeFailureSourceState,
      includeLastAttemptedAt: options.includeLastAttemptedAt,
    }),
  };
}

export function serializeSubscriptionDetailData(
  subscription: SubscriptionSummaryDataSource,
  secrets: SubscriptionSecretsData,
  options: SerializeSubscriptionOptions
) {
  return {
    ...serializeSubscriptionSummaryData(subscription, secrets, options),
    urls: secrets.urls,
    nodes: secrets.nodes,
    config: secrets.config,
    subscriptionInfo: secrets.subscriptionInfo,
  };
}
