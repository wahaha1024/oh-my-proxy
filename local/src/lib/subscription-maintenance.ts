import { randomUUID } from "node:crypto";
import { PROXY_GROUP_MODULES } from "@subboost/core/generator/proxy-groups";
import { REGION_PRESETS, normalizeProxyGroupAdvancedConfig } from "@subboost/core/proxy-group-advanced";
import { normalizeRuleModelFromConfig } from "@subboost/core/rules/rule-model";
import { reconcileNodeNameReferences } from "@subboost/core/subscription/node-name-references";
import { orderNodesBySourceOrder } from "@subboost/core/subscription/node-source-order";
import { getNodeSourceIds } from "@subboost/core/subscription/node-source-state";
import {
  mergeParsedSourceNodes,
  prepareSourceParsedNodes,
  type DeletedNodeDescriptor,
} from "@subboost/core/subscription/source-node-refresh";
import type { SubscriptionImportErrorCategory } from "@subboost/core/subscription/import-error";
import {
  hasSubscriptionUserInfo,
  normalizeSubscriptionUserInfo,
  parseSubscriptionUserInfo,
  resolveSubscriptionUserInfo,
  type SubscriptionUserInfo,
} from "@subboost/core/subscription/subscription-userinfo";
import {
  DEFAULT_LOAD_BALANCE_STRATEGY,
  isLoadBalanceStrategy,
  isProxyGroupGroupType,
  type BuiltinRuleEdits,
  type CustomProxyGroup,
  type CustomRule,
  type CustomRuleSet,
  type LoadBalanceStrategy,
  type NodeRegion,
  type ProxyGroupAdvancedConfig,
  type ProxyGroupGroupType,
  type ProxyGroupMemberRef,
  type ProxyGroupRuleTarget,
} from "@subboost/core/types/config";
import type { ParsedNode } from "@subboost/core/types/node";
import {
  buildSourceFetchFailureHealth,
  buildSourceFetchSuccessHealth,
  normalizeSavedSourcesForPersistence,
  type SavedSource,
} from "@subboost/server-core/subscription";
import { encryptJson } from "./crypto";
import { normalizeLocalAutoUpdateIntervalSeconds } from "./auto-update-policy";
import type { LocalApiErrorCode } from "./http";
import { prisma } from "./prisma";
import {
  buildSubscriptionFetchCallbacks,
  MAX_NODES_PER_SUBSCRIPTION,
  readSubscriptionSecrets,
  type SubscriptionRow,
} from "./subscription-service";
import { scheduleSubscriptionYaml } from "./yaml-jobs";

/**
 * 订阅维护 API 的服务层：面板里“改配置再保存”做的事，拆成小步、可单独调用的
 * 服务端操作。每个写操作都用 updatedAt 做 CAS，冲突时返回 409 而不是静默覆盖；
 * 写完后和 updateSubscription 一样调度 YAML 缓存重建，所以不需要单独“保存”。
 */

export class MaintenanceError extends Error {
  readonly status: number;
  readonly code: LocalApiErrorCode;

  constructor(status: number, code: LocalApiErrorCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function badRequest(message: string): MaintenanceError {
  return new MaintenanceError(400, "VALIDATION_ERROR", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function getConfigSources(config: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(config.sources)) return [];
  return config.sources.filter((source): source is Record<string, unknown> => isRecord(source));
}

function getCustomProxyGroups(config: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(config.customProxyGroups)) return [];
  return config.customProxyGroups.filter((group): group is Record<string, unknown> => isRecord(group));
}

type LoadedSubscription = {
  row: SubscriptionRow;
  secrets: ReturnType<typeof readSubscriptionSecrets>;
};

async function loadMaintenanceSubscription(ownerId: string, id: string): Promise<LoadedSubscription | null> {
  const row = await prisma.subscription.findFirst({
    where: { id, ownerId },
    include: { autoUpdateState: true },
  });
  if (!row) return null;
  return { row, secrets: readSubscriptionSecrets(row) };
}

/** 用 updatedAt 做 CAS 写回；返回 false 表示期间订阅被改过（调用方应报 409）。 */
async function casUpdateSubscription(
  id: string,
  expectedUpdatedAt: Date,
  data: Record<string, unknown>,
): Promise<boolean> {
  const updated = await prisma.subscription.updateMany({
    where: { id, updatedAt: expectedUpdatedAt },
    data: { ...data, updatedAt: new Date() },
  });
  return updated.count === 1;
}

function requireObjectBody(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) throw badRequest("Request body must be a JSON object.");
  return body;
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export type MaintenanceSourcePatch = {
  nodePrefix?: string | null;
  tag?: string | null;
  nameTemplate?: string | null;
  enabled?: boolean;
  content?: string;
  userinfoUrl?: string | null;
  userinfoUserAgent?: string | null;
};

const SOURCE_PATCH_FIELDS = new Set([
  "nodePrefix",
  "tag",
  "nameTemplate",
  "enabled",
  "content",
  "userinfoUrl",
  "userinfoUserAgent",
]);

function applySourcePatch(source: Record<string, unknown>, patch: MaintenanceSourcePatch): Record<string, unknown> {
  const next = { ...source };
  for (const [key, value] of Object.entries(patch)) {
    if (key === "enabled") {
      if (typeof value !== "boolean") throw badRequest("enabled must be a boolean.");
      next.enabled = value;
      continue;
    }
    if (key === "content") {
      const content = trimmedString(value);
      if (!content) throw badRequest("content must be a non-empty string.");
      next.content = content;
      continue;
    }
    // nodePrefix / tag / nameTemplate / userinfoUrl / userinfoUserAgent：
    // 传字符串改值，传 null 或空字符串清除该字段。
    if (typeof value !== "string" && value !== null) {
      throw badRequest(`${key} must be a string or null.`);
    }
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (trimmed) next[key] = trimmed;
    else delete next[key];
  }
  return next;
}

export async function getSubscriptionSource(
  ownerId: string,
  subscriptionId: string,
  sourceId: string,
): Promise<SavedSource | null> {
  const loaded = await loadMaintenanceSubscription(ownerId, subscriptionId);
  if (!loaded) return null;
  const sources = normalizeSavedSourcesForPersistence(loaded.secrets.config.sources);
  return sources.find((source) => source.id === sourceId) ?? null;
}

export async function patchSubscriptionSource(
  ownerId: string,
  subscriptionId: string,
  sourceId: string,
  patchBody: unknown,
): Promise<SavedSource | null> {
  const patch = requireObjectBody(patchBody) as MaintenanceSourcePatch;
  for (const key of Object.keys(patch)) {
    if (!SOURCE_PATCH_FIELDS.has(key)) throw badRequest(`Unknown source field: ${key}.`);
  }
  if (Object.keys(patch).length === 0) throw badRequest("No source fields to update.");

  const loaded = await loadMaintenanceSubscription(ownerId, subscriptionId);
  if (!loaded) return null;
  const { row, secrets } = loaded;
  const sources = getConfigSources(secrets.config);
  const index = sources.findIndex((source) => source.id === sourceId);
  if (index < 0) return null;

  const patched = sources.map((source, i) => (i === index ? applySourcePatch(source, patch) : source));
  const normalized = normalizeSavedSourcesForPersistence(patched);
  const updated = normalized.find((source) => source.id === sourceId);
  if (!updated) throw badRequest("Source could not be saved after update.");

  const nextConfig = { ...secrets.config, sources: normalized };
  const persisted = await casUpdateSubscription(row.id, row.updatedAt, {
    encryptedConfig: encryptJson(nextConfig),
  });
  if (!persisted) {
    throw new MaintenanceError(409, "CONFLICT", "Subscription changed while updating the source.");
  }
  await scheduleSubscriptionYaml(row.token);
  return updated;
}

export type RefreshSubscriptionSourceResult =
  | {
      ok: true;
      subscriptionId: string;
      source: SavedSource;
      nodeCount: number;
      previousNodeCount: number;
      renamed: Array<{ from: string; to: string }>;
      updatedAt: string;
    }
  | {
      ok: false;
      error: string;
      code: "SOURCE_NOT_REFRESHABLE" | "SOURCE_REFRESH_FAILED" | "SUBSCRIPTION_CHANGED";
      status: number;
      source?: SavedSource;
    };

function getDeletedNodeNames(config: Record<string, unknown>): string[] {
  if (!Array.isArray(config.deletedNodeNames)) return [];
  return config.deletedNodeNames
    .filter((name): name is string => typeof name === "string")
    .map((name) => name.trim())
    .filter(Boolean);
}

function getDeletedNodes(config: Record<string, unknown>): DeletedNodeDescriptor[] {
  if (!Array.isArray(config.deletedNodes)) return [];
  return config.deletedNodes.filter(
    (item): item is DeletedNodeDescriptor => Boolean(item) && typeof item === "object" && !Array.isArray(item),
  );
}

// buildSubscriptionFetchCallbacks().fetchUrlNodes 返回的形状（与
// refresh-node-snapshot.ts 里的 UrlNodeFetchResult 一致）。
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

export async function refreshSubscriptionSource(
  ownerId: string,
  subscriptionId: string,
  sourceId: string,
): Promise<RefreshSubscriptionSourceResult | null> {
  const loaded = await loadMaintenanceSubscription(ownerId, subscriptionId);
  if (!loaded) return null;
  const { row, secrets } = loaded;
  const sources = getConfigSources(secrets.config);
  const sourceIndex = sources.findIndex((item) => item.id === sourceId);
  if (sourceIndex < 0) return null;
  const normalizedSources = normalizeSavedSourcesForPersistence(sources);
  const source = normalizedSources.find((item) => item.id === sourceId);
  if (!source) return null;
  if (source.enabled === false) {
    return { ok: false, error: "Source is disabled.", code: "SOURCE_NOT_REFRESHABLE", status: 400 };
  }
  if (source.type !== "url" || source.useProxyProviders === true) {
    return {
      ok: false,
      error: "Only enabled URL sources can be refreshed.",
      code: "SOURCE_NOT_REFRESHABLE",
      status: 400,
    };
  }

  // 与 refreshNodeSnapshot 的单源分支完全一致：只对这一个源抓取、合并，
  // 其余源的节点原样保留（共享节点也不会丢另一源的 _sourceIds）。
  // 订阅级 subscriptionInfo 是全源聚合，不在这里改写。
  const startedAt = Date.now();
  const callbacks = buildSubscriptionFetchCallbacks();
  const previousNodeCount = secrets.nodes.filter((node) => getNodeSourceIds(node).includes(sourceId)).length;
  const fetched: UrlNodeFetchResult = await callbacks.fetchUrlNodes(source);

  const withUpdatedSource = (nextSource: SavedSource): SavedSource[] =>
    normalizedSources.map((item) => (item.id === sourceId ? nextSource : item));

  if (!fetched.ok || fetched.nodes.length === 0) {
    const firstParseError =
      Array.isArray(fetched.errors) && typeof fetched.errors[0] === "string" ? fetched.errors[0] : null;
    const errorMessage =
      fetched.errorInfo?.detail || fetched.errorInfo?.message || fetched.error || firstParseError || "未解析到可用节点";
    // 抓取失败：节点不动，只把失败健康记录写回该源（与全量刷新全失败时的处理一致）。
    const failedSource: SavedSource = {
      ...source,
      lastFetch: buildSourceFetchFailureHealth({
        startedAt,
        now: Date.now(),
        httpStatus: fetched.responseStatus,
        nodeCount: previousNodeCount,
        previousNodeCount,
        errorMessage,
        errorCategory: fetched.errorInfo?.category ?? (firstParseError ? "parse" : undefined),
        publicReason: fetched.publicReason ?? null,
      }),
    };
    await casUpdateSubscription(row.id, row.updatedAt, {
      encryptedConfig: encryptJson({ ...secrets.config, sources: withUpdatedSource(failedSource) }),
    });
    return {
      ok: false,
      error: errorMessage,
      code: "SOURCE_REFRESH_FAILED",
      status: 502,
      source: failedSource,
    };
  }

  const parsedNodes = prepareSourceParsedNodes(fetched.nodes, {
    currentTag: source.tag,
    currentNameTemplate: source.nameTemplate,
    currentNodePrefix: source.nodePrefix,
  });
  const merged = mergeParsedSourceNodes(secrets.nodes, parsedNodes, getDeletedNodeNames(secrets.config), {
    sourceId: source.id,
    currentTag: source.tag,
    currentNameTemplate: source.nameTemplate,
    lastTag: source.lastParsedTag,
    lastNameTemplate: source.lastParsedNameTemplate,
    lastNodePrefix: source.lastParsedNodePrefix,
    treatAsNewSource: Boolean(
      source.lastParsedContent &&
        source.lastParsedContent.trim() &&
        source.lastParsedContent.trim() !== source.content.trim(),
    ),
    smartNodeMatchingEnabled: secrets.config.smartNodeMatchingEnabled !== false,
    deletedNodes: getDeletedNodes(secrets.config),
  });

  let nextSource: SavedSource = { ...source };
  const recordSourceUserInfo = (info: SubscriptionUserInfo | undefined) => {
    const normalized = normalizeSubscriptionUserInfo(info);
    if (hasSubscriptionUserInfo(normalized)) {
      nextSource = { ...nextSource, subscriptionUserInfo: normalized };
    } else {
      const { subscriptionUserInfo: _removed, ...rest } = nextSource;
      nextSource = rest;
    }
  };
  const userInfoHeader = fetched.headers?.["subscription-userinfo"];
  if (userInfoHeader) {
    recordSourceUserInfo(resolveSubscriptionUserInfo(parseSubscriptionUserInfo(userInfoHeader), fetched.nodes));
  }
  if (source.userinfoUrl || source.userinfoUserAgent) {
    const headers = await callbacks.fetchUrlUserInfo(source);
    const supplementalHeader = headers?.["subscription-userinfo"];
    if (supplementalHeader) {
      recordSourceUserInfo(resolveSubscriptionUserInfo(parseSubscriptionUserInfo(supplementalHeader)));
    }
  }
  // 记录本次实际应用到节点名上的前缀，作为下一次刷新的基线（与全量刷新一致）。
  const prefix = typeof source.nodePrefix === "string" ? source.nodePrefix.trim() : "";
  if (prefix) {
    nextSource.lastParsedNodePrefix = prefix;
  } else {
    delete nextSource.lastParsedNodePrefix;
  }
  const nodeCount = merged.nodes.filter((node) => getNodeSourceIds(node).includes(sourceId)).length;
  nextSource.lastFetch = buildSourceFetchSuccessHealth({
    startedAt,
    now: Date.now(),
    httpStatus: fetched.responseStatus,
    nodeCount,
    previousNodeCount,
  });

  const nextNodes = orderNodesBySourceOrder(merged.nodes, secrets.config);
  if (nextNodes.length > MAX_NODES_PER_SUBSCRIPTION) {
    return {
      ok: false,
      error: `Node count cannot exceed ${MAX_NODES_PER_SUBSCRIPTION}.`,
      code: "SOURCE_REFRESH_FAILED",
      status: 502,
      source: nextSource,
    };
  }
  const nextConfig = reconcileAllNodeNameReferences(
    { ...secrets.config, sources: withUpdatedSource(nextSource) },
    { nodes: nextNodes, renameMap: merged.renameMap },
  );
  const persisted = await casUpdateSubscription(row.id, row.updatedAt, {
    encryptedNodes: encryptJson(nextNodes),
    encryptedConfig: encryptJson(nextConfig),
  });
  if (!persisted) {
    return {
      ok: false,
      error: "Subscription changed while refresh was in progress.",
      code: "SUBSCRIPTION_CHANGED",
      status: 409,
      source: nextSource,
    };
  }
  await scheduleSubscriptionYaml(row.token);
  return {
    ok: true,
    subscriptionId: row.id,
    source: nextSource,
    nodeCount,
    previousNodeCount,
    renamed: [...merged.renameMap.entries()].map(([from, to]) => ({ from, to })),
    updatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Proxy groups (custom groups only; builtin module groups are configured
// through proxyGroupAdvanced + enabledGroups in the full config)
// ---------------------------------------------------------------------------

export type MaintenanceGroupPatch = {
  name?: string;
  emoji?: string;
  enabled?: boolean;
  description?: string | null;
  groupType?: ProxyGroupGroupType;
  strategy?: LoadBalanceStrategy;
  advanced?: ProxyGroupAdvancedConfig;
};

const GROUP_PATCH_FIELDS = new Set([
  "name",
  "emoji",
  "enabled",
  "description",
  "groupType",
  "strategy",
  "advanced",
]);

const VALID_REGIONS = new Set<string>(REGION_PRESETS.map((preset) => preset.id));

function validateMemberRef(
  value: unknown,
  context: { nodeNames: Set<string>; moduleIds: Set<string>; customIds: Set<string> },
  label: string,
): ProxyGroupMemberRef {
  if (!isRecord(value)) throw badRequest(`${label} must be an object.`);
  if (value.kind === "node") {
    const name = trimmedString(value.name);
    if (!name) throw badRequest(`${label} (node) must have a name.`);
    if (!context.nodeNames.has(name)) throw badRequest(`${label} references unknown node: ${name}.`);
    return { kind: "node", name };
  }
  if (value.kind === "module" || value.kind === "custom") {
    const id = trimmedString(value.id);
    if (!id) throw badRequest(`${label} (${value.kind}) must have an id.`);
    const known = value.kind === "module" ? context.moduleIds : context.customIds;
    if (!known.has(id)) throw badRequest(`${label} references unknown ${value.kind} group: ${id}.`);
    return { kind: value.kind, id };
  }
  if (value.kind === "direct") return { kind: "direct" };
  if (value.kind === "reject") return { kind: "reject" };
  throw badRequest(`${label} has an unknown kind.`);
}

function applyAdvancedPatch(
  existing: ProxyGroupAdvancedConfig,
  patch: Record<string, unknown>,
  context: { sourceIds: Set<string>; nodeNames: Set<string>; moduleIds: Set<string>; customIds: Set<string> },
): ProxyGroupAdvancedConfig {
  const next: Record<string, unknown> = { ...existing };
  for (const [key, value] of Object.entries(patch)) {
    if (key === "sourceIds") {
      if (!Array.isArray(value)) throw badRequest("advanced.sourceIds must be an array of source ids.");
      const ids: string[] = [];
      for (const item of value) {
        const id = trimmedString(item);
        if (!id) throw badRequest("advanced.sourceIds must contain non-empty strings.");
        if (!context.sourceIds.has(id)) throw badRequest(`advanced.sourceIds references unknown source: ${id}.`);
        if (!ids.includes(id)) ids.push(id);
      }
      if (ids.length > 0) next.sourceIds = ids;
      else delete next.sourceIds;
      continue;
    }
    if (key === "regions") {
      if (!Array.isArray(value)) throw badRequest("advanced.regions must be an array.");
      const regions: NodeRegion[] = [];
      for (const item of value) {
        if (typeof item !== "string" || !VALID_REGIONS.has(item.trim().toLowerCase())) {
          throw badRequest(`advanced.regions contains an unknown region: ${String(item)}.`);
        }
        const region = item.trim().toLowerCase() as NodeRegion;
        if (!regions.includes(region)) regions.push(region);
      }
      if (regions.length > 0) next.regions = regions;
      else delete next.regions;
      continue;
    }
    if (key === "includeRegex" || key === "excludeRegex") {
      if (value !== null && typeof value !== "string") throw badRequest(`advanced.${key} must be a string or null.`);
      const pattern = typeof value === "string" ? value.trim() : "";
      if (pattern) {
        try {
          new RegExp(pattern, "i");
        } catch {
          throw badRequest(`advanced.${key} is not a valid regular expression.`);
        }
        next[key] = pattern;
      } else {
        delete next[key];
      }
      continue;
    }
    if (key === "groupType") {
      if (!isProxyGroupGroupType(value)) throw badRequest(`advanced.groupType is not a valid group type: ${String(value)}.`);
      next.groupType = value;
      continue;
    }
    if (key === "strategy") {
      if (!isLoadBalanceStrategy(value)) throw badRequest(`advanced.strategy is not a valid load-balance strategy: ${String(value)}.`);
      next.strategy = value;
      continue;
    }
    if (key === "extraMembers" || key === "excludedMembers" || key === "memberOrder") {
      if (!Array.isArray(value)) throw badRequest(`advanced.${key} must be an array.`);
      const members = value.map((item, i) => validateMemberRef(item, context, `advanced.${key}[${i}]`));
      if (members.length > 0) next[key] = members;
      else delete next[key];
      continue;
    }
    throw badRequest(`Unknown advanced field: ${key}.`);
  }
  // 归一化一次：strategy 只在 load-balance 组上保留（与生成器口径一致）。
  const normalized = normalizeProxyGroupAdvancedConfig(next);
  return normalized;
}

export async function getSubscriptionGroup(
  ownerId: string,
  subscriptionId: string,
  groupId: string,
): Promise<CustomProxyGroup | null> {
  const loaded = await loadMaintenanceSubscription(ownerId, subscriptionId);
  if (!loaded) return null;
  const groups = getCustomProxyGroups(loaded.secrets.config);
  const group = groups.find((item) => item.id === groupId);
  if (!group) return null;
  return group as unknown as CustomProxyGroup;
}

export async function patchSubscriptionGroup(
  ownerId: string,
  subscriptionId: string,
  groupId: string,
  patchBody: unknown,
): Promise<CustomProxyGroup | null> {
  const patch = requireObjectBody(patchBody) as MaintenanceGroupPatch;
  for (const key of Object.keys(patch)) {
    if (!GROUP_PATCH_FIELDS.has(key)) throw badRequest(`Unknown group field: ${key}.`);
  }
  if (Object.keys(patch).length === 0) throw badRequest("No group fields to update.");

  const loaded = await loadMaintenanceSubscription(ownerId, subscriptionId);
  if (!loaded) return null;
  const { row, secrets } = loaded;
  const groups = getCustomProxyGroups(secrets.config);
  const index = groups.findIndex((group) => group.id === groupId);
  if (index < 0) return null;
  const group = groups[index];

  const nodeNames = new Set(secrets.nodes.map((node) => node.name.trim()).filter(Boolean));
  const moduleIds = new Set(PROXY_GROUP_MODULES.map((module) => module.id));
  const customIds = new Set(groups.map((item) => String(item.id)));
  const sourceIds = new Set(getConfigSources(secrets.config).map((source) => String(source.id)));

  const next: Record<string, unknown> = { ...group };
  if ("name" in patch) {
    const name = trimmedString(patch.name);
    if (!name) throw badRequest("name must be a non-empty string.");
    if (groups.some((item, i) => i !== index && item.name === name)) {
      throw badRequest(`Another proxy group is already named: ${name}.`);
    }
    next.name = name;
  }
  if ("emoji" in patch) {
    if (typeof patch.emoji !== "string") throw badRequest("emoji must be a string.");
    next.emoji = patch.emoji;
  }
  if ("enabled" in patch) {
    if (typeof patch.enabled !== "boolean") throw badRequest("enabled must be a boolean.");
    next.enabled = patch.enabled;
  }
  if ("description" in patch) {
    if (patch.description !== null && typeof patch.description !== "string") {
      throw badRequest("description must be a string or null.");
    }
    const description = typeof patch.description === "string" ? patch.description.trim() : "";
    if (description) next.description = description;
    else delete next.description;
  }
  const effectiveGroupType = patch.groupType ?? group.groupType;
  if ("groupType" in patch) {
    if (!isProxyGroupGroupType(patch.groupType)) {
      throw badRequest(`groupType is not a valid group type: ${String(patch.groupType)}.`);
    }
    next.groupType = patch.groupType;
  }
  if ("strategy" in patch) {
    if (patch.strategy !== undefined && !isLoadBalanceStrategy(patch.strategy)) {
      throw badRequest(`strategy is not a valid load-balance strategy: ${String(patch.strategy)}.`);
    }
    if (effectiveGroupType !== "load-balance") {
      throw badRequest("strategy only applies to load-balance groups.");
    }
    next.strategy = patch.strategy ?? DEFAULT_LOAD_BALANCE_STRATEGY;
  }
  if ("advanced" in patch) {
    if (!isRecord(patch.advanced)) throw badRequest("advanced must be an object.");
    const existing = isRecord(group.advanced) ? (group.advanced as ProxyGroupAdvancedConfig) : {};
    next.advanced = applyAdvancedPatch(existing, patch.advanced as Record<string, unknown>, {
      sourceIds,
      nodeNames,
      moduleIds,
      customIds,
    });
  }

  const updatedGroup = next as unknown as CustomProxyGroup;
  const nextGroups = groups.map((item, i) => (i === index ? updatedGroup : (item as unknown as CustomProxyGroup)));
  let nextConfig: Record<string, unknown> = { ...secrets.config, customProxyGroups: nextGroups };

  // 改名时顺带改掉按旧名引用的分流规则目标（字符串目标按名字引用内置/自定义组）；
  // 按 id 引用的目标不受影响。
  if ("name" in patch && typeof group.name === "string" && group.name !== next.name) {
    const oldName = group.name;
    const rules = Array.isArray(nextConfig.customRules) ? nextConfig.customRules : [];
    nextConfig = {
      ...nextConfig,
      customRules: rules.map((rule) => {
        if (!isRecord(rule) || rule.target !== oldName) return rule;
        return { ...rule, target: next.name };
      }),
    };
  }

  const persisted = await casUpdateSubscription(row.id, row.updatedAt, {
    encryptedConfig: encryptJson(nextConfig),
  });
  if (!persisted) {
    throw new MaintenanceError(409, "CONFLICT", "Subscription changed while updating the proxy group.");
  }
  await scheduleSubscriptionYaml(row.token);
  return updatedGroup;
}

// ---------------------------------------------------------------------------
// Node renames
// ---------------------------------------------------------------------------

/**
 * reconcileNodeNameReferences 只处理 listenerPorts / dialerProxyGroups /
 * proxyGroupAdvanced（内置模块组），不处理 customProxyGroups[].advanced 里的
 * 成员引用。改名 API 在此基础上再补一次自定义组的成员重映射，否则改名后
 * 节点会悄悄从自定义组的 memberOrder / extraMembers 里掉出去。
 */
function remapCustomProxyGroupMembers(
  config: Record<string, unknown>,
  renameMap: ReadonlyMap<string, string>,
  availableNames: ReadonlySet<string>,
): Record<string, unknown> {
  if (!Array.isArray(config.customProxyGroups)) return config;
  const remapList = (value: unknown): unknown => {
    if (!Array.isArray(value)) return value;
    const out: unknown[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      if (!isRecord(item) || item.kind !== "node" || typeof item.name !== "string") {
        out.push(item);
        continue;
      }
      const nextName = renameMap.get(item.name.trim()) ?? item.name.trim();
      if (!nextName || !availableNames.has(nextName) || seen.has(nextName)) continue;
      seen.add(nextName);
      out.push(nextName === item.name ? item : { ...item, name: nextName });
    }
    return out;
  };
  return {
    ...config,
    customProxyGroups: config.customProxyGroups.map((rawGroup) => {
      if (!isRecord(rawGroup) || !isRecord(rawGroup.advanced)) return rawGroup;
      const advanced = rawGroup.advanced;
      return {
        ...rawGroup,
        advanced: {
          ...advanced,
          ...(Object.hasOwn(advanced, "extraMembers")
            ? { extraMembers: remapList(advanced.extraMembers) }
            : {}),
          ...(Object.hasOwn(advanced, "excludedMembers")
            ? { excludedMembers: remapList(advanced.excludedMembers) }
            : {}),
          ...(Object.hasOwn(advanced, "memberOrder") ? { memberOrder: remapList(advanced.memberOrder) } : {}),
        },
      };
    }),
  };
}

function reconcileAllNodeNameReferences(
  config: Record<string, unknown>,
  options: { nodes: ParsedNode[]; renameMap: Map<string, string> },
): Record<string, unknown> {
  const reconciled = reconcileNodeNameReferences(config, options) as Record<string, unknown>;
  const availableNames = new Set(options.nodes.map((node) => node.name.trim()).filter(Boolean));
  return remapCustomProxyGroupMembers(reconciled, options.renameMap, availableNames);
}

export async function renameSubscriptionNodes(
  ownerId: string,
  subscriptionId: string,
  renamesBody: unknown,
): Promise<{ renamed: Array<{ from: string; to: string }>; nodeCount: number } | null> {
  const body = requireObjectBody(renamesBody);
  if (!Array.isArray(body.renames) || body.renames.length === 0) {
    throw badRequest("renames must be a non-empty array.");
  }
  if (body.renames.length > MAX_NODES_PER_SUBSCRIPTION) {
    throw badRequest(`renames cannot exceed ${MAX_NODES_PER_SUBSCRIPTION}.`);
  }

  const renames: Array<{ from: string; to: string }> = [];
  const seenFrom = new Set<string>();
  const seenTo = new Set<string>();
  for (const [i, item] of body.renames.entries()) {
    if (!isRecord(item)) throw badRequest(`renames[${i}] must be an object.`);
    const from = trimmedString(item.from);
    const to = trimmedString(item.to);
    if (!from || !to) throw badRequest(`renames[${i}] must have non-empty from and to.`);
    if (from === to) throw badRequest(`renames[${i}] from and to are the same: ${from}.`);
    if (seenFrom.has(from)) throw badRequest(`Duplicate rename source: ${from}.`);
    if (seenTo.has(to)) throw badRequest(`Duplicate rename target: ${to}.`);
    seenFrom.add(from);
    seenTo.add(to);
    renames.push({ from, to });
  }

  const loaded = await loadMaintenanceSubscription(ownerId, subscriptionId);
  if (!loaded) return null;
  const { row, secrets } = loaded;
  const existingNames = new Set(secrets.nodes.map((node) => node.name));
  for (const { from, to } of renames) {
    if (!existingNames.has(from)) throw badRequest(`Unknown node: ${from}.`);
    if (existingNames.has(to) && !seenFrom.has(to)) {
      throw badRequest(`Rename target already exists: ${to}.`);
    }
  }

  const renameMap = new Map(renames.map(({ from, to }) => [from, to] as const));
  const nextNodes: ParsedNode[] = secrets.nodes.map((node) =>
    renameMap.has(node.name) ? { ...node, name: renameMap.get(node.name) as string } : node,
  );
  const nextConfig = reconcileAllNodeNameReferences(secrets.config, { nodes: nextNodes, renameMap });
  const persisted = await casUpdateSubscription(row.id, row.updatedAt, {
    encryptedNodes: encryptJson(nextNodes),
    encryptedConfig: encryptJson(nextConfig),
  });
  if (!persisted) {
    throw new MaintenanceError(409, "CONFLICT", "Subscription changed while renaming nodes.");
  }
  await scheduleSubscriptionYaml(row.token);
  return { renamed: renames, nodeCount: nextNodes.length };
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export type MaintenanceRulesPatch = {
  customRules?: CustomRule[];
  customRuleSets?: CustomRuleSet[];
  builtinRuleEdits?: BuiltinRuleEdits;
  enabledRules?: string[];
  ruleOrder?: string[];
};

const RULES_PATCH_FIELDS = new Set(["customRules", "customRuleSets", "builtinRuleEdits", "enabledRules", "ruleOrder"]);

const CUSTOM_RULE_TYPES = new Set([
  "DOMAIN",
  "DOMAIN-SUFFIX",
  "DOMAIN-KEYWORD",
  "IP-CIDR",
  "IP-CIDR6",
  "GEOIP",
  "GEOSITE",
  "PROCESS-NAME",
  "DST-PORT",
  "SRC-PORT",
]);

function validateRuleTarget(value: unknown, label: string): ProxyGroupRuleTarget {
  if (typeof value === "string") {
    const target = value.trim();
    if (!target) throw badRequest(`${label} must be a non-empty string or a group reference.`);
    return target;
  }
  if (isRecord(value) && (value.kind === "module" || value.kind === "custom")) {
    const id = trimmedString(value.id);
    if (!id) throw badRequest(`${label} must have an id.`);
    return { kind: value.kind, id };
  }
  throw badRequest(`${label} must be a non-empty string or a group reference.`);
}

function validateCustomRules(value: unknown): CustomRule[] {
  if (!Array.isArray(value)) throw badRequest("customRules must be an array.");
  const seen = new Set<string>();
  const out: CustomRule[] = [];
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) throw badRequest(`customRules[${index}] must be an object.`);
    if (typeof item.type !== "string" || !CUSTOM_RULE_TYPES.has(item.type)) {
      throw badRequest(`customRules[${index}] has an unknown type: ${String(item.type)}.`);
    }
    const ruleValue = trimmedString(item.value);
    if (!ruleValue) throw badRequest(`customRules[${index}] must have a non-empty value.`);
    const target = validateRuleTarget(item.target, `customRules[${index}].target`);
    const id = trimmedString(item.id) ?? randomUUID();
    if (seen.has(id)) throw badRequest(`Duplicate custom rule id: ${id}.`);
    seen.add(id);
    out.push({
      id,
      type: item.type as CustomRule["type"],
      value: ruleValue,
      target,
      ...(typeof item.noResolve === "boolean" ? { noResolve: item.noResolve } : {}),
    });
  }
  return out;
}

function validateCustomRuleSets(value: unknown): CustomRuleSet[] {
  if (!Array.isArray(value)) throw badRequest("customRuleSets must be an array.");
  const normalized = normalizeRuleModelFromConfig({ customRuleSets: value }).customRuleSets;
  const kept = new Set(normalized.map((ruleSet) => ruleSet.id));
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) throw badRequest(`customRuleSets[${index}] must be an object.`);
    const id = trimmedString(item.id);
    if (!id) throw badRequest(`customRuleSets[${index}] must have an id.`);
    if (!kept.has(id)) throw badRequest(`customRuleSets[${index}] is invalid and was rejected: ${id}.`);
  }
  return normalized;
}

function validateBuiltinRuleEdits(value: unknown): BuiltinRuleEdits {
  if (!isRecord(value)) throw badRequest("builtinRuleEdits must be an object.");
  const out: BuiltinRuleEdits = {};
  for (const [key, edit] of Object.entries(value)) {
    const id = key.trim();
    if (!id) throw badRequest("builtinRuleEdits keys must be non-empty strings.");
    if (!isRecord(edit)) throw badRequest(`builtinRuleEdits.${id} must be an object.`);
    if (edit.enabled !== undefined && edit.enabled !== false) {
      throw badRequest(`builtinRuleEdits.${id}.enabled can only be false.`);
    }
    const target = edit.target === undefined ? undefined : validateRuleTarget(edit.target, `builtinRuleEdits.${id}.target`);
    out[id] = {
      ...(target !== undefined ? { target } : {}),
      ...(edit.enabled === false ? { enabled: false } : {}),
    };
  }
  return out;
}

function validateStringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw badRequest(`${label} must be an array of strings.`);
  const out: string[] = [];
  for (const item of value) {
    const entry = trimmedString(item);
    if (!entry) throw badRequest(`${label} must contain non-empty strings.`);
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

export async function patchSubscriptionRules(
  ownerId: string,
  subscriptionId: string,
  patchBody: unknown,
): Promise<MaintenanceRulesPatch | null> {
  const patch = requireObjectBody(patchBody);
  for (const key of Object.keys(patch)) {
    if (!RULES_PATCH_FIELDS.has(key)) throw badRequest(`Unknown rules field: ${key}.`);
  }
  if (Object.keys(patch).length === 0) throw badRequest("No rules fields to update.");

  const validated: MaintenanceRulesPatch = {};
  if ("customRules" in patch) validated.customRules = validateCustomRules(patch.customRules);
  if ("customRuleSets" in patch) validated.customRuleSets = validateCustomRuleSets(patch.customRuleSets);
  if ("builtinRuleEdits" in patch) validated.builtinRuleEdits = validateBuiltinRuleEdits(patch.builtinRuleEdits);
  if ("enabledRules" in patch) validated.enabledRules = validateStringList(patch.enabledRules, "enabledRules");
  if ("ruleOrder" in patch) validated.ruleOrder = validateStringList(patch.ruleOrder, "ruleOrder");

  const loaded = await loadMaintenanceSubscription(ownerId, subscriptionId);
  if (!loaded) return null;
  const { row, secrets } = loaded;
  const nextConfig = { ...secrets.config, ...validated };
  const persisted = await casUpdateSubscription(row.id, row.updatedAt, {
    encryptedConfig: encryptJson(nextConfig),
  });
  if (!persisted) {
    throw new MaintenanceError(409, "CONFLICT", "Subscription changed while updating rules.");
  }
  await scheduleSubscriptionYaml(row.token);
  return validated;
}

// ---------------------------------------------------------------------------
// Settings (auto-update interval + smart node matching)
// ---------------------------------------------------------------------------

export type MaintenanceSettingsPatch = {
  autoUpdateInterval?: number | null;
  smartNodeMatchingEnabled?: boolean;
};

const SETTINGS_PATCH_FIELDS = new Set(["autoUpdateInterval", "smartNodeMatchingEnabled"]);

export async function patchSubscriptionSettings(
  ownerId: string,
  subscriptionId: string,
  patchBody: unknown,
): Promise<{ autoUpdateInterval: number | null; smartNodeMatchingEnabled: boolean } | null> {
  const patch = requireObjectBody(patchBody) as MaintenanceSettingsPatch;
  for (const key of Object.keys(patch)) {
    if (!SETTINGS_PATCH_FIELDS.has(key)) throw badRequest(`Unknown settings field: ${key}.`);
  }
  if (Object.keys(patch).length === 0) throw badRequest("No settings fields to update.");

  let nextAutoUpdateInterval: number | null | undefined;
  if ("autoUpdateInterval" in patch) {
    try {
      nextAutoUpdateInterval = normalizeLocalAutoUpdateIntervalSeconds(patch.autoUpdateInterval);
    } catch (error) {
      throw badRequest(error instanceof Error ? error.message : "Invalid autoUpdateInterval.");
    }
  }
  if ("smartNodeMatchingEnabled" in patch && typeof patch.smartNodeMatchingEnabled !== "boolean") {
    throw badRequest("smartNodeMatchingEnabled must be a boolean.");
  }

  const loaded = await loadMaintenanceSubscription(ownerId, subscriptionId);
  if (!loaded) return null;
  const { row, secrets } = loaded;
  const currentSmartNodeMatching = secrets.config.smartNodeMatchingEnabled !== false;
  const nextSmartNodeMatching =
    typeof patch.smartNodeMatchingEnabled === "boolean" ? patch.smartNodeMatchingEnabled : currentSmartNodeMatching;
  const data: Record<string, unknown> = {};
  if (nextAutoUpdateInterval !== undefined) data.autoUpdateInterval = nextAutoUpdateInterval;
  if (nextSmartNodeMatching !== currentSmartNodeMatching) {
    data.encryptedConfig = encryptJson({ ...secrets.config, smartNodeMatchingEnabled: nextSmartNodeMatching });
  }
  const resetAutoUpdateState =
    nextAutoUpdateInterval !== undefined && nextAutoUpdateInterval !== null && row.autoUpdateInterval === null;
  if (Object.keys(data).length === 0) {
    return {
      autoUpdateInterval: row.autoUpdateInterval ?? null,
      smartNodeMatchingEnabled: currentSmartNodeMatching,
    };
  }
  const persisted = await casUpdateSubscription(row.id, row.updatedAt, data);
  if (!persisted) {
    throw new MaintenanceError(409, "CONFLICT", "Subscription changed while updating settings.");
  }
  if (resetAutoUpdateState) {
    await prisma.subscriptionAutoUpdateState
      .upsert({
        where: { subscriptionId: row.id },
        create: {
          subscriptionId: row.id,
          externalFailureCount: 0,
          failureSourceState: null,
          lastFailedAt: null,
          lastAttemptedAt: null,
          nodeQuotaFailureCount: 0,
          lastNodeQuotaExceededAt: null,
          lastNodeQuotaActual: null,
          lastNodeQuotaLimit: null,
          disabledAt: null,
          disabledReason: null,
          disabledPreviousInterval: null,
        },
        update: {
          externalFailureCount: 0,
          failureSourceState: null,
          lastFailedAt: null,
          lastAttemptedAt: null,
          nodeQuotaFailureCount: 0,
          lastNodeQuotaExceededAt: null,
          lastNodeQuotaActual: null,
          lastNodeQuotaLimit: null,
          disabledAt: null,
          disabledReason: null,
          disabledPreviousInterval: null,
        },
      })
      .catch(() => undefined);
  }
  await scheduleSubscriptionYaml(row.token);
  return {
    autoUpdateInterval: nextAutoUpdateInterval !== undefined ? nextAutoUpdateInterval : (row.autoUpdateInterval ?? null),
    smartNodeMatchingEnabled: nextSmartNodeMatching,
  };
}
