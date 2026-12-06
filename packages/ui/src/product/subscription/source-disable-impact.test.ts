import { describe, expect, it } from "vitest";
import {
  describeSourceDisableImpact,
  describeSourceLabel,
  formatSourceDisableImpactDescription,
} from "./source-disable-impact";

const source = { id: "s1", tag: "机场A", content: "https://a.example/sub" };
const otherSource = { id: "s2", tag: "机场B", content: "https://b.example/sub" };

describe("describeSourceDisableImpact", () => {
  it("reports only the node removal when nothing else references the source", () => {
    const impact = describeSourceDisableImpact({
      source,
      sources: [source, otherSource],
      nodeCount: 12,
      sourceFilters: [],
      proxyGroupAdvanced: {},
    });
    expect(impact).toEqual({
      nodeCount: 12,
      sourceLabel: "机场A",
      affectedFilterRules: [],
      affectedProxyGroups: [],
    });
    const description = formatSourceDisableImpactDescription(impact);
    expect(description).toContain("12 个节点");
    expect(description).toContain("没有其他关联配置");
  });

  it("flags filter rules scoped to this source, not rules scoped elsewhere", () => {
    const impact = describeSourceDisableImpact({
      source,
      sources: [source, otherSource],
      nodeCount: 3,
      sourceFilters: [
        { id: "r1", scope: { kind: "source", sourceId: "s1" }, match: { kind: "name-contains", value: "过期" }, enabled: true },
        { id: "r2", scope: { kind: "source", sourceId: "s2" }, match: { kind: "protocol", value: "vless" }, enabled: true },
        { id: "r3", scope: { kind: "all" }, match: { kind: "name-contains", value: "香港" }, enabled: true },
      ],
      proxyGroupAdvanced: {},
    });
    expect(impact.affectedFilterRules).toHaveLength(1);
    expect(impact.affectedFilterRules[0]).toContain("节点名包含");
    expect(impact.affectedFilterRules[0]).toContain("过期");
  });

  it("flags tag rules only when the tag belongs solely to this source", () => {
    const tagRule = {
      id: "r-tag",
      scope: { kind: "all" } as const,
      match: { kind: "tag" as const, value: "机场A" },
      enabled: true,
    };
    // 标签只属于 s1：规则失效。
    const unique = describeSourceDisableImpact({
      source,
      sources: [source, otherSource],
      nodeCount: 1,
      sourceFilters: [tagRule],
      proxyGroupAdvanced: {},
    });
    expect(unique.affectedFilterRules).toHaveLength(1);

    // 另一个启用的源也用同一个标签：规则仍对那个源生效，不列出。
    const shared = describeSourceDisableImpact({
      source,
      sources: [source, { ...otherSource, tag: "机场A" }],
      nodeCount: 1,
      sourceFilters: [tagRule],
      proxyGroupAdvanced: {},
    });
    expect(shared.affectedFilterRules).toHaveLength(0);

    // 另一个源也用这个标签、但它本身已被禁用：标签还是会消失，列出。
    const sharedDisabled = describeSourceDisableImpact({
      source,
      sources: [source, { ...otherSource, tag: "机场A", enabled: false }],
      nodeCount: 1,
      sourceFilters: [tagRule],
      proxyGroupAdvanced: {},
    });
    expect(sharedDisabled.affectedFilterRules).toHaveLength(1);
  });

  it("ignores already-disabled rules and treats missing enabled as enabled", () => {
    const impact = describeSourceDisableImpact({
      source,
      sources: [source],
      nodeCount: 1,
      sourceFilters: [
        { id: "r-off", scope: { kind: "source", sourceId: "s1" }, match: { kind: "protocol", value: "vless" }, enabled: false },
        // enabled 缺失时按引擎口径视为启用，应列出。
        { id: "r-missing", scope: { kind: "source", sourceId: "s1" }, match: { kind: "protocol", value: "trojan" } } as never,
      ],
      proxyGroupAdvanced: {},
    });
    expect(impact.affectedFilterRules).toHaveLength(1);
    expect(impact.affectedFilterRules[0]).toContain("trojan");
  });

  it("flags proxy groups that draw nodes from this source", () => {
    const impact = describeSourceDisableImpact({
      source,
      sources: [source, otherSource],
      nodeCount: 5,
      sourceFilters: [],
      proxyGroupAdvanced: {
        美国组: { sourceIds: ["s1", "s2"] },
        香港组: { sourceIds: ["s2"] },
        空组: {},
      },
    });
    expect(impact.affectedProxyGroups).toEqual(["美国组"]);
    const description = formatSourceDisableImpactDescription(impact);
    expect(description).toContain("分流组将失去该源节点");
    expect(description).toContain("美国组");
    expect(description).not.toContain("香港组");
  });
});

describe("describeSourceLabel", () => {
  it("prefers the tag and truncates long content", () => {
    expect(describeSourceLabel({ tag: " 机场A ", content: "https://a.example/sub" })).toBe("机场A");
    expect(describeSourceLabel({ content: "https://very-long.example.com/subscription/path" })).toBe(
      "https://very-long.example.com/subscripti…"
    );
    expect(describeSourceLabel({})).toBe("该订阅源");
  });
});
