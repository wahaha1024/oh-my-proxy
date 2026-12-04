import { formatNodeNameFromTemplate } from "../node-name-template";
import { buildNodeContentKey, buildScopedNodeIdentityKey } from "../node-identity";
import { stripImportedNodeControlFields } from "./imported-node-controls";
import {
  getNodeOriginName,
  getNodeSourceIds,
  makeUniqueName,
  normalizeNodeOriginName,
  ORIGIN_NAME_KEY,
  SOURCE_IDS_KEY,
  withoutNodeSourceIds,
} from "./node-source-state";
import type { ParsedNode } from "../types/node";

export type SourceRefreshDescriptor = {
  sourceId: string;
  currentTag?: string;
  currentNameTemplate?: string;
  lastTag?: string;
  lastNameTemplate?: string;
  currentNodePrefix?: string;
  lastNodePrefix?: string;
  treatAsNewSource?: boolean;
  smartNodeMatchingEnabled?: boolean;
  deletedNodes?: DeletedNodeDescriptor[];
};

export type MergeSourceNodesResult = {
  nodes: ParsedNode[];
  renameMap: Map<string, string>;
};

export type DeletedNodeDescriptor = {
  originName?: unknown;
  name?: unknown;
  node?: ParsedNode;
};

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export function prepareSourceParsedNodes(
  nodes: ParsedNode[],
  descriptor: Pick<SourceRefreshDescriptor, "currentTag" | "currentNameTemplate" | "currentNodePrefix">
): ParsedNode[] {
  const tag = normalizeOptionalString(descriptor.currentTag);
  const template = normalizeOptionalString(descriptor.currentNameTemplate);
  const prefix = normalizeOptionalString(descriptor.currentNodePrefix);

  return nodes.map((node) => {
    const sanitizedNode = stripImportedNodeControlFields(node);
    const record = sanitizedNode as unknown as Record<string, unknown>;
    const originName = getNodeOriginName(sanitizedNode).trim();

    const displayName = formatNodeNameFromTemplate({
      originName,
      tag,
      template,
      prefix,
    });

    return ({
      ...record,
      name: displayName || originName,
      [ORIGIN_NAME_KEY]: originName,
    } as unknown as ParsedNode);
  });
}

export function detachSourceNodesFromState(
  stateNodes: ParsedNode[],
  sourceId: string
): MergeSourceNodesResult {
  const removed = new Set([sourceId]);
  const nextNodes: ParsedNode[] = [];

  for (const rawNode of stateNodes) {
    const node = normalizeNodeOriginName(rawNode);
    const next = withoutNodeSourceIds(node, removed);
    if (next) nextNodes.push(next);
  }

  return { nodes: nextNodes, renameMap: new Map<string, string>() };
}

export function mergeParsedSourceNodes(
  stateNodes: ParsedNode[],
  parsedNodes: ParsedNode[],
  deletedNodeNames: string[],
  descriptor: SourceRefreshDescriptor
): MergeSourceNodesResult {
  const sourceId = descriptor.sourceId;
  const lastTag = normalizeOptionalString(descriptor.lastTag);
  const lastNameTemplate = normalizeOptionalString(descriptor.lastNameTemplate);
  const lastNodePrefix = normalizeOptionalString(descriptor.lastNodePrefix);
  const treatAsNewSource = descriptor.treatAsNewSource === true;
  const smartNodeMatchingEnabled = descriptor.smartNodeMatchingEnabled !== false;

  const originOf = (node: ParsedNode) => getNodeOriginName(node).trim() || node.name;
  const keyOf = (node: ParsedNode) => buildScopedNodeIdentityKey(originOf(node), node);

  const mergeUnique = (map: Map<string, string | null>, key: string, value: string) => {
    const existed = map.get(key);
    if (existed === undefined) {
      map.set(key, value);
      return;
    }
    if (existed === value || existed === null) return;
    map.set(key, null);
  };

  const deleted = new Set(
    deletedNodeNames
      .filter((name) => typeof name === "string")
      .map((name) => name.trim())
      .filter(Boolean)
  );
  const deletedNodeKeys = new Set<string>();
  for (const item of Array.isArray(descriptor.deletedNodes) ? descriptor.deletedNodes : []) {
    if (!item?.node) continue;
    const node = normalizeNodeOriginName(item.node);
    const origin = normalizeOptionalString(item.originName) ?? (getNodeOriginName(node).trim() || node.name);
    if (!origin) continue;
    deletedNodeKeys.add(buildScopedNodeIdentityKey(origin, node));
  }

  const freshOriginCounts = new Map<string, number>();
  for (const rawNode of parsedNodes) {
    const node = normalizeNodeOriginName(rawNode);
    const origin = originOf(node);
    if (!origin) continue;
    freshOriginCounts.set(origin, (freshOriginCounts.get(origin) ?? 0) + 1);
  }

  const isDeleted = (node: ParsedNode, originNameRaw: string, displayNameRaw?: string): boolean => {
    const originName = (originNameRaw || "").trim();
    if (!originName) return false;
    if (deletedNodeKeys.has(buildScopedNodeIdentityKey(originName, node))) return true;

    // Legacy deletedNodeNames are only origin/display-name markers. When a source
    // emits many distinct nodes with the same default origin name, a single
    // coarse marker must not hide the entire batch.
    if ((freshOriginCounts.get(originName) ?? 0) > 1) return false;

    if (deleted.has(originName)) return true;

    const displayName = typeof displayNameRaw === "string" ? displayNameRaw.trim() : "";
    if (displayName && deleted.has(displayName)) return true;

    const previousAutoName = formatNodeNameFromTemplate({
      originName,
      tag: lastTag,
      template: lastNameTemplate,
      prefix: lastNodePrefix,
    });
    return Boolean(previousAutoName && deleted.has(previousAutoName));
  };

  const freshOrdered: ParsedNode[] = [];
  const freshSeenKeys = new Set<string>();
  const freshOriginNames = new Set<string>();
  const freshByOrigin = new Map<string, ParsedNode[]>();
  const freshKeyToOriginName = new Map<string, string | null>();
  const freshKeyWithoutServerToOriginName = new Map<string, string | null>();
  const freshKeyWithoutServerPortToOriginName = new Map<string, string | null>();
  const freshKeyWithoutAddressToOriginName = new Map<string, string | null>();

  for (const rawNode of parsedNodes) {
    const node = normalizeNodeOriginName(rawNode);
    const origin = originOf(node);
    if (!origin) continue;
    if (isDeleted(node, origin, node.name)) continue;

    const key = keyOf(node);
    if (freshSeenKeys.has(key)) continue;
    freshSeenKeys.add(key);

    freshOrdered.push(node);
    freshOriginNames.add(origin);
    const list = freshByOrigin.get(origin) ?? [];
    list.push(node);
    freshByOrigin.set(origin, list);
    mergeUnique(freshKeyToOriginName, buildNodeContentKey(node), origin);
    mergeUnique(freshKeyWithoutServerToOriginName, buildNodeContentKey(node, { ignoreServer: true }), origin);
    mergeUnique(
      freshKeyWithoutServerPortToOriginName,
      buildNodeContentKey(node, { ignoreServer: true, ignorePort: true }),
      origin
    );
    mergeUnique(
      freshKeyWithoutAddressToOriginName,
      buildNodeContentKey(node, {
        ignoreServer: true,
        ignorePort: true,
        ignoreSni: true,
        ignoreServername: true,
      }),
      origin
    );
  }

  const resolve = (value: string | null | undefined) =>
    typeof value === "string" && value.trim() ? value.trim() : null;

  const inferMatchingOriginName = (node: ParsedNode): string | null => {
    if (!smartNodeMatchingEnabled) return null;

    const inferred =
      resolve(freshKeyToOriginName.get(buildNodeContentKey(node))) ??
      resolve(freshKeyWithoutServerToOriginName.get(buildNodeContentKey(node, { ignoreServer: true }))) ??
      resolve(
        freshKeyWithoutServerPortToOriginName.get(
          buildNodeContentKey(node, { ignoreServer: true, ignorePort: true })
        )
      ) ??
      resolve(
        freshKeyWithoutAddressToOriginName.get(
          buildNodeContentKey(node, {
            ignoreServer: true,
            ignorePort: true,
            ignoreSni: true,
            ignoreServername: true,
          })
        )
      );
    return inferred && freshOriginNames.has(inferred) ? inferred : null;
  };

  const isUserRenamed = (nodeName: string, originName: string) => {
    if (treatAsNewSource) return false;
    const previousAutoName = formatNodeNameFromTemplate({
      originName,
      tag: lastTag,
      template: lastNameTemplate,
      prefix: lastNodePrefix,
    });
    return nodeName !== previousAutoName;
  };

  const hasExplicitOriginName = (node: ParsedNode): boolean => {
    const record = node as unknown as Record<string, unknown>;
    return typeof record[ORIGIN_NAME_KEY] === "string" && String(record[ORIGIN_NAME_KEY]).trim().length > 0;
  };

  const resolveOriginName = (
    node: ParsedNode,
    options: { allowDisplayNameFallback: boolean }
  ): string | null => {
    const record = node as unknown as Record<string, unknown>;
    const originRaw =
      typeof record[ORIGIN_NAME_KEY] === "string" && String(record[ORIGIN_NAME_KEY]).trim()
        ? String(record[ORIGIN_NAME_KEY]).trim()
        : "";

    const inferred = inferMatchingOriginName(node);
    if (originRaw && freshOriginNames.has(originRaw)) return originRaw;
    if (inferred) return inferred;

    const candidate = (node.name || "").trim();
    if (options.allowDisplayNameFallback && candidate && freshOriginNames.has(candidate)) {
      const sameTypeExists = freshOrdered.some((item) => originOf(item) === candidate && item.type === node.type);
      if (sameTypeExists) return candidate;
    }

    return originRaw ? originRaw : null;
  };

  const buildNextSourceIds = (existingSourceIds: string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const push = (raw: string) => {
      const sid = (raw || "").trim();
      if (!sid || seen.has(sid)) return;
      seen.add(sid);
      out.push(sid);
    };
    for (const id of existingSourceIds) push(id);
    push(sourceId);
    return out;
  };

  const mergeNodeWithFresh = (params: {
    stored: ParsedNode;
    fresh: ParsedNode;
    originName: string;
    desiredName: string;
    extraSourceIds: string[];
  }): ParsedNode => {
    const storedRecord = params.stored as unknown as Record<string, unknown>;
    const freshRecord = params.fresh as unknown as Record<string, unknown>;
    const preservedExtra = Object.fromEntries(
      Object.entries(storedRecord).filter(
        ([key]) => key.startsWith("_") && key !== ORIGIN_NAME_KEY && key !== SOURCE_IDS_KEY
      )
    );

    return ({
      ...freshRecord,
      ...preservedExtra,
      name: params.desiredName,
      [ORIGIN_NAME_KEY]: params.originName,
      [SOURCE_IDS_KEY]: buildNextSourceIds(params.extraSourceIds),
    } as unknown as ParsedNode);
  };

  const consumedFreshKeys = new Set<string>();
  const originConsumed = new Map<string, number>();
  const takeFresh = (originName: string): ParsedNode | null => {
    const list = freshByOrigin.get(originName);
    if (!list || list.length === 0) return null;
    const idx = originConsumed.get(originName) ?? 0;
    if (idx >= list.length) return null;
    originConsumed.set(originName, idx + 1);
    const fresh = list[idx];
    consumedFreshKeys.add(keyOf(fresh));
    return fresh;
  };

  const removed = new Set([sourceId]);
  const baseNodes: ParsedNode[] = [];
  const baseOldNames: Array<string | null> = [];
  const baseFixed: boolean[] = [];
  let hadExistingSourceNodes = false;

  const pushPlanned = (node: ParsedNode, oldName: string | null, fixedName: boolean) => {
    baseNodes.push(node);
    baseOldNames.push(oldName);
    baseFixed.push(fixedName);
  };

  for (const rawNode of stateNodes) {
    const explicitOriginName = hasExplicitOriginName(rawNode);
    const node = normalizeNodeOriginName(rawNode);
    const sourceIds = getNodeSourceIds(node);
    const allowDisplayNameFallback = smartNodeMatchingEnabled || !explicitOriginName;

    if (sourceIds.includes(sourceId)) {
      hadExistingSourceNodes = true;
      const previousOriginName = originOf(node);
      const originName = resolveOriginName(node, { allowDisplayNameFallback }) ?? previousOriginName;
      const fresh = originName ? takeFresh(originName) : null;

      const base = withoutNodeSourceIds(node, removed);
      if (!fresh) {
        if (base) pushPlanned(base, base.name, true);
        continue;
      }

      const keepUserName = previousOriginName ? isUserRenamed(node.name, previousOriginName) : false;
      const desiredName = keepUserName ? node.name : fresh.name;
      const extraIds = base ? getNodeSourceIds(base) : sourceIds.filter((id) => id !== sourceId);

      const merged = mergeNodeWithFresh({
        stored: node,
        fresh,
        originName: originName || originOf(fresh),
        desiredName,
        extraSourceIds: extraIds,
      });
      pushPlanned(merged, node.name, keepUserName);
      continue;
    }

    if (sourceIds.length === 0 && freshOriginNames.size > 0) {
      const originName = resolveOriginName(node, { allowDisplayNameFallback });
      if (originName && freshOriginNames.has(originName)) {
        hadExistingSourceNodes = true;
        const fresh = takeFresh(originName);
        if (!fresh) {
          continue;
        }

        const keepUserName = isUserRenamed(node.name, originName);
        const desiredName = keepUserName ? node.name : fresh.name;
        const merged = mergeNodeWithFresh({
          stored: node,
          fresh,
          originName,
          desiredName,
          extraSourceIds: [],
        });
        pushPlanned(merged, node.name, keepUserName);
        continue;
      }
    }

    pushPlanned(node, node.name, true);
  }

  const baseKeyToIndex = new Map<string, number>();
  baseNodes.forEach((node, idx) => baseKeyToIndex.set(keyOf(node), idx));

  const newNodes: ParsedNode[] = [];
  for (const node of freshOrdered) {
    const key = keyOf(node);
    if (consumedFreshKeys.has(key)) continue;

    const existingIndex = smartNodeMatchingEnabled ? baseKeyToIndex.get(key) : undefined;
    if (existingIndex !== undefined) {
      const existing = baseNodes[existingIndex];
      baseNodes[existingIndex] = mergeNodeWithFresh({
        stored: existing,
        fresh: node,
        originName: originOf(node),
        desiredName: existing.name,
        extraSourceIds: getNodeSourceIds(existing),
      });
      continue;
    }

    const record = node as unknown as Record<string, unknown>;
    const originName = originOf(node);
    newNodes.push(
      ({
        ...record,
        [ORIGIN_NAME_KEY]: originName,
        [SOURCE_IDS_KEY]: [sourceId],
      } as unknown as ParsedNode)
    );
  }

  const insertionIndex = (() => {
    if (!hadExistingSourceNodes) return baseNodes.length;
    for (let i = baseNodes.length - 1; i >= 0; i -= 1) {
      if (getNodeSourceIds(baseNodes[i]).includes(sourceId)) return i + 1;
    }
    return baseNodes.length;
  })();

  const combinedNodes =
    newNodes.length > 0
      ? [...baseNodes.slice(0, insertionIndex), ...newNodes, ...baseNodes.slice(insertionIndex)]
      : baseNodes;
  const combinedOldNames =
    newNodes.length > 0
      ? [...baseOldNames.slice(0, insertionIndex), ...new Array(newNodes.length).fill(null), ...baseOldNames.slice(insertionIndex)]
      : baseOldNames;
  const combinedFixed =
    newNodes.length > 0
      ? [...baseFixed.slice(0, insertionIndex), ...new Array(newNodes.length).fill(false), ...baseFixed.slice(insertionIndex)]
      : baseFixed;

  const renameMap = new Map<string, string>();
  const usedNames = new Set<string>();
  const nextNodes = combinedNodes.map((node) => node);

  const setNodeName = (idx: number, nextName: string) => {
    const node = nextNodes[idx];
    if (node.name === nextName) return;
    const record = node as unknown as Record<string, unknown>;
    nextNodes[idx] = ({ ...record, name: nextName } as unknown as ParsedNode);
  };

  for (let i = 0; i < nextNodes.length; i += 1) {
    if (!combinedFixed[i]) continue;
    const desired = nextNodes[i].name;
    const finalName = makeUniqueName(desired, usedNames);
    usedNames.add(finalName);
    setNodeName(i, finalName);
    const oldName = combinedOldNames[i];
    if (oldName && finalName !== oldName) renameMap.set(oldName, finalName);
  }

  for (let i = 0; i < nextNodes.length; i += 1) {
    if (combinedFixed[i]) continue;
    const desired = nextNodes[i].name;
    const finalName = makeUniqueName(desired, usedNames);
    usedNames.add(finalName);
    setNodeName(i, finalName);
    const oldName = combinedOldNames[i];
    if (oldName && finalName !== oldName) renameMap.set(oldName, finalName);
  }

  return { nodes: nextNodes, renameMap };
}

// ---------------------------------------------------------------------------
// 导入差异对比 + 回滚（Wave 2 E，分析报告第 10 项）
//
// 快照存放位置：订阅配置顶层字段 `previousNodesSnapshot`
// （sourceId -> 上一版节点快照），服务端
// normalizeSubscriptionConfigForPersistence 会透传顶层未知字段，因此无需
// Prisma 迁移。不要把快照挂到单个 source 对象上：
// normalizeSavedSourcesForPersistence 会按白名单过滤源字段，挂上去也会被丢掉。
// 每个源只保留上一版（一版），重导入时整体覆盖，不无限增长。
// ---------------------------------------------------------------------------

export const PREVIOUS_NODES_SNAPSHOT_CONFIG_KEY = "previousNodesSnapshot";
export const LAST_SOURCE_IMPORT_DIFFS_CONFIG_KEY = "lastSourceImportDiffs";

export type SourceNodeSnapshotEntry = {
  /** buildScopedNodeIdentityKey(originName, node)：originName + 节点内容。 */
  key: string;
  originName: string;
  /** 拍快照时的节点显示名（用于差异列表展示）。 */
  name: string;
  /** 节点内容（已清洗：去掉 _meta 等导入控制字段，只保留恢复所需的字段）。 */
  node: ParsedNode;
};

export type SourceNodesSnapshot = {
  sourceId: string;
  /** 拍快照的时间（毫秒时间戳）。 */
  takenAt: number;
  nodes: SourceNodeSnapshotEntry[];
};

/** config.previousNodesSnapshot：每个源只保留上一版快照。 */
export type PreviousNodesSnapshots = Record<string, SourceNodesSnapshot>;

export type SourceImportDiff = {
  sourceId: string;
  /** 对比的“上一版”快照的拍摄时间（毫秒时间戳）。 */
  takenAt: number;
  added: number;
  removed: number;
  modified: number;
  addedNames: string[];
  removedNames: string[];
  modifiedNames: string[];
};

/** config.lastSourceImportDiffs：每个源最近一次导入的差异摘要。 */
export type LastSourceImportDiffs = Record<string, SourceImportDiff>;

export type RestoreSourceNodesResult = {
  nodes: ParsedNode[];
  /** 按快照恢复的节点条数（包括被其他源共享、只需加回 sourceId 的节点）。 */
  restoredCount: number;
  /** 恢复时因名字冲突被改名的映射（旧名 -> 新名），供调用方修复引用。 */
  renameMap: Map<string, string>;
};

function sanitizeNodeForSnapshot(node: ParsedNode): ParsedNode {
  const record = node as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    // _meta 是解析器元数据，恢复不需要；其它 _ 开头字段是导入控制字段，
    // 只有 _originName（稳定身份）与 _sourceIds（来源归属）需要保留。
    if (key === "_meta") continue;
    if (key.startsWith("_") && key !== ORIGIN_NAME_KEY && key !== SOURCE_IDS_KEY) continue;
    out[key] = value;
  }
  return out as unknown as ParsedNode;
}

function originNameOf(node: ParsedNode): string {
  return getNodeOriginName(node).trim() || node.name;
}

function scopedKeyOf(node: ParsedNode): string {
  return buildScopedNodeIdentityKey(originNameOf(node), node);
}

/**
 * 对某源当前已有的节点拍快照。同一指纹的重复节点只保留第一条。
 * 注意：快照存的是节点内容本身——订阅记录里本来就以同样方式持久化
 * 整个节点列表（含节点凭证），快照没有引入新的敏感信息类别；
 * 除节点内容外不存任何东西（不存源 URL、token、userinfo）。
 */
export function buildSourceNodesSnapshot(
  sourceId: string,
  nodes: ParsedNode[],
  now: number = Date.now()
): SourceNodesSnapshot {
  const sid = (sourceId || "").trim();
  const seen = new Set<string>();
  const entries: SourceNodeSnapshotEntry[] = [];

  for (const rawNode of nodes) {
    const node = normalizeNodeOriginName(rawNode);
    const originName = originNameOf(node);
    if (!originName) continue;
    const sanitized = sanitizeNodeForSnapshot(node);
    const key = buildScopedNodeIdentityKey(originName, sanitized);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ key, originName, name: node.name, node: sanitized });
  }

  return { sourceId: sid, takenAt: now, nodes: entries };
}

type DiffNodeView = {
  contentKey: string;
  name: string;
};

/**
 * 按节点身份对比上一版快照与当前节点。
 *
 * 判定规则（与 mergeParsedSourceNodes 的匹配口径一致）：
 * - 身份 = 节点 originName（buildScopedNodeIdentityKey 的 scope 部分）；
 *   同一 originName 的多个节点按出现顺序逐个配对。
 * - 新增：当前有、上一版没有的身份（同身份多出来的条数也算新增）。
 * - 删除：上一版有、当前没有的身份（同身份少掉的条数也算删除）。
 * - 修改：身份相同、但 buildNodeContentKey（指纹的内容部分）变了。
 *   只改显示名不算修改（内容指纹本来就不含 name）。
 */
export function diffSourceNodesSnapshot(
  snapshot: SourceNodesSnapshot,
  currentNodes: ParsedNode[]
): SourceImportDiff {
  const groupOld = new Map<string, SourceNodeSnapshotEntry[]>();
  for (const entry of snapshot.nodes) {
    const list = groupOld.get(entry.originName) ?? [];
    list.push(entry);
    groupOld.set(entry.originName, list);
  }

  const groupNew = new Map<string, DiffNodeView[]>();
  for (const rawNode of currentNodes) {
    const node = normalizeNodeOriginName(rawNode);
    const originName = originNameOf(node);
    if (!originName) continue;
    const list = groupNew.get(originName) ?? [];
    list.push({ contentKey: buildNodeContentKey(node), name: node.name });
    groupNew.set(originName, list);
  }

  const addedNames: string[] = [];
  const removedNames: string[] = [];
  const modifiedNames: string[] = [];

  const origins = new Set([...groupOld.keys(), ...groupNew.keys()]);
  for (const origin of origins) {
    const oldList = groupOld.get(origin) ?? [];
    const newList = groupNew.get(origin) ?? [];
    const paired = Math.min(oldList.length, newList.length);
    for (let i = 0; i < paired; i += 1) {
      if (buildNodeContentKey(oldList[i].node) !== newList[i].contentKey) {
        modifiedNames.push(oldList[i].name);
      }
    }
    for (let i = paired; i < newList.length; i += 1) addedNames.push(newList[i].name);
    for (let i = paired; i < oldList.length; i += 1) removedNames.push(oldList[i].name);
  }

  return {
    sourceId: snapshot.sourceId,
    takenAt: snapshot.takenAt,
    added: addedNames.length,
    removed: removedNames.length,
    modified: modifiedNames.length,
    addedNames,
    removedNames,
    modifiedNames,
  };
}

/**
 * 把某源的节点恢复到快照里的上一版，只动该源的节点：
 * - 先把该源的 sourceId 从所有节点上剥掉（被其他源共享的节点保留下来，
 *   只去掉该源的归属；只属于该源的节点被移除）。
 * - 再把快照节点接回去：仍在列表里的同指纹节点只加回 sourceId，
 *   其余按快照内容追加；追加时名字冲突用 makeUniqueName 改名。
 * - 恢复的节点插回该源节点原来所在的位置（没有则追加到末尾）。
 * 快照 sourceId 与传入的不一致时返回 null（调用方应按 sourceId 取快照）。
 */
export function restoreSourceNodesFromSnapshot(
  stateNodes: ParsedNode[],
  sourceId: string,
  snapshot: SourceNodesSnapshot | null | undefined
): RestoreSourceNodesResult | null {
  const sid = (sourceId || "").trim();
  if (!sid || !snapshot || snapshot.sourceId !== sid) return null;

  const removed = new Set([sid]);
  const stripped: ParsedNode[] = [];
  let insertAt = -1;
  for (const rawNode of stateNodes) {
    const node = normalizeNodeOriginName(rawNode);
    if (getNodeSourceIds(node).includes(sid)) {
      if (insertAt < 0) insertAt = stripped.length;
      const next = withoutNodeSourceIds(node, removed);
      if (next) stripped.push(next);
      continue;
    }
    stripped.push(node);
  }

  const strippedIndexByKey = new Map<string, number>();
  stripped.forEach((node, index) => {
    const key = scopedKeyOf(node);
    if (!strippedIndexByKey.has(key)) strippedIndexByKey.set(key, index);
  });

  const usedNames = new Set(stripped.map((node) => node.name));
  const renameMap = new Map<string, string>();
  const toInsert: ParsedNode[] = [];
  let restoredCount = 0;

  for (const entry of snapshot.nodes) {
    restoredCount += 1;
    const snapshotNode = normalizeNodeOriginName(entry.node);
    const existingIndex = strippedIndexByKey.get(entry.key) ?? strippedIndexByKey.get(scopedKeyOf(snapshotNode));
    if (existingIndex !== undefined) {
      const existing = stripped[existingIndex];
      if (!getNodeSourceIds(existing).includes(sid)) {
        stripped[existingIndex] = ({
          ...(existing as unknown as Record<string, unknown>),
          [SOURCE_IDS_KEY]: [...getNodeSourceIds(existing), sid],
        } as unknown as ParsedNode);
      }
      continue;
    }

    const desiredName = snapshotNode.name || entry.name || entry.originName;
    const finalName = makeUniqueName(desiredName, usedNames);
    usedNames.add(finalName);
    if (finalName !== snapshotNode.name) renameMap.set(snapshotNode.name, finalName);
    toInsert.push(({
      ...(snapshotNode as unknown as Record<string, unknown>),
      name: finalName,
      [ORIGIN_NAME_KEY]: entry.originName,
      [SOURCE_IDS_KEY]: [sid],
    } as unknown as ParsedNode));
  }

  const nodes =
    toInsert.length === 0
      ? stripped
      : insertAt < 0
        ? [...stripped, ...toInsert]
        : [...stripped.slice(0, insertAt), ...toInsert, ...stripped.slice(insertAt)];

  return { nodes, restoredCount, renameMap };
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isStorableNode(value: unknown): value is ParsedNode {
  if (!isRecordLike(value)) return false;
  return typeof value.name === "string" && typeof value.type === "string";
}

/**
 * 校验并归一化从订阅配置里读回的 previousNodesSnapshot
 * （非法条目直接丢弃；每个源只保留上一版）。
 */
export function normalizePreviousNodesSnapshots(value: unknown): PreviousNodesSnapshots {
  if (!isRecordLike(value)) return {};
  const out: PreviousNodesSnapshots = {};
  for (const [sourceId, raw] of Object.entries(value)) {
    const sid = (sourceId || "").trim();
    if (!sid || !isRecordLike(raw)) continue;
    if (typeof raw.sourceId === "string" && raw.sourceId.trim() && raw.sourceId.trim() !== sid) continue;
    if (!Array.isArray(raw.nodes)) continue;
    const takenAt =
      typeof raw.takenAt === "number" && Number.isFinite(raw.takenAt) ? raw.takenAt : 0;
    // 快照条目是 { key, originName, name, node }，节点在 entry.node 里；
    // 裸节点数组也容忍（直接当节点用）。
    const nodes: ParsedNode[] = [];
    for (const item of raw.nodes as unknown[]) {
      if (isRecordLike(item) && isStorableNode(item.node)) nodes.push(item.node);
      else if (isStorableNode(item)) nodes.push(item);
    }
    const snapshot = buildSourceNodesSnapshot(sid, nodes);
    snapshot.takenAt = takenAt;
    out[sid] = snapshot;
  }
  return out;
}

/** 校验并归一化从订阅配置里读回的 lastSourceImportDiffs（非法条目直接丢弃）。 */
export function normalizeLastSourceImportDiffs(value: unknown): LastSourceImportDiffs {
  if (!isRecordLike(value)) return {};
  const out: LastSourceImportDiffs = {};
  for (const [sourceId, raw] of Object.entries(value)) {
    const sid = (sourceId || "").trim();
    if (!sid || !isRecordLike(raw)) continue;
    if (typeof raw.sourceId === "string" && raw.sourceId.trim() && raw.sourceId.trim() !== sid) continue;
    const toCount = (input: unknown): number =>
      typeof input === "number" && Number.isFinite(input) && input >= 0 ? Math.floor(input) : 0;
    const toNames = (input: unknown): string[] =>
      Array.isArray(input)
        ? input.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim())
        : [];
    out[sid] = {
      sourceId: sid,
      takenAt: typeof raw.takenAt === "number" && Number.isFinite(raw.takenAt) ? raw.takenAt : 0,
      added: toCount(raw.added),
      removed: toCount(raw.removed),
      modified: toCount(raw.modified),
      addedNames: toNames(raw.addedNames),
      removedNames: toNames(raw.removedNames),
      modifiedNames: toNames(raw.modifiedNames),
    };
  }
  return out;
}
