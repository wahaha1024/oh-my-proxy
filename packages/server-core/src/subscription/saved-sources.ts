import { tryNormalizeSubscriptionUrlInput } from "@subboost/core/subscription/url-input";
import {
  hasSubscriptionUserInfo,
  normalizeSubscriptionUserInfo,
  type SubscriptionUserInfo,
} from "@subboost/core/subscription/subscription-userinfo";
import {
  normalizeSourceFetchHealth,
  type SourceFetchHealth,
} from "./source-health";

export type SavedSourceType = "url" | "yaml" | "nodes";

export type SavedSource = {
  id: string;
  type: SavedSourceType;
  content: string;
  useProxyProviders?: boolean;
  /**
   * 是否启用：默认启用（字段缺失 = 启用，保证老数据兼容）；
   * false = 保留配置但不参与抓取/合并（禁用不删除）。
   * 与 GroupListenerBinding 的 enabled 约定一致。
   */
  enabled?: boolean;
  userinfoUrl?: string;
  userinfoUserAgent?: string;
  subscriptionUserInfo?: SubscriptionUserInfo;
  /** 最近一次抓取的健康信息（Wave 2 D 路）；无记录表示从未抓取。 */
  lastFetch?: SourceFetchHealth;
  tag?: string;
  nameTemplate?: string;
  nodePrefix?: string;
  lastParsedContent?: string;
  lastParsedTag?: string;
  lastParsedNameTemplate?: string;
  lastParsedNodePrefix?: string;
};

export type NormalizeSavedSourcesForPersistenceOptions = {
  fallbackUrls?: readonly unknown[];
  idFactory?: () => string;
  splitUrlLines?: boolean;
};

function toTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeUrlContent(value: string): string {
  return tryNormalizeSubscriptionUrlInput(value) ?? value;
}

function normalizeSavedSourceUserInfo(value: unknown): SubscriptionUserInfo | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const normalized = normalizeSubscriptionUserInfo(value as SubscriptionUserInfo);
  return hasSubscriptionUserInfo(normalized) ? normalized : undefined;
}

export function normalizeSavedSourcesForPersistence(
  rawSources: unknown,
  options: NormalizeSavedSourcesForPersistenceOptions = {}
): SavedSource[] {
  const out: SavedSource[] = [];
  const usedIds = new Set<string>();
  let fallbackIndex = 0;

  const nextGeneratedId = (): string => toTrimmedString(options.idFactory?.()) ?? `source_${++fallbackIndex}`;

  const nextId = (preferred?: string): string => {
    const base = toTrimmedString(preferred) ?? nextGeneratedId();
    if (!usedIds.has(base)) {
      usedIds.add(base);
      return base;
    }

    let i = 2;
    let candidate = `${base}-${i}`;
    while (usedIds.has(candidate)) {
      i += 1;
      candidate = `${base}-${i}`;
    }
    usedIds.add(candidate);
    return candidate;
  };

  const buildSource = (
    record: Record<string, unknown>,
    type: SavedSourceType,
    content: string,
    preferredId?: string
  ): SavedSource => {
    const userinfoUrl = toTrimmedString(record.userinfoUrl);
    const userinfoUserAgent = toTrimmedString(record.userinfoUserAgent);
    const subscriptionUserInfo = normalizeSavedSourceUserInfo(record.subscriptionUserInfo);
    const lastFetch = normalizeSourceFetchHealth(record.lastFetch);
    const tag = toTrimmedString(record.tag);
    const nameTemplate = toTrimmedString(record.nameTemplate);
    const nodePrefix = toTrimmedString(record.nodePrefix);
    const lastParsedContent = toTrimmedString(record.lastParsedContent);
    const lastParsedTag = toTrimmedString(record.lastParsedTag);
    const lastParsedNameTemplate = toTrimmedString(record.lastParsedNameTemplate);
    const lastParsedNodePrefix = toTrimmedString(record.lastParsedNodePrefix);

    return {
      id: nextId(preferredId),
      type,
      content: type === "url" ? normalizeUrlContent(content) : content,
      ...(type === "url" && record.useProxyProviders === true ? { useProxyProviders: true } : {}),
      // 禁用标记只持久化 false：缺失即启用，与老数据形态一致；
      // 不写这一行，buildSource 重建对象时会把前端开关的值悄悄丢掉。
      ...(record.enabled === false ? { enabled: false } : {}),
      ...(type === "url" && userinfoUrl ? { userinfoUrl: normalizeUrlContent(userinfoUrl) } : {}),
      ...(type === "url" && userinfoUserAgent ? { userinfoUserAgent } : {}),
      ...(subscriptionUserInfo ? { subscriptionUserInfo } : {}),
      ...(lastFetch ? { lastFetch } : {}),
      ...(tag ? { tag } : {}),
      ...(nameTemplate ? { nameTemplate } : {}),
      ...(nodePrefix ? { nodePrefix } : {}),
      ...(lastParsedContent
        ? { lastParsedContent: type === "url" ? normalizeUrlContent(lastParsedContent) : lastParsedContent }
        : {}),
      ...(lastParsedTag ? { lastParsedTag } : {}),
      ...(lastParsedNameTemplate ? { lastParsedNameTemplate } : {}),
      ...(lastParsedNodePrefix ? { lastParsedNodePrefix } : {}),
    };
  };

  if (Array.isArray(rawSources)) {
    for (const item of rawSources) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const type = record.type;
      const content = toTrimmedString(record.content);
      if ((type !== "url" && type !== "yaml" && type !== "nodes") || !content) continue;

      const preferredId = toTrimmedString(record.id);
      if (type === "url" && options.splitUrlLines) {
        const lines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        for (const line of lines) {
          out.push(buildSource(record, type, line, preferredId));
        }
        continue;
      }

      out.push(buildSource(record, type, content, preferredId));
    }
  }

  if (out.length > 0) return out;

  for (const rawUrl of options.fallbackUrls ?? []) {
    const content = toTrimmedString(rawUrl);
    if (!content) continue;
    const normalized = normalizeUrlContent(content);
    out.push({
      id: nextId(undefined),
      type: "url",
      content: normalized,
      lastParsedContent: normalized,
    });
  }

  return out;
}
