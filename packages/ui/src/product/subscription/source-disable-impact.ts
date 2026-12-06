import {
  describeSourceFilterRule,
  type SourceFilterRule,
} from "@subboost/core/subscription/node-name-filter";
import type { ProxyGroupAdvancedConfig } from "@subboost/core/types/config";

/** 影响检查只用到来源的这几个字段；用结构类型，避免与 store 互相依赖。 */
export type DisableImpactSourceLike = {
  id: string;
  name?: string;
  tag?: string;
  content?: string;
  enabled?: boolean;
};

export type SourceDisableImpact = {
  /** 该源当前节点数（禁用后将在下次刷新时从输出订阅中移除） */
  nodeCount: number;
  /** 来源显示名（tag 或内容摘要） */
  sourceLabel: string;
  /** 禁用后将失效的过滤规则描述（复用编辑器行内文案） */
  affectedFilterRules: string[];
  /** 将失去该源节点的分流组名 */
  affectedProxyGroups: string[];
};

/** 来源显示名：优先 tag，否则截断内容；与 buildSourceDisplayLabel 的 tag 优先口径一致。 */
export function describeSourceLabel(source: Pick<DisableImpactSourceLike, "tag" | "content">): string {
  const tag = typeof source.tag === "string" ? source.tag.trim() : "";
  if (tag) return tag;
  const content = typeof source.content === "string" ? source.content.trim() : "";
  if (!content) return "该订阅源";
  return content.length > 40 ? `${content.slice(0, 40)}…` : content;
}

/**
 * 计算禁用某条来源的影响。只做“核对”，不改任何状态。
 *
 * 会被影响的关联配置（经代码核对，来源的节点只被这两处引用）：
 * - 过滤规则（订阅配置顶层 sourceFilters）：作用范围仅指向此源的规则，
 *   或按标签匹配、且该标签只属于此源的规则——源一停，这些规则再也匹配不到节点；
 * - 分流组高级筛选（proxyGroupAdvanced）：sourceIds 里包含此源的分流组，
 *   禁用后该组失去这批节点。
 *
 * 规则的 enabled 缺失时按引擎口径视为启用（node-name-filter.ts：缺失默认 true）。
 * 其余“全部源”范围的节点名/协议规则仍对剩余节点生效，不单独列出；
 * 通用影响（N 个节点将从输出订阅移除）见返回的 nodeCount 与提示文案。
 */
export function describeSourceDisableImpact(args: {
  source: DisableImpactSourceLike;
  sources: readonly DisableImpactSourceLike[];
  nodeCount: number;
  sourceFilters?: readonly SourceFilterRule[] | null;
  proxyGroupAdvanced?: Readonly<Record<string, ProxyGroupAdvancedConfig>> | null;
}): SourceDisableImpact {
  const { source, sources, nodeCount } = args;
  const sourceFilters = args.sourceFilters ?? [];
  const proxyGroupAdvanced = args.proxyGroupAdvanced ?? {};

  const sourceTag = typeof source.tag === "string" ? source.tag.trim().toLowerCase() : "";
  // 除本源外，还有没有其他启用的源用同一个 tag（标签规则按 tag 精确匹配，大小写不敏感）。
  const tagSharedByAnotherEnabledSource =
    sourceTag !== "" &&
    sources.some(
      (other) =>
        other.id !== source.id &&
        other.enabled !== false &&
        typeof other.tag === "string" &&
        other.tag.trim().toLowerCase() === sourceTag
    );

  const affectedFilterRules: string[] = [];
  for (const rule of sourceFilters) {
    if (!rule || rule.enabled === false) continue;
    // 仅作用于此源的规则：源一停，规则再也匹配不到节点。
    if (rule.scope.kind === "source" && rule.scope.sourceId === source.id) {
      affectedFilterRules.push(describeSourceFilterRule(rule, [...sources]));
      continue;
    }
    // 按标签匹配的规则：该标签只属于此源时，标签随源一起消失，规则失效。
    if (
      rule.match.kind === "tag" &&
      sourceTag !== "" &&
      rule.match.value.trim().toLowerCase() === sourceTag &&
      !tagSharedByAnotherEnabledSource
    ) {
      affectedFilterRules.push(describeSourceFilterRule(rule, [...sources]));
    }
  }

  const affectedProxyGroups: string[] = [];
  for (const [groupName, config] of Object.entries(proxyGroupAdvanced)) {
    if (!config || !Array.isArray(config.sourceIds) || !config.sourceIds.includes(source.id)) continue;
    affectedProxyGroups.push(groupName);
  }

  return {
    nodeCount,
    sourceLabel: describeSourceLabel(source),
    affectedFilterRules,
    affectedProxyGroups,
  };
}

/** 禁用确认弹窗的文案：先写通用影响，再列被影响的关联配置；无影响时明确写“没有其他关联配置受影响”。 */
export function formatSourceDisableImpactDescription(impact: SourceDisableImpact): string {
  const lines = [
    `禁用后，「${impact.sourceLabel}」的 ${impact.nodeCount} 个节点将在下次刷新时从输出订阅中移除；来源本身保留，随时可重新启用。`,
  ];
  if (impact.affectedFilterRules.length > 0) {
    lines.push("", "以下过滤规则将失效：", ...impact.affectedFilterRules.map((rule) => `• ${rule}`));
  }
  if (impact.affectedProxyGroups.length > 0) {
    lines.push("", "以下分流组将失去该源节点：", ...impact.affectedProxyGroups.map((name) => `• ${name}`));
  }
  if (impact.affectedFilterRules.length === 0 && impact.affectedProxyGroups.length === 0) {
    lines.push("经检查，没有其他关联配置（过滤规则、分流组）依赖该源。");
  }
  return lines.join("\n");
}
