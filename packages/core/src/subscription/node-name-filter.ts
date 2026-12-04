import safeRegex from "safe-regex2";
import type { ParsedNode } from "../types/node";
import { getNodeOriginName, getNodeSourceIds } from "./node-source-state";

export const NODE_NAME_FILTER_MAX_REGEXES = 20;
export const NODE_NAME_FILTER_MAX_REGEX_LENGTH = 200;

export type NodeNameFilterConfig = {
  enabled: boolean;
  excludeRegexes: string[];
};

export const DEFAULT_NODE_NAME_FILTER_CONFIG: NodeNameFilterConfig = {
  enabled: false,
  excludeRegexes: [],
};

export type NodeNameFilterValidationErrorCode =
  | "invalid_config"
  | "invalid_line"
  | "too_many_regexes"
  | "regex_too_long"
  | "invalid_regex"
  | "unsafe_regex";

export type NodeNameFilterValidationError = {
  code: NodeNameFilterValidationErrorCode;
  message: string;
  line?: number;
};

export type NodeNameFilterValidationResult =
  | {
      ok: true;
      config: NodeNameFilterConfig;
    }
  | {
      ok: false;
      errors: NodeNameFilterValidationError[];
    };

export type NodeNameFilterResult = {
  rawNodes: ParsedNode[];
  effectiveNodes: ParsedNode[];
  excludedNodes: ParsedNode[];
  rawCount: number;
  excludedCount: number;
  effectiveCount: number;
  /** 仅被 per-source 规则（sourceFilters）排除的节点（与全局正则排除的不重叠）。 */
  sourceFilterExcludedNodes: ParsedNode[];
  /** 仅被 per-source 规则排除的节点数。 */
  sourceFilterExcludedCount: number;
  /**
   * 每条已启用规则排除的节点数（按规则顺序）。
   * 节点按“首条命中规则”归属：一条节点即使同时命中多条规则，也只计入首条命中的规则，
   * 因此各 count 之和恒等于 sourceFilterExcludedCount。
   */
  perRuleExcludedCounts: SourceFilterPerRuleCount[];
};

export type SourceFilterPerRuleCount = {
  ruleId: string;
  count: number;
};

type ParsedNodeNameFilterConfig = {
  config: NodeNameFilterConfig;
  compiledRegexes: RegExp[];
};

export class NodeNameFilterConfigError extends Error {
  readonly errors: NodeNameFilterValidationError[];

  constructor(errors: NodeNameFilterValidationError[]) {
    const first = errors[0];
    const detail = first
      ? `${first.line ? `第 ${first.line} 行：` : ""}${first.message}`
      : "配置格式无效";
    super(`节点名称过滤配置无效：${detail}`);
    this.name = "NodeNameFilterConfigError";
    this.errors = errors;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function defaultConfig(): NodeNameFilterConfig {
  return {
    enabled: DEFAULT_NODE_NAME_FILTER_CONFIG.enabled,
    excludeRegexes: [],
  };
}

function inspectNodeNameFilterConfig(
  value: unknown
):
  | { ok: true; parsed: ParsedNodeNameFilterConfig }
  | { ok: false; errors: NodeNameFilterValidationError[] } {
  if (value === undefined) {
    return {
      ok: true,
      parsed: {
        config: defaultConfig(),
        compiledRegexes: [],
      },
    };
  }

  if (!isRecord(value)) {
    return {
      ok: false,
      errors: [{ code: "invalid_config", message: "配置必须是对象" }],
    };
  }

  const errors: NodeNameFilterValidationError[] = [];
  const enabled = value.enabled === true;
  if (typeof value.enabled !== "boolean") {
    errors.push({ code: "invalid_config", message: "enabled 必须是布尔值" });
  }
  if (!Array.isArray(value.excludeRegexes)) {
    errors.push({ code: "invalid_config", message: "excludeRegexes 必须是字符串数组" });
  }
  if (errors.length > 0 || !Array.isArray(value.excludeRegexes)) {
    return { ok: false, errors };
  }

  const excludeRegexes: string[] = [];
  const compiledRegexes: RegExp[] = [];
  const seen = new Set<string>();
  let reportedTooMany = false;

  for (let index = 0; index < value.excludeRegexes.length; index += 1) {
    const line = index + 1;
    const rawPattern = value.excludeRegexes[index];
    if (typeof rawPattern !== "string") {
      errors.push({
        code: "invalid_line",
        line,
        message: "规则必须是文本",
      });
      continue;
    }

    const pattern = rawPattern.trim();
    if (!pattern || seen.has(pattern)) continue;
    seen.add(pattern);

    if (seen.size > NODE_NAME_FILTER_MAX_REGEXES) {
      if (!reportedTooMany) {
        errors.push({
          code: "too_many_regexes",
          line,
          message: `最多允许 ${NODE_NAME_FILTER_MAX_REGEXES} 条规则`,
        });
        reportedTooMany = true;
      }
      continue;
    }

    if (pattern.length > NODE_NAME_FILTER_MAX_REGEX_LENGTH) {
      errors.push({
        code: "regex_too_long",
        line,
        message: `每条规则最多 ${NODE_NAME_FILTER_MAX_REGEX_LENGTH} 个字符`,
      });
      continue;
    }

    let compiled: RegExp;
    try {
      compiled = new RegExp(pattern, "i");
    } catch {
      errors.push({
        code: "invalid_regex",
        line,
        message: "正则语法无效",
      });
      continue;
    }

    if (!safeRegex(compiled)) {
      errors.push({
        code: "unsafe_regex",
        line,
        message: "正则可能导致运行时间过长",
      });
      continue;
    }

    excludeRegexes.push(pattern);
    compiledRegexes.push(compiled);
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    parsed: {
      config: {
        enabled: enabled && excludeRegexes.length > 0,
        excludeRegexes,
      },
      compiledRegexes,
    },
  };
}

export function validateNodeNameFilterConfig(value: unknown): NodeNameFilterValidationResult {
  const result = inspectNodeNameFilterConfig(value);
  return result.ok
    ? { ok: true, config: result.parsed.config }
    : { ok: false, errors: result.errors };
}

export function parseNodeNameFilterConfig(value: unknown): NodeNameFilterConfig {
  const result = inspectNodeNameFilterConfig(value);
  if (!result.ok) throw new NodeNameFilterConfigError(result.errors);
  return result.parsed.config;
}

export function normalizeNodeNameFilterConfig(value: unknown): NodeNameFilterConfig {
  const result = inspectNodeNameFilterConfig(value);
  return result.ok ? result.parsed.config : defaultConfig();
}

// ---------------------------------------------------------------------------
// 持久化节点过滤规则（per-source sourceFilters）
//
// 一条规则 = 作用范围 + 匹配方式 + 匹配值 + 是否启用：
//   scope: { kind: "all" }（全部源）或 { kind: "source", sourceId }（某个源 id）
//   match: { kind, value }，kind 见 SourceFilterMatchKind
//   enabled: false 的规则保留在配置里但不生效
//
// 匹配语义（均为“命中即排除该节点”）：
//   name-contains：节点原始名（_originName，缺失时用显示名）包含 value，大小写不敏感
//   name-regex：节点原始名匹配 value（正则，大小写不敏感；与全局过滤共用 safe-regex 校验）
//   protocol：节点协议类型 node.type 与 value 精确匹配，大小写不敏感（如 vless / trojan）
//   tag：节点所属源（_sourceIds）的 tag 与 value 精确匹配，大小写不敏感；
//        节点无来源 id、或来源无 tag 时不命中。tag 来自订阅源配置的 tag 字段，
//        需调用方通过 resolveNodeNameFilter 的 options.sources 传入源列表。
//
// 校验分两档（与全局过滤的思路一致，但应用时更宽容）：
//   严格档 validate/parse：编辑器保存、服务端入库时用，任一规则无效即报错；
//   宽容档 normalize / resolve 应用时：丢弃无效规则、保留其余规则继续过滤，
//   避免一条脏规则导致整次刷新失败。
// ---------------------------------------------------------------------------

export const SOURCE_FILTER_MAX_RULES = 50;
export const SOURCE_FILTER_MAX_VALUE_LENGTH = 200;

export type SourceFilterMatchKind = "name-contains" | "name-regex" | "protocol" | "tag";

export const SOURCE_FILTER_MATCH_KINDS: SourceFilterMatchKind[] = [
  "name-contains",
  "name-regex",
  "protocol",
  "tag",
];

export const SOURCE_FILTER_MATCH_KIND_LABELS: Record<SourceFilterMatchKind, string> = {
  "name-contains": "节点名包含",
  "name-regex": "节点名正则",
  protocol: "协议类型",
  tag: "标签",
};

export type SourceFilterScope = { kind: "all" } | { kind: "source"; sourceId: string };

export type SourceFilterMatch = {
  kind: SourceFilterMatchKind;
  value: string;
};

export type SourceFilterRule = {
  id: string;
  scope: SourceFilterScope;
  match: SourceFilterMatch;
  enabled: boolean;
};

/** 持久化字段：订阅配置顶层 `sourceFilters`，即 SourceFilterRule[]。 */
export const DEFAULT_SOURCE_FILTER_RULES: SourceFilterRule[] = [];

export type SourceFilterValidationErrorCode =
  | "invalid_config"
  | "invalid_rule"
  | "duplicate_rule_id"
  | "too_many_rules"
  | "value_too_long"
  | "invalid_regex"
  | "unsafe_regex"
  | "invalid_protocol";

export type SourceFilterValidationError = {
  code: SourceFilterValidationErrorCode;
  message: string;
  /** 规则在数组中的下标（从 0 起）；UI 展示时用 index + 1 当“第 N 条”。 */
  index?: number;
};

export type SourceFilterValidationResult =
  | {
      ok: true;
      rules: SourceFilterRule[];
    }
  | {
      ok: false;
      errors: SourceFilterValidationError[];
    };

export class SourceFilterConfigError extends Error {
  readonly errors: SourceFilterValidationError[];

  constructor(errors: SourceFilterValidationError[]) {
    const first = errors[0];
    const detail = first
      ? `${first.index !== undefined ? `第 ${first.index + 1} 条规则：` : ""}${first.message}`
      : "配置格式无效";
    super(`节点过滤规则无效：${detail}`);
    this.name = "SourceFilterConfigError";
    this.errors = errors;
  }
}

let sourceFilterRuleIdCounter = 0;

export function createSourceFilterRuleId(): string {
  const randomUuid =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : null;
  if (randomUuid) return `source-filter-${randomUuid}`;
  sourceFilterRuleIdCounter += 1;
  return `source-filter-${Date.now()}-${sourceFilterRuleIdCounter}`;
}

/** 新建一条默认规则（作用于全部源、节点名包含、启用），供编辑器“新增规则”用。 */
export function createSourceFilterRule(
  overrides: Partial<Omit<SourceFilterRule, "id" | "scope" | "match">> & {
    scope?: SourceFilterScope;
    match?: SourceFilterMatch;
  } = {}
): SourceFilterRule {
  return {
    id: createSourceFilterRuleId(),
    scope: { kind: "all" },
    match: { kind: "name-contains", value: "" },
    enabled: true,
    ...overrides,
  };
}

function isSourceFilterMatchKind(value: unknown): value is SourceFilterMatchKind {
  return (
    value === "name-contains" || value === "name-regex" || value === "protocol" || value === "tag"
  );
}

function isValidProtocolValue(value: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*$/i.test(value);
}

function compileSourceFilterRegex(
  pattern: string
): { ok: true; regex: RegExp } | { ok: false; code: "invalid_regex" | "unsafe_regex" } {
  let compiled: RegExp;
  try {
    compiled = new RegExp(pattern, "i");
  } catch {
    return { ok: false, code: "invalid_regex" };
  }
  if (!safeRegex(compiled)) return { ok: false, code: "unsafe_regex" };
  return { ok: true, regex: compiled };
}

type CompiledSourceFilterRule = {
  rule: SourceFilterRule;
  compiledRegex: RegExp | null;
  normalizedContains: string | null;
  normalizedProtocol: string | null;
  normalizedTag: string | null;
};

type InspectedSourceFilterRules =
  | { ok: true; rules: SourceFilterRule[]; compiled: CompiledSourceFilterRule[] }
  | { ok: false; errors: SourceFilterValidationError[] };

function inspectSourceFilterRules(value: unknown, strict: boolean): InspectedSourceFilterRules {
  if (value === undefined) {
    return { ok: true, rules: [], compiled: [] };
  }
  if (!Array.isArray(value)) {
    return {
      ok: false,
      errors: [{ code: "invalid_config", message: "过滤规则必须是数组" }],
    };
  }

  const errors: SourceFilterValidationError[] = [];
  const rules: SourceFilterRule[] = [];
  const compiled: CompiledSourceFilterRule[] = [];
  const seenIds = new Set<string>();
  let reportedTooMany = false;

  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    // 宽容档：跳过整条无效的规则；严格档：记一条错误。
    const invalid = (message: string, code: SourceFilterValidationErrorCode = "invalid_rule") => {
      if (strict) errors.push({ code, message, index });
    };
    if (!isRecord(item)) {
      invalid("规则必须是对象");
      continue;
    }

    let id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id) {
      if (strict) {
        invalid("规则 id 不能为空");
        continue;
      }
      id = createSourceFilterRuleId();
    }
    if (seenIds.has(id)) {
      if (strict) {
        errors.push({ code: "duplicate_rule_id", message: "规则 id 重复", index });
      }
      continue;
    }

    const rawScope = item.scope;
    let scope: SourceFilterScope | null = null;
    if (isRecord(rawScope) && rawScope.kind === "all") {
      scope = { kind: "all" };
    } else if (
      isRecord(rawScope) &&
      rawScope.kind === "source" &&
      typeof rawScope.sourceId === "string" &&
      rawScope.sourceId.trim()
    ) {
      scope = { kind: "source", sourceId: rawScope.sourceId.trim() };
    }
    if (!scope) {
      invalid("作用范围无效：应为全部源或某个源 id");
      continue;
    }

    const rawMatch = item.match;
    let match: SourceFilterMatch | null = null;
    let compiledRegex: RegExp | null = null;
    if (isRecord(rawMatch) && isSourceFilterMatchKind(rawMatch.kind) && typeof rawMatch.value === "string") {
      const trimmedValue = rawMatch.value.trim();
      if (!trimmedValue) {
        invalid("匹配值不能为空");
        continue;
      }
      if (trimmedValue.length > SOURCE_FILTER_MAX_VALUE_LENGTH) {
        invalid(`匹配值最多 ${SOURCE_FILTER_MAX_VALUE_LENGTH} 个字符`, "value_too_long");
        continue;
      }
      if (rawMatch.kind === "name-regex") {
        const result = compileSourceFilterRegex(trimmedValue);
        if (!result.ok) {
          invalid(
            result.code === "invalid_regex" ? "正则语法无效" : "正则可能导致运行时间过长",
            result.code
          );
          continue;
        }
        compiledRegex = result.regex;
        match = { kind: "name-regex", value: trimmedValue };
      } else if (rawMatch.kind === "protocol") {
        const normalized = trimmedValue.toLowerCase();
        if (!isValidProtocolValue(normalized)) {
          invalid("协议类型只能包含字母、数字、- 或 _", "invalid_protocol");
          continue;
        }
        match = { kind: "protocol", value: normalized };
      } else {
        match = { kind: rawMatch.kind, value: trimmedValue };
      }
    }
    if (!match) {
      invalid("匹配方式无效：应为节点名包含 / 节点名正则 / 协议类型 / 标签");
      continue;
    }

    if (typeof item.enabled !== "boolean") {
      if (strict) {
        invalid("enabled 必须是布尔值");
        continue;
      }
    }
    const enabled = typeof item.enabled === "boolean" ? item.enabled : true;

    if (rules.length >= SOURCE_FILTER_MAX_RULES) {
      if (strict && !reportedTooMany) {
        errors.push({
          code: "too_many_rules",
          message: `最多允许 ${SOURCE_FILTER_MAX_RULES} 条规则`,
          index,
        });
        reportedTooMany = true;
      }
      continue;
    }

    seenIds.add(id);
    const rule: SourceFilterRule = { id, scope, match, enabled };
    rules.push(rule);
    compiled.push({
      rule,
      compiledRegex,
      normalizedContains:
        match.kind === "name-contains" ? match.value.toLowerCase() : null,
      normalizedProtocol: match.kind === "protocol" ? match.value.toLowerCase() : null,
      normalizedTag: match.kind === "tag" ? match.value.toLowerCase() : null,
    });
  }

  if (strict && errors.length > 0) return { ok: false, errors };
  return { ok: true, rules, compiled };
}

export function validateSourceFilterRules(value: unknown): SourceFilterValidationResult {
  const result = inspectSourceFilterRules(value, true);
  return result.ok
    ? { ok: true, rules: result.rules }
    : { ok: false, errors: result.errors };
}

export function parseSourceFilterRules(value: unknown): SourceFilterRule[] {
  const result = inspectSourceFilterRules(value, true);
  if (!result.ok) throw new SourceFilterConfigError(result.errors);
  return result.rules;
}

/**
 * 宽容归一化：供订阅加载（loader）与刷新应用时用。
 * 非数组返回 []；无效规则整条丢弃、重复 id 只留首条、超长截断到上限；
 * 正则无效/不安全、协议非法、匹配值为空的规则同样丢弃。
 */
export function normalizeSourceFilterRules(value: unknown): SourceFilterRule[] {
  const result = inspectSourceFilterRules(value, false);
  return result.ok ? result.rules : [];
}

/** 订阅源的最小形状（仅取 id / tag 做标签匹配；不依赖 UI 的 SubscriptionSource 类型）。 */
export type SourceFilterSourceInput = {
  id: string;
  tag?: string;
};

function resolveSourceTagById(sources: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(sources)) return out;
  for (const item of sources) {
    if (!isRecord(item)) continue;
    if (typeof item.id !== "string" || !item.id.trim()) continue;
    if (typeof item.tag !== "string" || !item.tag.trim()) continue;
    out.set(item.id.trim(), item.tag.trim().toLowerCase());
  }
  return out;
}

/**
 * 一条规则的中文描述，供编辑器行内展示，如：
 * `全部源 · 节点名包含 "过期"` / `源“机场A” · 协议 = vless`。
 * sources 传入时按 id 解析源的显示名（name > tag > id）。
 */
export function describeSourceFilterRule(
  rule: SourceFilterRule,
  sources?: Array<{ id: string; name?: string; tag?: string }>
): string {
  const scopeLabel =
    rule.scope.kind === "all"
      ? "全部源"
      : (() => {
          const sourceId = rule.scope.sourceId;
          const found = Array.isArray(sources)
            ? sources.find((s) => s.id === sourceId)
            : undefined;
          const display =
            (found && (found.name?.trim() || found.tag?.trim())) || sourceId;
          return `源“${display}”`;
        })();
  const matchLabel =
    rule.match.kind === "protocol"
      ? `协议 = ${rule.match.value}`
      : `${SOURCE_FILTER_MATCH_KIND_LABELS[rule.match.kind]} “${rule.match.value}”`;
  return `${scopeLabel} · ${matchLabel}${rule.enabled ? "" : "（已停用）"}`;
}

export type ResolveNodeNameFilterOptions = {
  /**
   * per-source 过滤规则（订阅配置顶层 `sourceFilters`，即 SourceFilterRule[]）。
   * 应用时宽容解析：无效规则丢弃、不抛错；严格校验请用 validateSourceFilterRules。
   */
  sourceFilters?: unknown;
  /**
   * 订阅源列表（至少含 { id, tag }），用于“标签”匹配。
   * 不传时标签规则不命中任何节点；其余三种匹配方式不受影响。
   */
  sources?: unknown;
};

function emptySourceFilterOutcome(): Pick<
  NodeNameFilterResult,
  "sourceFilterExcludedNodes" | "sourceFilterExcludedCount" | "perRuleExcludedCounts"
> {
  return {
    sourceFilterExcludedNodes: [],
    sourceFilterExcludedCount: 0,
    perRuleExcludedCounts: [],
  };
}

export function resolveNodeNameFilter(
  rawNodes: ParsedNode[],
  configValue: unknown,
  options: ResolveNodeNameFilterOptions = {}
): NodeNameFilterResult {
  const parsed = inspectNodeNameFilterConfig(configValue);
  if (!parsed.ok) throw new NodeNameFilterConfigError(parsed.errors);

  // per-source 规则：宽容解析，脏规则丢弃、不阻塞整批节点。
  const inspectedSourceFilters = inspectSourceFilterRules(options.sourceFilters, false);
  const enabledCompiledRules = (
    inspectedSourceFilters.ok ? inspectedSourceFilters.compiled : []
  ).filter((item) => item.rule.enabled);
  const globalEnabled = parsed.parsed.config.enabled;

  if (!globalEnabled && enabledCompiledRules.length === 0) {
    return {
      rawNodes,
      effectiveNodes: rawNodes,
      excludedNodes: [],
      rawCount: rawNodes.length,
      excludedCount: 0,
      effectiveCount: rawNodes.length,
      ...emptySourceFilterOutcome(),
    };
  }

  const sourceTagById = resolveSourceTagById(options.sources);

  // 先过全局正则，再过 per-source 规则：两批排除的节点不重叠，
  // excludedCount = 全局排除数 + sourceFilterExcludedCount。
  const globalSurvivors: ParsedNode[] = [];
  const excludedNodes: ParsedNode[] = [];
  for (const node of rawNodes) {
    const originName = getNodeOriginName(node);
    if (
      globalEnabled &&
      parsed.parsed.compiledRegexes.some((regex) => regex.test(originName))
    ) {
      excludedNodes.push(node);
    } else {
      globalSurvivors.push(node);
    }
  }

  const perRuleCounts = new Map<string, number>();
  for (const item of enabledCompiledRules) perRuleCounts.set(item.rule.id, 0);
  const effectiveNodes: ParsedNode[] = [];
  const sourceFilterExcludedNodes: ParsedNode[] = [];

  for (const node of globalSurvivors) {
    const originName = getNodeOriginName(node);
    const sourceIds = getNodeSourceIds(node);
    let matchedRuleId: string | null = null;
    for (const item of enabledCompiledRules) {
      const { rule } = item;
      if (rule.scope.kind === "source" && !sourceIds.includes(rule.scope.sourceId)) {
        continue;
      }
      let matched = false;
      switch (rule.match.kind) {
        case "name-contains":
          matched = originName.toLowerCase().includes(item.normalizedContains ?? "");
          break;
        case "name-regex":
          matched = item.compiledRegex ? item.compiledRegex.test(originName) : false;
          break;
        case "protocol":
          matched =
            typeof node.type === "string" &&
            node.type.toLowerCase() === (item.normalizedProtocol ?? "");
          break;
        case "tag": {
          const wanted = item.normalizedTag ?? "";
          matched = sourceIds.some((id) => sourceTagById.get(id) === wanted);
          break;
        }
      }
      if (matched) {
        matchedRuleId = rule.id;
        break;
      }
    }
    if (matchedRuleId) {
      sourceFilterExcludedNodes.push(node);
      perRuleCounts.set(matchedRuleId, (perRuleCounts.get(matchedRuleId) ?? 0) + 1);
    } else {
      effectiveNodes.push(node);
    }
  }

  const allExcludedNodes = [...excludedNodes, ...sourceFilterExcludedNodes];
  return {
    rawNodes,
    effectiveNodes,
    excludedNodes: allExcludedNodes,
    rawCount: rawNodes.length,
    excludedCount: allExcludedNodes.length,
    effectiveCount: effectiveNodes.length,
    sourceFilterExcludedNodes,
    sourceFilterExcludedCount: sourceFilterExcludedNodes.length,
    perRuleExcludedCounts: enabledCompiledRules.map((item) => ({
      ruleId: item.rule.id,
      count: perRuleCounts.get(item.rule.id) ?? 0,
    })),
  };
}
