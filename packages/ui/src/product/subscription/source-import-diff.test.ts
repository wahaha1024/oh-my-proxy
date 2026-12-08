import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SourceImportDiff as SourceImportDiffData } from "@subboost/core/subscription/source-node-refresh";
import { SourceImportDiff } from "./source-import-diff";

function diff(overrides: Partial<SourceImportDiffData> = {}): SourceImportDiffData {
  return {
    sourceId: "s1",
    takenAt: 1000,
    added: 1,
    removed: 1,
    modified: 1,
    addedNames: ["Fresh"],
    removedNames: ["Gone"],
    modifiedNames: ["Changed"],
    ...overrides,
  };
}

function render(props: Parameters<typeof SourceImportDiff>[0]): string {
  return renderToStaticMarkup(React.createElement(SourceImportDiff, props));
}

describe("SourceImportDiff", () => {
  it("renders added/removed/modified counts and names when expanded", () => {
    const html = render({ diff: diff(), sourceName: "机场 A", hasSnapshot: true, onRollback: vi.fn(), defaultExpanded: true });

    expect(html).toContain("本次导入「机场 A」");
    expect(html).toContain("新增 1 个、删除 1 个、修改 1 个");
    expect(html).toContain("新增（1）：");
    expect(html).toContain("Fresh");
    expect(html).toContain("删除（1）：");
    expect(html).toContain("Gone");
    expect(html).toContain("修改（1）：");
    expect(html).toContain("Changed");
    expect(html).toContain("回滚到上一版");
  });

  it("collapses name lists by default and offers an expand toggle plus a close button", () => {
    const html = render({ diff: diff(), sourceName: "机场 A", hasSnapshot: true, onRollback: vi.fn() });

    expect(html).toContain("本次导入「机场 A」");
    expect(html).toContain("新增 1 个、删除 1 个、修改 1 个");
    expect(html).toContain("展开详情");
    expect(html).toContain("关闭导入差异");
    expect(html).not.toContain("Fresh");
    expect(html).not.toContain("Gone");
    expect(html).not.toContain("Changed");
  });

  it("renders nothing without a diff", () => {
    expect(render({ diff: undefined, hasSnapshot: true })).toBe("");
    expect(render({ diff: null, hasSnapshot: false })).toBe("");
  });

  it("shows no-change text when all counts are zero", () => {
    const html = render({
      diff: diff({ added: 0, removed: 0, modified: 0, addedNames: [], removedNames: [], modifiedNames: [] }),
      hasSnapshot: true,
      onRollback: vi.fn(),
    });

    expect(html).toContain("新增 0 个、删除 0 个、修改 0 个（无变化）");
  });

  it("disables the rollback button without a snapshot and shows a hint", () => {
    const html = render({ diff: diff(), hasSnapshot: false, onRollback: vi.fn() });

    expect(html).toContain("没有上一版快照，无法回滚。");
    expect(html).toContain("disabled");
  });

  it("shows rolling-back state while rolling back", () => {
    const html = render({ diff: diff(), hasSnapshot: true, rollingBack: true, onRollback: vi.fn() });

    expect(html).toContain("回滚中…");
    expect(html).toContain("disabled");
  });

  it("renders no button when onRollback is not provided", () => {
    const html = render({ diff: diff(), hasSnapshot: true });

    expect(html).not.toContain("回滚到上一版");
  });

  it("caps long name lists at 10 per category", () => {
    const names = Array.from({ length: 12 }, (_, i) => `Node-${i + 1}`);
    const html = render({
      diff: diff({ added: 12, addedNames: names }),
      hasSnapshot: true,
      onRollback: vi.fn(),
      defaultExpanded: true,
    });

    expect(html).toContain("Node-10");
    expect(html).not.toContain("Node-11");
    expect(html).toContain("等 2 个");
  });
});
