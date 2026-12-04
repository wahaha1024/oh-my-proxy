import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ParsedNode } from "@subboost/core/types/node";
import { SourceFilterEditor } from "./source-filter-editor";
import type { SourceFilterRule } from "@subboost/core/subscription/node-name-filter";

function node(name: string, type = "trojan", extra: Record<string, unknown> = {}): ParsedNode {
  return {
    name,
    type: type as ParsedNode["type"],
    server: `${name.toLowerCase().replace(/\s+/g, "-")}.example.com`,
    port: 443,
    ...extra,
  } as ParsedNode;
}

function render(props: Parameters<typeof SourceFilterEditor>[0]): string {
  return renderToStaticMarkup(React.createElement(SourceFilterEditor, props));
}

describe("SourceFilterEditor", () => {
  it("shows an empty state and an add button when there are no rules", () => {
    const html = render({ rules: [], onChange: vi.fn() });

    expect(html).toContain("节点过滤规则");
    expect(html).toContain("暂无过滤规则");
    expect(html).toContain("新增过滤规则");
    expect(html).not.toContain("被过滤");
  });

  it("renders rule rows with scope, match kind, value, and enabled state", () => {
    const rules: SourceFilterRule[] = [
      {
        id: "r1",
        scope: { kind: "source", sourceId: "src-a" },
        match: { kind: "protocol", value: "vless" },
        enabled: true,
      },
      {
        id: "r2",
        scope: { kind: "all" },
        match: { kind: "name-contains", value: "过期" },
        enabled: false,
      },
    ];
    const html = render({
      rules,
      sources: [{ id: "src-a", name: "机场A", tag: "A" }],
      onChange: vi.fn(),
    });

    expect(html).toContain("机场A");
    expect(html).toContain("协议类型");
    expect(html).toContain("节点名包含");
    expect(html).toContain("vless");
    expect(html).toContain("过期");
    expect(html).toContain("已停用，不计入过滤");
    expect(html).toContain("删除");
  });

  it("shows the total filtered count and per-rule counts when nodes are given", () => {
    const rules: SourceFilterRule[] = [
      {
        id: "r1",
        scope: { kind: "all" },
        match: { kind: "name-contains", value: "过期" },
        enabled: true,
      },
      {
        id: "r2",
        scope: { kind: "all" },
        match: { kind: "protocol", value: "vless" },
        enabled: true,
      },
    ];
    const html = render({
      rules,
      nodes: [node("HK 过期"), node("HK 正常"), node("SG", "vless")],
      onChange: vi.fn(),
    });

    expect(html).toContain("被过滤 2 个");
    expect(html).toContain("其中过滤规则排除 2 个");
    expect(html).toContain("共 3 个节点");
    expect(html.match(/本规则过滤 1 个/g)?.length).toBe(2);
  });

  it("includes the global filter in the total when nodeNameFilter is given", () => {
    const html = render({
      rules: [
        {
          id: "r1",
          scope: { kind: "all" },
          match: { kind: "protocol", value: "vless" },
          enabled: true,
        },
      ],
      nodes: [node("Expired"), node("SG", "vless"), node("HK")],
      nodeNameFilter: { enabled: true, excludeRegexes: ["expired"] },
      onChange: vi.fn(),
    });

    expect(html).toContain("被过滤 2 个");
    expect(html).toContain("其中过滤规则排除 1 个");
    expect(html).toContain("本规则过滤 1 个");
  });

  it("shows a validation error under an invalid rule", () => {
    const html = render({
      rules: [
        {
          id: "bad",
          scope: { kind: "all" },
          match: { kind: "name-regex", value: "[" },
          enabled: true,
        },
      ],
      nodes: [node("HK")],
      onChange: vi.fn(),
    });

    expect(html).toContain("正则语法无效");
    // 非法规则被丢弃，不阻塞其余渲染与计数。
    expect(html).toContain("被过滤 0 个");
  });

  it("shows enabled rule counts without nodes", () => {
    const html = render({
      rules: [
        {
          id: "r1",
          scope: { kind: "all" },
          match: { kind: "tag", value: "机场A" },
          enabled: true,
        },
      ],
      onChange: vi.fn(),
    });

    expect(html).toContain("已启用 1 条规则");
  });
});
