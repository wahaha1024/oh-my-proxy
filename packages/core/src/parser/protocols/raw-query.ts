/**
 * 转换保真 helper：收集解析器未映射/未识别的上游参数。
 *
 * 约定：
 * - 各协议解析器在 return 前调用 `collectRawQuery(params, consumedKeys)`，
 *   把未消费的 query 参数收进节点的 `_rawQuery`（原始字符串值，原样保留）。
 * - `_rawQuery` 只做内存保真与导入提示（"本节点有 N 个参数未被识别"）；
 *   生成 YAML 时默认不透传，只有白名单内的安全字段才由生成端展开
 *   （见 generator/yaml.ts 的 RAW_QUERY_PASSTHROUGH_ALLOWLIST）。
 *   未知字段直接进 YAML 可能让 Mihomo 报错，所以默认不透传。
 * - 无法映射但需要让用户知道的降级/近似处理，用 `addNodeWarning`
 *   写进节点的 `_warnings`；`_warnings` 同样不进 YAML（`_` 前缀被生成端过滤），
 *   由导入结果层读取展示：`collectParseWarnings(nodes)` 生成
 *   ParseResult.warnings（"本节点有 N 个参数未被识别" + 降级警告）。
 */

export type RawQueryMap = Record<string, string>;

/** 归一化 query key：小写 + 下划线视同连字符，便于别名去重。 */
export function normalizeQueryKey(key: string): string {
  return key.trim().toLowerCase().replace(/_/g, "-");
}

function entriesOf(
  params: URLSearchParams | Record<string, string> | Iterable<[string, string]>
): Array<[string, string]> {
  if (params instanceof URLSearchParams) return Array.from(params.entries());
  if (typeof (params as Iterable<[string, string]>)[Symbol.iterator] === "function") {
    return Array.from(params as Iterable<[string, string]>);
  }
  return Object.entries(params as Record<string, string>);
}

/**
 * 收集未被消费的 query 参数。`consumed` 是解析器已读取的 key（含别名），
 * 用归一化形式比对；返回原始 key -> 原始值的映射，未消费的才入选。
 * 空值（`?flag` / `?flag=`）也保留，值记为空字符串。
 */
export function collectRawQuery(
  params: URLSearchParams | Record<string, string> | Iterable<[string, string]> | undefined | null,
  consumed: Iterable<string>
): RawQueryMap {
  const out: RawQueryMap = {};
  if (!params) return out;
  const consumedSet = new Set(Array.from(consumed, (key) => normalizeQueryKey(key)));
  for (const [rawKey, rawValue] of entriesOf(params)) {
    const key = rawKey.trim();
    if (!key) continue;
    if (consumedSet.has(normalizeQueryKey(key))) continue;
    if (!(key in out)) out[key] = rawValue ?? "";
  }
  return out;
}

/** 把收集到的未识别参数挂到节点上；为空时不写字段。 */
export function attachRawQuery(node: Record<string, unknown>, raw: RawQueryMap): void {
  const existing = (node._rawQuery ?? {}) as RawQueryMap;
  const merged: RawQueryMap = { ...existing };
  for (const [key, value] of Object.entries(raw)) {
    if (!(key in merged)) merged[key] = value;
  }
  if (Object.keys(merged).length > 0) node._rawQuery = merged;
}

/** 记录一条节点级警告（降级/近似映射时用），去重后追加。 */
export function addNodeWarning(node: Record<string, unknown>, message: string): void {
  const text = message.trim();
  if (!text) return;
  const list = Array.isArray(node._warnings) ? [...(node._warnings as string[])] : [];
  if (!list.includes(text)) list.push(text);
  node._warnings = list;
}

/** 节点上有多少个未被识别的参数（供导入结果提示用）。 */
export function countUnrecognizedParams(node: Record<string, unknown>): number {
  const raw = node._rawQuery;
  if (!raw || typeof raw !== "object") return 0;
  return Object.keys(raw as RawQueryMap).length;
}

/**
 * 从一组已解析节点收集导入警告（供 ParseResult.warnings 与 UI 展示共用）：
 * - 每个有未识别参数的节点：`节点名：有 N 个参数未被识别（key1、key2…）`（最多列 5 个 key）；
 * - 节点 `_warnings` 里的降级/近似映射警告原样带节点名前缀。
 * 返回去重后的警告列表（上限 50 条，避免导入提示刷屏）。
 */
export function collectParseWarnings(nodes: ReadonlyArray<Record<string, unknown>>): string[] {
  const warnings: string[] = [];
  const seen = new Set<string>();
  const push = (text: string) => {
    const line = text.trim();
    if (!line || seen.has(line)) return;
    seen.add(line);
    warnings.push(line);
  };
  for (const node of nodes ?? []) {
    if (!node || typeof node !== "object") continue;
    const name = typeof node.name === "string" && node.name.trim() ? node.name.trim() : "节点";
    const unrecognized = countUnrecognizedParams(node);
    if (unrecognized > 0) {
      const keys = Object.keys((node._rawQuery ?? {}) as RawQueryMap);
      const shown = keys.slice(0, 5).join("、");
      const suffix = keys.length > 5 ? "…" : "";
      push(`${name}：有 ${unrecognized} 个参数未被识别（${shown}${suffix}）`);
    }
    const nodeWarnings = Array.isArray(node._warnings) ? (node._warnings as unknown[]) : [];
    for (const item of nodeWarnings) {
      if (typeof item === "string" && item.trim()) push(`${name}：${item.trim()}`);
    }
  }
  return warnings.slice(0, 50);
}

/** 通用布尔解析：1/true/yes/on -> true；0/false/no/off -> false；其余 undefined。 */
export function parseRawBoolish(value: string | null | undefined): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return undefined;
}

/** 通用整数解析：解析失败返回 undefined。 */
export function parseRawInt(value: string | null | undefined): number | undefined {
  if (value === undefined || value === null) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const n = Number.parseInt(trimmed, 10);
  return Number.isFinite(n) ? n : undefined;
}

export const COMMON_DIALER_PARAM_KEYS = [
  "udp",
  "udp-relay",
  "tfo",
  "fast-open",
  "fast_open",
  "fastOpen",
  "mptcp",
  "ip-version",
  "ip_version",
  "ipVersion",
] as const;

/**
 * 读取通用拨号参数并写到节点上（Mihomo 通用 dialer 字段）：
 * udp / tfo / mptcp / ip-version。调用方在收集 _rawQuery 前调用，
 * 这些 key 会被记为已消费，不会重复进 _rawQuery。
 * `skip` 可指定本协议不适用的字段（如 hysteria 的 udp）。
 */
export function applyCommonDialerOptions(
  node: Record<string, unknown>,
  params: URLSearchParams,
  opts?: { skip?: Array<"udp" | "tfo" | "mptcp" | "ip-version"> }
): string[] {
  const skip = new Set(opts?.skip ?? []);
  const consumed: string[] = [];
  const find = (...keys: string[]): { key: string; value: string } | undefined => {
    for (const key of keys) {
      const value = params.get(key);
      if (value !== null && value !== undefined && value.trim() !== "") {
        return { key, value };
      }
    }
    return undefined;
  };

  if (!skip.has("udp")) {
    const found = find("udp", "udp-relay", "udp_relay");
    const value = parseRawBoolish(found?.value);
    if (value !== undefined && found) {
      node.udp = value;
      consumed.push(found.key);
    }
  }
  if (!skip.has("tfo")) {
    const found = find("tfo", "fast-open", "fast_open", "fastOpen");
    const value = parseRawBoolish(found?.value);
    if (value !== undefined && found) {
      node.tfo = value;
      consumed.push(found.key);
    }
  }
  if (!skip.has("mptcp")) {
    const found = find("mptcp");
    const value = parseRawBoolish(found?.value);
    if (value !== undefined && found) {
      node.mptcp = value;
      consumed.push(found.key);
    }
  }
  if (!skip.has("ip-version")) {
    const found = find("ip-version", "ip_version", "ipVersion");
    const trimmed = found?.value.trim().toLowerCase();
    if (trimmed && found) {
      node["ip-version"] = trimmed;
      consumed.push(found.key);
    }
  }
  return consumed;
}
