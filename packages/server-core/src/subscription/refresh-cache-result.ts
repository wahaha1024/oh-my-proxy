import { generateClashYaml } from "@subboost/core/generator";
import {
  buildGenerateOptionsFromConfig,
  getEffectiveTestOptions,
} from "@subboost/core/subscription/config-utils";
import { buildProxyProvidersFromConfig } from "@subboost/core/subscription/proxy-providers";
import { resolveNodeNameFilter } from "@subboost/core/subscription/node-name-filter";
import { reconcileNodeNameReferences } from "@subboost/core/subscription/node-name-references";
import type { ParsedNode } from "@subboost/core/types/node";
import type { SubscriptionResponseInfo } from "@subboost/core/subscription/subscription-response-info";
import type { SavedSource } from "./saved-sources";
import type { RefreshNodeSnapshotResult } from "./refresh-node-snapshot";

export type RefreshCacheFailureReason =
  | "all_sources_failed"
  | "empty_result"
  | "node_quota_exceeded";

export type RefreshCacheEntry = {
  nodes: ParsedNode[];
  subscriptionInfo: SubscriptionResponseInfo;
  generatedYaml: string;
};

export type PreparedRefreshCacheResult =
  | {
      ok: true;
      cacheEntry: RefreshCacheEntry;
      refreshedConfig: Record<string, unknown>;
      generatedYaml: string;
      nodeCount: number;
      proxyProviders?: Record<string, unknown>;
    }
  | {
      ok: false;
      reason: RefreshCacheFailureReason;
      proxyProviders?: Record<string, unknown>;
      nodeCount: number;
      maxNodesPerSubscription?: number;
      /**
       * 本次刷新后的源列表（含各源最新 lastFetch 健康记录）。
       * 失败时也带上，调用方即使不更新节点/YAML 缓存，也能把健康记录持久化到订阅配置里。
       */
      savedSources: SavedSource[];
    };

export function prepareRefreshCacheResult(params: {
  config: Record<string, unknown>;
  snapshot: RefreshNodeSnapshotResult;
  maxNodesPerSubscription: number;
  proxyProviders?: Record<string, unknown>;
}): PreparedRefreshCacheResult {
  const { testUrl, testInterval } = getEffectiveTestOptions(params.config);
  const proxyProviders =
    params.proxyProviders ??
    buildProxyProvidersFromConfig(params.config, {
      testUrl,
      testInterval,
    });
  const hasProxyProviders = Boolean(
    proxyProviders && Object.keys(proxyProviders).length > 0
  );
  // 失败时也带上本次刷新后的 savedSources：调用方即使不更新节点/YAML 缓存，
  // 仍可把各源的最新健康记录（lastFetch）持久化到订阅配置里，否则全失败
  // 的那次刷新里记下的失败原因会随本次调用一起丢掉。
  const common = {
    proxyProviders,
    nodeCount: params.snapshot.nodes.length,
    savedSources: params.snapshot.savedSources,
  };
  // per-source 过滤规则（sourceFilters）也参与“空结果”判断：全局过滤 + 规则过滤后
  // 的有效节点数为 0 且无 proxy-providers 时才算空结果。标签匹配用本次刷新后的源列表。
  const nodeNameFilterResult = resolveNodeNameFilter(
    params.snapshot.nodes,
    params.config.nodeNameFilter,
    { sourceFilters: params.config.sourceFilters, sources: params.snapshot.savedSources }
  );

  if (params.snapshot.refreshableSourceCount > 0 && params.snapshot.refreshedSourceCount === 0) {
    return {
      ok: false,
      reason: "all_sources_failed",
      ...common,
    };
  }

  if (params.snapshot.nodes.length > params.maxNodesPerSubscription) {
    return {
      ok: false,
      reason: "node_quota_exceeded",
      maxNodesPerSubscription: params.maxNodesPerSubscription,
      ...common,
    };
  }

  if (nodeNameFilterResult.effectiveCount === 0 && !hasProxyProviders) {
    return {
      ok: false,
      reason: "empty_result",
      ...common,
    };
  }

  const refreshedConfig = reconcileNodeNameReferences(
    {
      ...params.config,
      sources: params.snapshot.savedSources,
    },
    {
      nodes: params.snapshot.nodes,
      renameMap: params.snapshot.renameMap,
    }
  );

  const generatedYaml = generateClashYaml(
    buildGenerateOptionsFromConfig(refreshedConfig, {
      nodes: params.snapshot.nodes,
      proxyProviders,
    })
  );

  return {
    ok: true,
    ...common,
    refreshedConfig,
    generatedYaml,
    cacheEntry: {
      nodes: params.snapshot.nodes,
      subscriptionInfo: params.snapshot.subscriptionInfo,
      generatedYaml,
    },
  };
}
