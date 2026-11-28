import { getNodeSourceIds } from "@subboost/core/subscription/node-source-state";
import { isSubscriptionInfoNodeName } from "@subboost/core/subscription/info-node-name";
import type { ParsedNode } from "@subboost/core/types/node";

/**
 * 按 config.sources 的顺序对节点做稳定分组重排。
 * 每个源内部保持原有相对顺序；未能匹配到任何源的节点保留在末尾。
 *
 * 生成 YAML、刷新快照、保存订阅三处共用同一套规则，
 * 保证「节点管理」里的顺序与「订阅链接（导入源）」顺序一致。
 */
export function orderNodesBySourceOrder(
  nodes: ParsedNode[],
  config: Record<string, unknown>
): ParsedNode[] {
  const rawSources = Array.isArray(config.sources) ? config.sources : [];
  const sourceOrder: string[] = [];
  for (const item of rawSources) {
    if (!item || typeof item !== "object") continue;
    const id = (item as Record<string, unknown>).id;
    if (typeof id === "string" && id.trim()) sourceOrder.push(id.trim());
  }
  if (sourceOrder.length < 2) return nodes;

  const rank = new Map<string, number>();
  sourceOrder.forEach((id, index) => rank.set(id, index));

  const rankOf = (node: ParsedNode): number => {
    const ids = getNodeSourceIds(node);
    let best = Number.MAX_SAFE_INTEGER;
    for (const id of ids) {
      const r = rank.get(id);
      if (r !== undefined && r < best) best = r;
    }
    return best;
  };

  return nodes
    .map((node, index) => ({
      node,
      index,
      rank: rankOf(node),
      // 机场把用量/到期等信息写成节点时，这些节点的名字会随数值变化，
      // 合并去重后容易漂到源内末尾。这里把它们固定在所属源的最前面。
      infoRank: isSubscriptionInfoNodeName(node.name) ? 0 : 1,
    }))
    .sort((a, b) =>
      a.rank === b.rank
        ? a.infoRank === b.infoRank
          ? a.index - b.index
          : a.infoRank - b.infoRank
        : a.rank - b.rank
    )
    .map((entry) => entry.node);
}
