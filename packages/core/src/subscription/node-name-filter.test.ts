import { describe, expect, it } from "vitest";
import type { ParsedNode } from "../types/node";
import {
  NODE_NAME_FILTER_MAX_REGEXES,
  NodeNameFilterConfigError,
  SOURCE_FILTER_MAX_RULES,
  SourceFilterConfigError,
  createSourceFilterRule,
  describeSourceFilterRule,
  normalizeNodeNameFilterConfig,
  normalizeSourceFilterRules,
  parseNodeNameFilterConfig,
  parseSourceFilterRules,
  resolveNodeNameFilter,
  validateNodeNameFilterConfig,
  validateSourceFilterRules,
} from "./node-name-filter";

function node(
  name: string,
  originName?: string,
  extra: Record<string, unknown> = {}
): ParsedNode {
  return {
    name,
    type: "trojan",
    server: `${name.toLowerCase().replace(/\s+/g, "-")}.example.com`,
    port: 443,
    password: "secret",
    ...(originName === undefined ? {} : { _originName: originName }),
    ...extra,
  };
}

function unsafeNestedQuantifierPattern(): string {
  const plus = String.fromCharCode(43);
  return `(a${plus})${plus}$`;
}

describe("node name filter config", () => {
  it("treats a missing config as disabled and disables an empty enabled config", () => {
    expect(parseNodeNameFilterConfig(undefined)).toEqual({
      enabled: false,
      excludeRegexes: [],
    });
    expect(
      parseNodeNameFilterConfig({
        enabled: true,
        excludeRegexes: ["", "   "],
      })
    ).toEqual({
      enabled: false,
      excludeRegexes: [],
    });
  });

  it("trims rules, ignores empty lines, and deduplicates repeated lines", () => {
    expect(
      parseNodeNameFilterConfig({
        enabled: true,
        excludeRegexes: ["  hk|hong kong  ", "", "hk|hong kong", "  "],
      })
    ).toEqual({
      enabled: true,
      excludeRegexes: ["hk|hong kong"],
    });
  });

  it("keeps valid rules while the filter is disabled", () => {
    expect(
      parseNodeNameFilterConfig({
        enabled: false,
        excludeRegexes: ["expired", "traffic"],
      })
    ).toEqual({
      enabled: false,
      excludeRegexes: ["expired", "traffic"],
    });
  });

  it("reports the original line for invalid, unsafe, and non-string rules", () => {
    const result = validateNodeNameFilterConfig({
      enabled: true,
      excludeRegexes: ["valid", 123, "[", unsafeNestedQuantifierPattern()],
    });

    expect(result).toEqual({
      ok: false,
      errors: [
        { code: "invalid_line", line: 2, message: "规则必须是文本" },
        { code: "invalid_regex", line: 3, message: "正则语法无效" },
        { code: "unsafe_regex", line: 4, message: "正则可能导致运行时间过长" },
      ],
    });
  });

  it("enforces the unique rule count and per-rule length limits", () => {
    const tooMany = validateNodeNameFilterConfig({
      enabled: true,
      excludeRegexes: Array.from(
        { length: NODE_NAME_FILTER_MAX_REGEXES + 1 },
        (_, index) => `node-${index}`
      ),
    });
    expect(tooMany).toMatchObject({
      ok: false,
      errors: [
        {
          code: "too_many_regexes",
          line: NODE_NAME_FILTER_MAX_REGEXES + 1,
        },
      ],
    });

    expect(
      validateNodeNameFilterConfig({
        enabled: true,
        excludeRegexes: ["a".repeat(201)],
      })
    ).toMatchObject({
      ok: false,
      errors: [{ code: "regex_too_long", line: 1 }],
    });
  });

  it("counts limits after empty-line removal and deduplication", () => {
    expect(
      parseNodeNameFilterConfig({
        enabled: true,
        excludeRegexes: [
          "",
          ...Array.from({ length: NODE_NAME_FILTER_MAX_REGEXES }, (_, index) => `rule-${index}`),
          "rule-0",
          " ",
        ],
      }).excludeRegexes
    ).toHaveLength(NODE_NAME_FILTER_MAX_REGEXES);
  });

  it("strictly rejects malformed persisted config while normalize offers an explicit fallback", () => {
    expect(() => parseNodeNameFilterConfig({ enabled: "yes", excludeRegexes: [] })).toThrow(
      NodeNameFilterConfigError
    );

    try {
      parseNodeNameFilterConfig({
        enabled: true,
        excludeRegexes: ["(", unsafeNestedQuantifierPattern()],
      });
      throw new Error("Expected parsing to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(NodeNameFilterConfigError);
      expect((error as NodeNameFilterConfigError).errors).toEqual([
        { code: "invalid_regex", line: 1, message: "正则语法无效" },
        { code: "unsafe_regex", line: 2, message: "正则可能导致运行时间过长" },
      ]);
    }

    expect(normalizeNodeNameFilterConfig({ enabled: "yes", excludeRegexes: [] })).toEqual({
      enabled: false,
      excludeRegexes: [],
    });
  });
});

describe("resolveNodeNameFilter", () => {
  it("matches original names case-insensitively and falls back to display names", () => {
    const renamed = node("Japan Premium", "HK IPLC");
    const legacy = node("hK legacy");
    const kept = node("Singapore", "SG IEPL");
    const result = resolveNodeNameFilter(
      [renamed, legacy, kept],
      {
        enabled: true,
        excludeRegexes: ["^hk"],
      }
    );

    expect(result).toEqual({
      rawNodes: [renamed, legacy, kept],
      effectiveNodes: [kept],
      excludedNodes: [renamed, legacy],
      rawCount: 3,
      excludedCount: 2,
      effectiveCount: 1,
      sourceFilterExcludedNodes: [],
      sourceFilterExcludedCount: 0,
      perRuleExcludedCounts: [],
    });
  });

  it("does not let display-name edits or duplicate origin names change matching semantics", () => {
    const first = node("Pinned Name", "Expired");
    const second = node("Expired (2)", "Expired");
    const renamedKeep = node("Expired", "Available");
    const result = resolveNodeNameFilter(
      [first, second, renamedKeep],
      {
        enabled: true,
        excludeRegexes: ["^expired$"],
      }
    );

    expect(result.excludedNodes).toEqual([first, second]);
    expect(result.effectiveNodes).toEqual([renamedKeep]);
  });

  it("returns the complete snapshot unchanged when disabled", () => {
    const nodes = [node("Expired")];
    const result = resolveNodeNameFilter(nodes, {
      enabled: false,
      excludeRegexes: ["expired"],
    });

    expect(result.rawNodes).toBe(nodes);
    expect(result.effectiveNodes).toBe(nodes);
    expect(result.excludedNodes).toEqual([]);
  });

  it("rejects invalid rules instead of exposing the unfiltered node list", () => {
    expect(() =>
      resolveNodeNameFilter([node("Node")], {
        enabled: true,
        excludeRegexes: [unsafeNestedQuantifierPattern()],
      })
    ).toThrow(NodeNameFilterConfigError);
  });
});

describe("source filter rules config", () => {
  it("normalizes scope, match values, and protocol casing", () => {
    expect(
      parseSourceFilterRules([
        {
          id: " r1 ",
          scope: { kind: "source", sourceId: " src-1 " },
          match: { kind: "protocol", value: " VLESS " },
          enabled: true,
        },
        {
          id: "r2",
          scope: { kind: "all" },
          match: { kind: "name-contains", value: "  过期  " },
          enabled: false,
        },
      ])
    ).toEqual([
      {
        id: "r1",
        scope: { kind: "source", sourceId: "src-1" },
        match: { kind: "protocol", value: "vless" },
        enabled: true,
      },
      {
        id: "r2",
        scope: { kind: "all" },
        match: { kind: "name-contains", value: "过期" },
        enabled: false,
      },
    ]);
  });

  it("treats a missing value as an empty rule list", () => {
    expect(parseSourceFilterRules(undefined)).toEqual([]);
    expect(normalizeSourceFilterRules(undefined)).toEqual([]);
    expect(validateSourceFilterRules(undefined)).toEqual({ ok: true, rules: [] });
  });

  it("reports invalid rules with their index", () => {
    const result = validateSourceFilterRules([
      {
        id: "ok",
        scope: { kind: "all" },
        match: { kind: "name-contains", value: "过期" },
        enabled: true,
      },
      {
        id: "bad-regex",
        scope: { kind: "all" },
        match: { kind: "name-regex", value: "[" },
        enabled: true,
      },
      {
        id: "bad-protocol",
        scope: { kind: "all" },
        match: { kind: "protocol", value: "vless!" },
        enabled: true,
      },
      {
        id: "ok",
        scope: { kind: "all" },
        match: { kind: "name-contains", value: "重复" },
        enabled: true,
      },
      {
        id: "bad-scope",
        scope: { kind: "source", sourceId: "   " },
        match: { kind: "tag", value: "机场" },
        enabled: true,
      },
      "not-an-object",
    ]);

    expect(result).toEqual({
      ok: false,
      errors: [
        { code: "invalid_regex", message: "正则语法无效", index: 1 },
        { code: "invalid_protocol", message: "协议类型只能包含字母、数字、- 或 _", index: 2 },
        { code: "duplicate_rule_id", message: "规则 id 重复", index: 3 },
        { code: "invalid_rule", message: "作用范围无效：应为全部源或某个源 id", index: 4 },
        { code: "invalid_rule", message: "规则必须是对象", index: 5 },
      ],
    });
    expect(() =>
      parseSourceFilterRules([
        {
          id: "bad",
          scope: { kind: "all" },
          match: { kind: "name-regex", value: unsafeNestedQuantifierPattern() },
          enabled: true,
        },
      ])
    ).toThrow(SourceFilterConfigError);
  });

  it("enforces the rule count and value length limits", () => {
    expect(
      validateSourceFilterRules(
        Array.from({ length: SOURCE_FILTER_MAX_RULES + 1 }, (_, index) => ({
          id: `r${index}`,
          scope: { kind: "all" },
          match: { kind: "name-contains", value: `node-${index}` },
          enabled: true,
        }))
      )
    ).toMatchObject({
      ok: false,
      errors: [{ code: "too_many_rules", index: SOURCE_FILTER_MAX_RULES }],
    });

    expect(
      validateSourceFilterRules([
        {
          id: "long",
          scope: { kind: "all" },
          match: { kind: "name-contains", value: "a".repeat(201) },
          enabled: true,
        },
      ])
    ).toMatchObject({
      ok: false,
      errors: [{ code: "value_too_long", index: 0 }],
    });
  });

  it("normalize drops invalid rules and keeps the valid ones", () => {
    expect(
      normalizeSourceFilterRules([
        {
          id: "keep",
          scope: { kind: "all" },
          match: { kind: "name-contains", value: "过期" },
          enabled: true,
        },
        {
          id: "bad",
          scope: { kind: "all" },
          match: { kind: "name-regex", value: "[" },
          enabled: true,
        },
        {
          scope: { kind: "all" },
          match: { kind: "tag", value: "机场" },
          enabled: "yes",
        },
        "junk",
        null,
      ])
    ).toEqual([
      {
        id: "keep",
        scope: { kind: "all" },
        match: { kind: "name-contains", value: "过期" },
        enabled: true,
      },
      expect.objectContaining({
        scope: { kind: "all" },
        match: { kind: "tag", value: "机场" },
        enabled: true,
      }),
    ]);
    expect(normalizeSourceFilterRules("not-an-array")).toEqual([]);
  });

  it("creates new rules with unique ids and describes them in Chinese", () => {
    const first = createSourceFilterRule();
    const second = createSourceFilterRule();
    expect(first.id).not.toBe(second.id);
    expect(first).toMatchObject({
      scope: { kind: "all" },
      match: { kind: "name-contains", value: "" },
      enabled: true,
    });
    expect(
      describeSourceFilterRule(
        {
          id: "r1",
          scope: { kind: "source", sourceId: "src-1" },
          match: { kind: "protocol", value: "vless" },
          enabled: true,
        },
        [{ id: "src-1", name: "机场A", tag: "A" }]
      )
    ).toBe("源“机场A” · 协议 = vless");
    expect(
      describeSourceFilterRule({
        id: "r2",
        scope: { kind: "all" },
        match: { kind: "name-contains", value: "过期" },
        enabled: false,
      })
    ).toBe("全部源 · 节点名包含 “过期”（已停用）");
  });
});

describe("resolveNodeNameFilter with source filters", () => {
  const disabledGlobal = { enabled: false, excludeRegexes: [] };
  const sources = [
    { id: "src-a", tag: "机场A" },
    { id: "src-b", tag: "机场B" },
  ];

  it("applies name-contains and name-regex rules on original names", () => {
    const renamed = node("Pinned", "HK 过期节点");
    const kept = node("Singapore");
    const result = resolveNodeNameFilter(
      [renamed, kept],
      disabledGlobal,
      {
        sourceFilters: [
          {
            id: "r1",
            scope: { kind: "all" },
            match: { kind: "name-contains", value: "过期" },
            enabled: true,
          },
        ],
      }
    );

    expect(result.effectiveNodes).toEqual([kept]);
    expect(result.sourceFilterExcludedNodes).toEqual([renamed]);
    expect(result.sourceFilterExcludedCount).toBe(1);
    expect(result.excludedCount).toBe(1);
    expect(result.perRuleExcludedCounts).toEqual([{ ruleId: "r1", count: 1 }]);

    const regexResult = resolveNodeNameFilter(
      [node("HK IPLC"), node("HK IEPL"), node("SG")],
      disabledGlobal,
      {
        sourceFilters: [
          {
            id: "rx",
            scope: { kind: "all" },
            match: { kind: "name-regex", value: "^hk" },
            enabled: true,
          },
        ],
      }
    );
    expect(regexResult.effectiveNodes.map((item) => item.name)).toEqual(["SG"]);
    expect(regexResult.perRuleExcludedCounts).toEqual([{ ruleId: "rx", count: 2 }]);
  });

  it("matches protocols case-insensitively", () => {
    const vless = node("V1", undefined, { type: "vless" });
    const trojan = node("T1", undefined, { type: "trojan" });
    const result = resolveNodeNameFilter(
      [vless, trojan],
      disabledGlobal,
      {
        sourceFilters: [
          {
            id: "proto",
            scope: { kind: "all" },
            match: { kind: "protocol", value: "VLESS" },
            enabled: true,
          },
        ],
      }
    );
    expect(result.effectiveNodes).toEqual([trojan]);
    expect(result.sourceFilterExcludedNodes).toEqual([vless]);
  });

  it("scopes rules to one source and matches tags through source ids", () => {
    const fromA = node("A1", undefined, { _sourceIds: ["src-a"] });
    const fromB = node("B1", undefined, { _sourceIds: ["src-b"] });
    const noSource = node("N1");

    const scoped = resolveNodeNameFilter(
      [fromA, fromB, noSource],
      disabledGlobal,
      {
        sourceFilters: [
          {
            id: "only-a",
            scope: { kind: "source", sourceId: "src-a" },
            match: { kind: "name-contains", value: "1" },
            enabled: true,
          },
        ],
      }
    );
    expect(scoped.effectiveNodes).toEqual([fromB, noSource]);
    expect(scoped.sourceFilterExcludedNodes).toEqual([fromA]);

    const tagged = resolveNodeNameFilter(
      [fromA, fromB, noSource],
      disabledGlobal,
      {
        sourceFilters: [
          {
            id: "tag-b",
            scope: { kind: "all" },
            match: { kind: "tag", value: "机场b" },
            enabled: true,
          },
        ],
        sources,
      }
    );
    expect(tagged.effectiveNodes).toEqual([fromA, noSource]);
    expect(tagged.sourceFilterExcludedNodes).toEqual([fromB]);
  });

  it("does not match tag rules when sources are not provided", () => {
    const fromA = node("A1", undefined, { _sourceIds: ["src-a"] });
    const result = resolveNodeNameFilter(
      [fromA],
      disabledGlobal,
      {
        sourceFilters: [
          {
            id: "tag-a",
            scope: { kind: "all" },
            match: { kind: "tag", value: "机场A" },
            enabled: true,
          },
        ],
      }
    );
    expect(result.effectiveNodes).toEqual([fromA]);
    expect(result.sourceFilterExcludedCount).toBe(0);
  });

  it("ignores disabled rules and attributes each node to its first matching rule", () => {
    const nodes = [node("HK 过期"), node("HK 正常")];
    const result = resolveNodeNameFilter(
      nodes,
      disabledGlobal,
      {
        sourceFilters: [
          {
            id: "off",
            scope: { kind: "all" },
            match: { kind: "name-contains", value: "过期" },
            enabled: false,
          },
          {
            id: "hk",
            scope: { kind: "all" },
            match: { kind: "name-regex", value: "^hk" },
            enabled: true,
          },
          {
            id: "expired",
            scope: { kind: "all" },
            match: { kind: "name-contains", value: "过期" },
            enabled: true,
          },
        ],
      }
    );
    expect(result.effectiveNodes).toEqual([]);
    expect(result.perRuleExcludedCounts).toEqual([
      { ruleId: "hk", count: 2 },
      { ruleId: "expired", count: 0 },
    ]);
  });

  it("combines global and source exclusions without double counting", () => {
    const globalOnly = node("Expired Node");
    const both = node("HK Expired");
    const sourceOnly = node("HK Fine");
    const kept = node("SG Fine");
    const result = resolveNodeNameFilter(
      [globalOnly, both, sourceOnly, kept],
      { enabled: true, excludeRegexes: ["expired"] },
      {
        sourceFilters: [
          {
            id: "hk",
            scope: { kind: "all" },
            match: { kind: "name-regex", value: "^hk" },
            enabled: true,
          },
        ],
      }
    );
    expect(result.effectiveNodes).toEqual([kept]);
    expect(result.excludedNodes).toEqual([globalOnly, both, sourceOnly]);
    expect(result.excludedCount).toBe(3);
    expect(result.sourceFilterExcludedNodes).toEqual([sourceOnly]);
    expect(result.sourceFilterExcludedCount).toBe(1);
    expect(result.perRuleExcludedCounts).toEqual([{ ruleId: "hk", count: 1 }]);
  });

  it("drops invalid source rules instead of failing the whole resolution", () => {
    const nodes = [node("HK 过期")];
    const result = resolveNodeNameFilter(
      nodes,
      disabledGlobal,
      {
        sourceFilters: [
          {
            id: "bad",
            scope: { kind: "all" },
            match: { kind: "name-regex", value: "[" },
            enabled: true,
          },
          {
            id: "good",
            scope: { kind: "all" },
            match: { kind: "name-contains", value: "过期" },
            enabled: true,
          },
        ],
      }
    );
    expect(result.effectiveNodes).toEqual([]);
    expect(result.perRuleExcludedCounts).toEqual([{ ruleId: "good", count: 1 }]);
  });
});
