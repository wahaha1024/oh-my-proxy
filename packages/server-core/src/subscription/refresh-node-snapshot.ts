import { parseSubscription } from "@subboost/core/parser";
import { stripImportedNodeControlFields } from "@subboost/core/subscription/imported-node-controls";
import {
  keepOnlyValidNodeSourceIds,
  getNodeSourceIds,
  normalizeNodeOriginName,
} from "@subboost/core/subscription/node-source-state";
import {
  detachSourceNodesFromState,
  type DeletedNodeDescriptor,
  mergeParsedSourceNodes,
  prepareSourceParsedNodes,
} from "@subboost/core/subscription/source-node-refresh";
import { orderNodesBySourceOrder } from "@subboost/core/subscription/node-source-order";
import {
  hasSubscriptionUserInfo,
  mergeSubscriptionUserInfo,
  normalizeSubscriptionUserInfo,
  parseSubscriptionUserInfo,
  resolveSubscriptionUserInfo,
  type SubscriptionUserInfo,
} from "@subboost/core/subscription/subscription-userinfo";
import {
  pickSubscriptionResponseInfoFromHeaders,
  type SubscriptionResponseInfo,
} from "@subboost/core/subscription/subscription-response-info";
import type { SubscriptionImportErrorCategory } from "@subboost/core/subscription/import-error";
import type { ParsedNode } from "@subboost/core/types/node";
import { composeNodeNameRenameMaps } from "@subboost/core/subscription/node-name-references";
import { mapWithConcurrency } from "./concurrency";
import {
  buildSourceFetchFailureHealth,
  buildSourceFetchSuccessHealth,
  type SourceFetchHealth,
} from "./source-health";
import { normalizeSavedSourcesForPersistence, type SavedSource, type SavedSourceType } from "./saved-sources";

type UrlNodeFetchResult = {
  ok: boolean;
  nodes: ParsedNode[];
  errors?: string[];
  headers?: Record<string, string>;
  error?: string;
  errorInfo?: {
    category?: SubscriptionImportErrorCategory;
    message?: string;
    detail?: string;
    httpStatus?: number;
  } | null;
  publicReason?: string | null;
  responseStatus?: number;
};

export type RefreshNodeSnapshotFailedSource = {
  id: string;
  type: SavedSourceType;
  content: string;
  errorMessage: string;
  errorCategory?: SubscriptionImportErrorCategory;
  httpStatus?: number;
  publicReason?: string | null;
};

export type RefreshNodeSnapshotOptions = {
  config: Record<string, unknown>;
  urls: string[];
  storedNodes: ParsedNode[];
  fetchUrlNodes: (source: SavedSource) => Promise<UrlNodeFetchResult>;
  fetchUrlUserInfo?: (source: SavedSource) => Promise<Record<string, string> | undefined>;
};

export type RefreshNodeSnapshotResult = {
  nodes: ParsedNode[];
  renameMap?: ReadonlyMap<string, string>;
  subscriptionInfo: SubscriptionResponseInfo;
  savedSources: SavedSource[];
  attemptedUrlFetch: boolean;
  usedUrlFetch: boolean;
  refreshableSourceCount: number;
  refreshedSourceCount: number;
  refreshedUrlSourceCount: number;
  refreshedStaticSourceCount: number;
  detachedSourceCount: number;
  failedSourceCount: number;
  failedSources: RefreshNodeSnapshotFailedSource[];
};

function getDeletedNodeNames(config: Record<string, unknown>): string[] {
  if (!Array.isArray(config.deletedNodeNames)) return [];
  return (config.deletedNodeNames as unknown[])
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function getDeletedNodes(config: Record<string, unknown>): DeletedNodeDescriptor[] {
  if (!Array.isArray(config.deletedNodes)) return [];
  return (config.deletedNodes as unknown[]).filter(
    (item): item is DeletedNodeDescriptor => Boolean(item) && typeof item === "object" && !Array.isArray(item)
  );
}

export function resolveSmartNodeMatchingEnabled(config: Record<string, unknown>): boolean {
  return config.smartNodeMatchingEnabled !== false;
}

const DEFAULT_URL_FETCH_CONCURRENCY = 4;
const MAX_URL_FETCH_CONCURRENCY = 8;

/**
 * 上游 URL 源抓取并发数。默认 4，允许通过 config.fetchConcurrency（或调用方注入的
 * 环境变量映射到该字段）调整；夹在 1..8 之间，避免触发上游限流与 Workers 子请求上限。
 */
export function resolveUrlFetchConcurrency(config: Record<string, unknown>): number {
  const raw = config.fetchConcurrency;
  const parsed = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(parsed)) return DEFAULT_URL_FETCH_CONCURRENCY;
  return Math.max(1, Math.min(MAX_URL_FETCH_CONCURRENCY, Math.floor(parsed)));
}

type StableMetadataState = {
  value?: string;
  conflicted: boolean;
};

function mergeStableMetadataValue(state: StableMetadataState, nextValue: string | undefined) {
  if (!nextValue || state.conflicted) return;
  if (!state.value) {
    state.value = nextValue;
    return;
  }
  if (state.value !== nextValue) {
    state.value = undefined;
    state.conflicted = true;
  }
}

export async function refreshNodeSnapshot(
  options: RefreshNodeSnapshotOptions
): Promise<RefreshNodeSnapshotResult> {
  const savedSources = normalizeSavedSourcesForPersistence(options.config.sources, {
    fallbackUrls: options.urls,
  });
  let refreshedSavedSources = savedSources.map((source) => ({ ...source }));
  const validSourceIds = new Set(savedSources.map((source) => source.id));
  // 启用的来源：禁用的来源保留在 savedSources / refreshedSavedSources 里
  //（不删除，关闭开关即可恢复），但不参与抓取、合并与用量统计。
  // 注意不要在这里直接过滤 savedSources——那样会把它从持久化结果里删掉。
  const enabledSources = savedSources.filter((source) => source.enabled !== false);
  const deletedNodeNames = getDeletedNodeNames(options.config);
  const deletedNodes = getDeletedNodes(options.config);
  const smartNodeMatchingEnabled = resolveSmartNodeMatchingEnabled(options.config);

  let currentNodes = options.storedNodes
    .map(stripImportedNodeControlFields)
    .map(normalizeNodeOriginName)
    .map((node) => keepOnlyValidNodeSourceIds(node, validSourceIds))
    .filter(Boolean) as ParsedNode[];

  // 本次刷新前各源保留的节点数：健康记录里 nodeCountChange 的基线。
  // 注意：这里用的是刷新前的 storedNodes，不是上次健康记录里的 nodeCount，
  // 因此用户手动删节点后变化量也不会算错。
  const previousNodeCounts = new Map<string, number>();
  for (const source of savedSources) {
    previousNodeCounts.set(
      source.id,
      currentNodes.filter((node) => getNodeSourceIds(node).includes(source.id)).length
    );
  }

  const subscriptionInfo: SubscriptionResponseInfo = {};
  const profileWebPageUrlState: StableMetadataState = { conflicted: false };
  const planNameState: StableMetadataState = { conflicted: false };
  const attemptedUrlFetch = enabledSources.some((source) => source.type === "url" && !source.useProxyProviders);
  let usedUrlFetch = false;
  let refreshableSourceCount = 0;
  let refreshedSourceCount = 0;
  let refreshedUrlSourceCount = 0;
  let refreshedStaticSourceCount = 0;
  let detachedSourceCount = 0;
  let failedSourceCount = 0;
  const failedSources: RefreshNodeSnapshotFailedSource[] = [];
  let renameMap = new Map<string, string>();

  // 阶段 A：并发预取所有 URL 源（useProxyProviders 源不抓节点，跳过）。
  // 只把抓取并发化；阶段 B 的合并仍严格按 savedSources 顺序执行，节点输出顺序不变。
  const urlSourcesToFetch = enabledSources.filter(
    (source) => source.type === "url" && !source.useProxyProviders
  );
  const prefetchedUrlNodes = new Map<string, UrlNodeFetchResult | Error>();
  // 各 URL 源抓取开始的时间戳（阶段 A 并发预取时记录，供健康记录算耗时）。
  const fetchStartedAt = new Map<string, number>();
  if (urlSourcesToFetch.length > 0) {
    const results = await mapWithConcurrency(
      urlSourcesToFetch,
      resolveUrlFetchConcurrency(options.config),
      async (source) => {
        fetchStartedAt.set(source.id, Date.now());
        try {
          return await options.fetchUrlNodes(source);
        } catch (error) {
          return error instanceof Error ? error : new Error(String(error));
        }
      }
    );
    urlSourcesToFetch.forEach((source, index) => {
      prefetchedUrlNodes.set(source.id, results[index]);
    });
  }

  const recordFailedSource = (
    source: SavedSource,
    errorMessage: string,
    extra: {
      errorCategory?: SubscriptionImportErrorCategory;
      httpStatus?: number;
      publicReason?: string | null;
    } = {}
  ) => {
    failedSourceCount += 1;
    failedSources.push({
      id: source.id,
      type: source.type,
      content: source.content,
      errorMessage,
      ...extra,
    });
  };

  const mergeResponseMetadata = (headers?: Record<string, string>) => {
    const responseInfo = pickSubscriptionResponseInfoFromHeaders(headers);
    mergeStableMetadataValue(profileWebPageUrlState, responseInfo.profileWebPageUrl);
    mergeStableMetadataValue(planNameState, responseInfo.planName);
  };

  const updateSourceSubscriptionInfo = (sourceId: string, info: SubscriptionUserInfo | undefined) => {
    const index = refreshedSavedSources.findIndex((source) => source.id === sourceId);
    if (index < 0) return;

    const normalized = normalizeSubscriptionUserInfo(info);
    if (hasSubscriptionUserInfo(normalized)) {
      refreshedSavedSources = refreshedSavedSources.map((source, i) =>
        i === index ? { ...source, subscriptionUserInfo: normalized } : source
      );
      return;
    }

    refreshedSavedSources = refreshedSavedSources.map((source, i) => {
      if (i !== index) return source;
      const next = { ...source };
      delete next.subscriptionUserInfo;
      return next;
    });
  };

  // 记录本次实际应用到节点名上的前缀，作为下一次刷新的「上次自动名」基线。
  // 没有这一步，刷新时 previousAutoName 会用空前缀算，带前缀的旧名会被判成用户手改名，
  // 导致改前缀后节点名不再更新（清空前缀时同样去不掉）。
  const updateSourceNodePrefix = (sourceId: string, nodePrefix: string | undefined) => {
    const prefix = typeof nodePrefix === "string" ? nodePrefix.trim() : "";
    refreshedSavedSources = refreshedSavedSources.map((source) => {
      if (source.id !== sourceId) return source;
      const next = { ...source };
      if (prefix) {
        next.lastParsedNodePrefix = prefix;
      } else {
        delete next.lastParsedNodePrefix;
      }
      return next;
    });
  };

  // 写入某源最近一次抓取的健康记录（Wave 2 D 路）。健康随 savedSources 一起
  // 持久化；useProxyProviders 的源不走这里（不在 SubBoost 内拉取节点，保留旧值）。
  const updateSourceFetchHealth = (sourceId: string, health: SourceFetchHealth) => {
    refreshedSavedSources = refreshedSavedSources.map((source) =>
      source.id === sourceId ? { ...source, lastFetch: health } : source
    );
  };

  const previousNodeCountFor = (source: SavedSource): number | undefined => {
    const counted = previousNodeCounts.get(source.id);
    if (counted !== undefined) return counted;
    return source.lastFetch?.nodeCount;
  };

  const countCurrentNodesForSource = (sourceId: string): number =>
    currentNodes.filter((node) => getNodeSourceIds(node).includes(sourceId)).length;

  // 每个 URL 源对聚合用量的唯一贡献。写入即覆盖：同一个源先按主抓取响应头记账，
  // 专用 userinfo 抓取拿到更准确的口径后替换掉，最终只累加一次。
  const sourceUserInfo = new Map<string, SubscriptionUserInfo>();

  // 先用上次成功抓取的用量占位：机场临时不可达、或这次响应里没有
  // subscription-userinfo 时，订阅仍显示上一次拿到的真实总量/已用，
  // 而不是退化成“剩余量当总量、upload/download 恒为 0”。
  for (const source of enabledSources) {
    if (source.type !== "url" || source.useProxyProviders) continue;
    const seeded = normalizeSubscriptionUserInfo(source.subscriptionUserInfo);
    if (hasSubscriptionUserInfo(seeded)) sourceUserInfo.set(source.id, seeded);
  }

  const recordSourceUserInfo = (sourceId: string, info: SubscriptionUserInfo | undefined) => {
    const normalized = normalizeSubscriptionUserInfo(info);
    // 没有可用流量头时保留上一次的记账，不要清零。
    if (!hasSubscriptionUserInfo(normalized)) return;
    updateSourceSubscriptionInfo(sourceId, normalized);
    sourceUserInfo.set(sourceId, normalized);
  };

  const shouldFetchSupplementalUserInfoForSource = (source: SavedSource): boolean => {
    return Boolean(source.userinfoUrl || source.userinfoUserAgent);
  };

  for (const source of savedSources) {
    // 禁用的来源：不抓取、不合并，并把该来源此前已合并的节点从状态里剥离
    //（照抄 useProxyProviders 分支的“跳过且剥离旧节点”处理）；不更新健康、
    // 不计入可刷新数。来源本身保留在 refreshedSavedSources 里，重新启用即可恢复。
    if (source.enabled === false) {
      const detached = detachSourceNodesFromState(currentNodes, source.id);
      if (detached.nodes.length !== currentNodes.length) {
        detachedSourceCount += 1;
        refreshedSourceCount += 1;
      }
      currentNodes = detached.nodes;
      continue;
    }

    if (source.type === "url" && source.useProxyProviders) {
      const detached = detachSourceNodesFromState(currentNodes, source.id);
      if (detached.nodes.length !== currentNodes.length) {
        detachedSourceCount += 1;
        refreshedSourceCount += 1;
      }
      currentNodes = detached.nodes;
      if (
        typeof options.fetchUrlUserInfo === "function" &&
        shouldFetchSupplementalUserInfoForSource(source)
      ) {
        const headers = await options.fetchUrlUserInfo(source);
        if (headers) {
          mergeResponseMetadata(headers);
          const header = headers["subscription-userinfo"];
          recordSourceUserInfo(
            source.id,
            header ? resolveSubscriptionUserInfo(parseSubscriptionUserInfo(header)) : undefined
          );
        }
      }
      continue;
    }

    refreshableSourceCount += 1;

    if (source.type === "url") {
      const prefetched = prefetchedUrlNodes.get(source.id);
      // 阶段 A 抓取抛出的错误按原语义继续上抛（与逐个 await 时一致）。
      if (prefetched instanceof Error) throw prefetched;
      const fetched = prefetched ?? (await options.fetchUrlNodes(source));
      mergeResponseMetadata(fetched.headers);
      const userInfoHeader = fetched.headers?.["subscription-userinfo"];
      const rawUserInfo = userInfoHeader ? parseSubscriptionUserInfo(userInfoHeader) : undefined;
      const resolvedUserInfo = resolveSubscriptionUserInfo(
        rawUserInfo,
        fetched.ok ? fetched.nodes : []
      );
      // 主抓取拿到的用量先记为该源的贡献，专用 userinfo 抓取稍后可以覆盖它：
      // 机场常常只对 GET 返回 header，补充抓取失败时也不能把这份数据丢掉。

      if (!fetched.ok || fetched.nodes.length === 0) {
        const errorInfo = fetched.errorInfo ?? null;
        const firstParseError =
          Array.isArray(fetched.errors) && typeof fetched.errors[0] === "string"
            ? fetched.errors[0]
            : null;
        const errorMessage =
          errorInfo?.detail ||
          errorInfo?.message ||
          fetched.error ||
          firstParseError ||
          "未解析到可用节点";
        recordFailedSource(source, errorMessage, {
          errorCategory: errorInfo?.category ?? (firstParseError ? "parse" : undefined),
          httpStatus: errorInfo?.httpStatus ?? fetched.responseStatus,
          publicReason: fetched.publicReason ?? null,
        });
        // 失败时旧节点会被保留，健康里的 nodeCount 记为保留数、变化为 0，
        // 而不是归零（见 source-health.ts 的语义约定）。
        const retainedNodeCount = previousNodeCountFor(source) ?? 0;
        updateSourceFetchHealth(
          source.id,
          buildSourceFetchFailureHealth({
            startedAt: fetchStartedAt.get(source.id) ?? Date.now(),
            now: Date.now(),
            httpStatus: errorInfo?.httpStatus ?? fetched.responseStatus,
            nodeCount: retainedNodeCount,
            previousNodeCount: retainedNodeCount,
            errorMessage,
            errorCategory: errorInfo?.category ?? (firstParseError ? "parse" : undefined),
            publicReason: fetched.publicReason ?? null,
          })
        );
        continue;
      }
      recordSourceUserInfo(source.id, resolvedUserInfo);

      const parsedNodes = prepareSourceParsedNodes(fetched.nodes, {
        currentTag: source.tag,
        currentNameTemplate: source.nameTemplate,
        currentNodePrefix: source.nodePrefix,
      });
      const merged = mergeParsedSourceNodes(currentNodes, parsedNodes, deletedNodeNames, {
        sourceId: source.id,
        currentTag: source.tag,
        currentNameTemplate: source.nameTemplate,
        lastTag: source.lastParsedTag,
        lastNameTemplate: source.lastParsedNameTemplate,
        lastNodePrefix: source.lastParsedNodePrefix,
        treatAsNewSource: Boolean(
          source.lastParsedContent &&
            source.lastParsedContent.trim() &&
            source.lastParsedContent.trim() !== source.content.trim()
        ),
        smartNodeMatchingEnabled,
        deletedNodes,
      });

      renameMap = composeNodeNameRenameMaps(renameMap, merged.renameMap);
      currentNodes = merged.nodes;
      updateSourceNodePrefix(source.id, source.nodePrefix);
      // 注意：成功时 httpStatus 只有当 fetch 回调返回 responseStatus 时才有；
      // 当前 local 回调成功路径未透传该字段（见回报），缺失时不写、不编造。
      updateSourceFetchHealth(
        source.id,
        buildSourceFetchSuccessHealth({
          startedAt: fetchStartedAt.get(source.id) ?? Date.now(),
          now: Date.now(),
          httpStatus: fetched.responseStatus,
          nodeCount: countCurrentNodesForSource(source.id),
          previousNodeCount: previousNodeCountFor(source),
        })
      );
      usedUrlFetch = true;
      refreshedSourceCount += 1;
      refreshedUrlSourceCount += 1;
      continue;
    }

    const staticStartedAt = Date.now();
    try {
      const parsed = parseSubscription(source.content);
      const resolvedUserInfo = resolveSubscriptionUserInfo(undefined, parsed.nodes);
      if (hasSubscriptionUserInfo(resolvedUserInfo)) {
        mergeSubscriptionUserInfo(subscriptionInfo, resolvedUserInfo);
      }
      if (parsed.nodes.length === 0) {
        recordFailedSource(source, "未解析到可用节点", { errorCategory: "parse" });
        const retainedNodeCount = previousNodeCountFor(source) ?? 0;
        updateSourceFetchHealth(
          source.id,
          buildSourceFetchFailureHealth({
            startedAt: staticStartedAt,
            now: Date.now(),
            nodeCount: retainedNodeCount,
            previousNodeCount: retainedNodeCount,
            errorMessage: "未解析到可用节点",
            errorCategory: "parse",
          })
        );
        continue;
      }
      updateSourceSubscriptionInfo(source.id, resolvedUserInfo);

      const parsedNodes = prepareSourceParsedNodes(parsed.nodes, {
        currentTag: source.tag,
        currentNameTemplate: source.nameTemplate,
        currentNodePrefix: source.nodePrefix,
      });
      const merged = mergeParsedSourceNodes(currentNodes, parsedNodes, deletedNodeNames, {
        sourceId: source.id,
        currentTag: source.tag,
        currentNameTemplate: source.nameTemplate,
        lastTag: source.lastParsedTag,
        lastNameTemplate: source.lastParsedNameTemplate,
        lastNodePrefix: source.lastParsedNodePrefix,
        treatAsNewSource: false,
        smartNodeMatchingEnabled,
        deletedNodes,
      });

      renameMap = composeNodeNameRenameMaps(renameMap, merged.renameMap);
      currentNodes = merged.nodes;
      updateSourceNodePrefix(source.id, source.nodePrefix);
      updateSourceFetchHealth(
        source.id,
        buildSourceFetchSuccessHealth({
          startedAt: staticStartedAt,
          now: Date.now(),
          nodeCount: countCurrentNodesForSource(source.id),
          previousNodeCount: previousNodeCountFor(source),
        })
      );
      refreshedSourceCount += 1;
      refreshedStaticSourceCount += 1;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "解析失败";
      recordFailedSource(source, errorMessage, {
        errorCategory: "parse",
      });
      const retainedNodeCount = previousNodeCountFor(source) ?? 0;
      updateSourceFetchHealth(
        source.id,
        buildSourceFetchFailureHealth({
          startedAt: staticStartedAt,
          now: Date.now(),
          nodeCount: retainedNodeCount,
          previousNodeCount: retainedNodeCount,
          errorMessage,
          errorCategory: "parse",
        })
      );
    }
  }

  // 补充抓取只在两种情况下还有意义：该源配了专用 userinfo 抓取（口径更准，
  // 用来覆盖主抓取按响应头记下的值），或主抓取根本没拿到用量。
  if (typeof options.fetchUrlUserInfo === "function" && usedUrlFetch) {
    for (const source of enabledSources) {
      if (source.type !== "url" || source.useProxyProviders) continue;
      if (sourceUserInfo.has(source.id) && !shouldFetchSupplementalUserInfoForSource(source)) continue;
      const headers = await options.fetchUrlUserInfo(source);
      if (!headers) continue;
      mergeResponseMetadata(headers);
      const header = headers["subscription-userinfo"];
      if (!header) continue;
      // 专用抓取拿到的是机场真实用量，覆盖该源先前按响应头记下的贡献。
      recordSourceUserInfo(
        source.id,
        resolveSubscriptionUserInfo(parseSubscriptionUserInfo(header))
      );
    }
  }

  for (const info of sourceUserInfo.values()) {
    mergeSubscriptionUserInfo(subscriptionInfo, info);
  }

  if (!profileWebPageUrlState.conflicted && profileWebPageUrlState.value) {
    subscriptionInfo.profileWebPageUrl = profileWebPageUrlState.value;
  }
  if (!planNameState.conflicted && planNameState.value) {
    subscriptionInfo.planName = planNameState.value;
  }

  return {
    nodes: orderNodesBySourceOrder(currentNodes, options.config),
    renameMap,
    subscriptionInfo,
    savedSources: refreshedSavedSources,
    attemptedUrlFetch,
    usedUrlFetch,
    refreshableSourceCount,
    refreshedSourceCount,
    refreshedUrlSourceCount,
    refreshedStaticSourceCount,
    detachedSourceCount,
    failedSourceCount,
    failedSources,
  };
}
