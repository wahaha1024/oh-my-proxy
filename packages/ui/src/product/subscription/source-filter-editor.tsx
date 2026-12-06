import * as React from "react";
import type { ParsedNode } from "@subboost/core/types/node";
import type { NodeNameFilterConfig } from "@subboost/core/subscription/node-name-filter";
import {
  SOURCE_FILTER_MATCH_KINDS,
  SOURCE_FILTER_MATCH_KIND_LABELS,
  createSourceFilterRule,
  resolveNodeNameFilter,
  validateSourceFilterRules,
  type SourceFilterMatchKind,
  type SourceFilterRule,
} from "@subboost/core/subscription/node-name-filter";
import { cn } from "@subboost/ui/lib/utils";

/**
 * 节点过滤规则编辑器（持久化 per-source 规则，订阅配置顶层 `sourceFilters`）。
 *
 * 本组件尚未挂载到现有页面（由总负责人统一挂载），是纯受控组件：
 * 父级传入当前规则 + 节点/源列表，编辑后通过 onChange 回传完整规则数组。
 *
 * 建议挂载位置（二选一，见底部注释）：
 *  1. 节点管理区 `node-management-section.tsx`：与全局节点名过滤（自动处理弹窗）
 *     的编辑入口并列，复用其 `nodes / nodeNameFilter / sources`，可直接显示
 *     “被过滤 N 个”；
 *  2. 订阅源编辑区（源编辑弹窗 / 源列表附近）：与“作用范围”里的源选择联动。
 * 挂载时需补一个 store 写入动作（见 definitions.ts 的 sourceFilters 字段）：
 * `setSourceFilters: (rules) => setAndGenerateConfig(() => ({ sourceFilters:
 * parseSourceFilterRules(rules) }))`（settings-actions.ts），以及保存时把
 * `sourceFilters` 写进订阅配置 payload（use-subscription-link.tsx，与
 * nodeNameFilter 同位置；服务端 normalizeSubscriptionConfigForPersistence
 * 会透传该顶层字段，刷新时经 {...config, sources} 保留）。
 */

export type SourceFilterEditorSource = {
  id: string;
  name?: string;
  tag?: string;
  type?: string;
};

export type SourceFilterEditorProps = {
  /** 当前规则（受控）。 */
  rules: SourceFilterRule[];
  /** 订阅源列表：用于“作用范围”下拉与“标签”匹配（取源的 tag）。 */
  sources?: SourceFilterEditorSource[];
  /** 当前节点列表：传入后实时计算“被过滤 N 个”及每条规则的过滤数。 */
  nodes?: ParsedNode[];
  /** 全局节点名过滤（可选）：传入后汇总数含全局过滤的排除量。 */
  nodeNameFilter?: NodeNameFilterConfig;
  /** 规则数组变化时回调（增删改、开关启用均走这里）。 */
  onChange: (rules: SourceFilterRule[]) => void;
};

const COMMON_PROTOCOLS = [
  "ss",
  "ssr",
  "vmess",
  "vless",
  "trojan",
  "hysteria",
  "hysteria2",
  "tuic",
  "snell",
  "wireguard",
  "anytls",
  "socks5",
  "http",
];

const MATCH_VALUE_PLACEHOLDERS: Record<SourceFilterMatchKind, string> = {
  "name-contains": "如：过期 / 剩余流量",
  "name-regex": "如：^HK.*到期",
  protocol: "如：vless",
  tag: "如：机场A（订阅源的 tag）",
};

function sourceDisplayName(source: SourceFilterEditorSource): string {
  if (typeof source.name === "string" && source.name.trim()) return source.name.trim();
  if (typeof source.tag === "string" && source.tag.trim()) return source.tag.trim();
  return source.id;
}

function scopeSelectValue(rule: SourceFilterRule): string {
  return rule.scope.kind === "all" ? "all" : `source:${rule.scope.sourceId}`;
}

export function SourceFilterEditor({
  rules,
  sources,
  nodes,
  nodeNameFilter,
  onChange,
}: SourceFilterEditorProps) {
  const safeRules = React.useMemo(() => (Array.isArray(rules) ? rules : []), [rules]);
  const safeSources = React.useMemo(() => (Array.isArray(sources) ? sources : []), [sources]);

  // 实时试算：被过滤总数 + 每条规则的过滤数（节点按首条命中规则归属）。
  const filterResult = React.useMemo(() => {
    if (!nodes) return null;
    return resolveNodeNameFilter(nodes, nodeNameFilter, {
      sourceFilters: safeRules,
      sources: safeSources,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, nodeNameFilter, safeRules, safeSources]);

  const perRuleCountById = React.useMemo(() => {
    const out = new Map<string, number>();
    for (const item of filterResult?.perRuleExcludedCounts ?? []) {
      out.set(item.ruleId, item.count);
    }
    return out;
  }, [filterResult]);

  // 校验当前规则（空匹配值、非法正则/协议等），错误显示在对应行下方。
  const validationErrorsByIndex = React.useMemo(() => {
    const out = new Map<number, string>();
    const result = validateSourceFilterRules(safeRules);
    if (!result.ok) {
      for (const error of result.errors) {
        if (error.index === undefined) continue;
        if (!out.has(error.index)) out.set(error.index, error.message);
      }
    }
    return out;
  }, [safeRules]);

  const enabledRuleCount = safeRules.filter((rule) => rule.enabled).length;

  const updateRule = (index: number, patch: Partial<SourceFilterRule>) => {
    onChange(safeRules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));
  };

  const updateMatch = (
    index: number,
    patch: Partial<SourceFilterRule["match"]>
  ) => {
    const rule = safeRules[index];
    if (!rule) return;
    updateRule(index, { match: { ...rule.match, ...patch } });
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">节点过滤规则</h3>
        {filterResult ? (
          <span className="text-xs text-muted-foreground">
            被过滤 {filterResult.excludedCount} 个
            {enabledRuleCount > 0
              ? `（其中过滤规则排除 ${filterResult.sourceFilterExcludedCount} 个）`
              : ""}
            {` / 共 ${filterResult.rawCount} 个节点`}
          </span>
        ) : enabledRuleCount > 0 ? (
          <span className="text-xs text-muted-foreground">
            已启用 {enabledRuleCount} 条规则
          </span>
        ) : null}
        <button
          type="button"
          onClick={() => onChange([...safeRules, createSourceFilterRule()])}
          className={cn(
            "ml-auto inline-flex h-7 shrink-0 items-center rounded-md border px-2 text-xs",
            "border-input bg-background hover:bg-accent hover:text-accent-foreground"
          )}
        >
          新增过滤规则
        </button>
      </div>

      {safeRules.length === 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          暂无过滤规则：按源、标签、协议或节点名排除不需要的节点，刷新与重新导入时自动应用，排除的节点不进入最终节点列表。
        </p>
      ) : (
        <ul className="space-y-2">
          {safeRules.map((rule, index) => {
            const error = validationErrorsByIndex.get(index);
            const count = perRuleCountById.get(rule.id);
            return (
              <li
                key={rule.id}
                className="space-y-1.5 rounded-md border border-input p-2"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    aria-label={`第 ${index + 1} 条规则的作用范围`}
                    value={scopeSelectValue(rule)}
                    onChange={(event) => {
                      const value = event.target.value;
                      updateRule(index, {
                        scope:
                          value === "all"
                            ? { kind: "all" }
                            : { kind: "source", sourceId: value.slice("source:".length) },
                      });
                    }}
                    className="h-7 min-w-0 shrink-0 rounded-md border border-input bg-background px-1.5 text-xs"
                  >
                    <option value="all">全部源</option>
                    {safeSources.map((source) => (
                      <option key={source.id} value={`source:${source.id}`}>
                        {sourceDisplayName(source)}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label={`第 ${index + 1} 条规则的匹配方式`}
                    value={rule.match.kind}
                    onChange={(event) => {
                      updateMatch(index, {
                        kind: event.target.value as SourceFilterMatchKind,
                      });
                    }}
                    className="h-7 min-w-0 shrink-0 rounded-md border border-input bg-background px-1.5 text-xs"
                  >
                    {SOURCE_FILTER_MATCH_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {SOURCE_FILTER_MATCH_KIND_LABELS[kind]}
                      </option>
                    ))}
                  </select>

                  <input
                    aria-label={`第 ${index + 1} 条规则的匹配值`}
                    type="text"
                    value={rule.match.value}
                    list={
                      rule.match.kind === "protocol"
                        ? "source-filter-protocol-options"
                        : undefined
                    }
                    placeholder={MATCH_VALUE_PLACEHOLDERS[rule.match.kind]}
                    onChange={(event) => {
                      updateMatch(index, { value: event.target.value });
                    }}
                    className="h-7 min-w-28 flex-1 rounded-md border border-input bg-background px-2 text-xs"
                  />
                  {rule.match.kind === "protocol" ? (
                    <datalist id="source-filter-protocol-options">
                      {COMMON_PROTOCOLS.map((protocol) => (
                        <option key={protocol} value={protocol} />
                      ))}
                    </datalist>
                  ) : null}

                  <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(event) => {
                        updateRule(index, { enabled: event.target.checked });
                      }}
                    />
                    启用
                  </label>

                  <button
                    type="button"
                    aria-label={`删除第 ${index + 1} 条规则`}
                    onClick={() => {
                      onChange(safeRules.filter((_, i) => i !== index));
                    }}
                    className="inline-flex h-7 shrink-0 items-center rounded-md border border-input px-2 text-xs text-destructive hover:bg-accent"
                  >
                    删除
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11px] leading-relaxed">
                  {count !== undefined ? (
                    <span className="text-muted-foreground">
                      {rule.enabled ? `本规则过滤 ${count} 个` : "已停用，不计入过滤"}
                    </span>
                  ) : rule.enabled ? null : (
                    <span className="text-muted-foreground">已停用，不计入过滤</span>
                  )}
                  {error ? <span className="text-destructive">{error}</span> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        规则按顺序匹配：一个节点只计入首条命中的规则；停用的规则不生效。标签取自订阅源的
        tag；节点名按原始名匹配，改名后仍按原名过滤。
      </p>
    </div>
  );
}
