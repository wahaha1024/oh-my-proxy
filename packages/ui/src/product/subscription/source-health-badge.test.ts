import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  formatLastFetchedAt,
  formatNodeCountChange,
  formatSourceHealthDuration,
  formatSourceHealthLabel,
  getSourceHealthStatus,
  SourceHealthBadge,
  SourceHealthDetails,
  type SourceHealthInput,
} from "./source-health-badge";

// 固定本地时间 2026-12-04 10:00，避免测试依赖运行环境的实际日期与时区。
const NOW = new Date(2026, 11, 4, 10, 0, 0);

const healthy: SourceHealthInput = {
  status: "healthy",
  lastFetchedAt: NOW.getTime() - 5 * 60 * 1000,
  httpStatus: 200,
  durationMs: 250,
  nodeCount: 8,
  nodeCountChange: 3,
};

const failed: SourceHealthInput = {
  status: "failed",
  lastFetchedAt: NOW.getTime() - 2 * 60 * 60 * 1000,
  httpStatus: 404,
  durationMs: 1800,
  nodeCount: 6,
  nodeCountChange: 0,
  error: "订阅链接不存在（HTTP 404）",
  errorCategory: "network",
  suggestion: "检查订阅链接是否正确，或联系订阅提供方确认链接有效性",
};

describe("getSourceHealthStatus / formatSourceHealthLabel", () => {
  it("returns never_fetched without a health record", () => {
    expect(getSourceHealthStatus(undefined)).toBe("never_fetched");
    expect(getSourceHealthStatus(null)).toBe("never_fetched");
    expect(getSourceHealthStatus({})).toBe("never_fetched");
    expect(getSourceHealthStatus({ status: "weird" })).toBe("never_fetched");
    expect(formatSourceHealthLabel("never_fetched")).toBe("从未抓取");
  });

  it("returns the stored status", () => {
    expect(getSourceHealthStatus(healthy)).toBe("healthy");
    expect(getSourceHealthStatus(failed)).toBe("failed");
    expect(formatSourceHealthLabel("healthy")).toBe("在线");
    expect(formatSourceHealthLabel("failed")).toBe("异常");
  });
});

describe("formatLastFetchedAt", () => {
  it("formats local time with a relative suffix within 24 hours", () => {
    expect(formatLastFetchedAt(healthy.lastFetchedAt, NOW)).toBe("2026-12-04 09:55（5 分钟前）");
    expect(formatLastFetchedAt(failed.lastFetchedAt, NOW)).toBe("2026-12-04 08:00（2 小时前）");
    expect(formatLastFetchedAt(NOW.getTime() - 30 * 1000, NOW)).toBe("2026-12-04 09:59（刚刚）");
  });

  it("returns absolute time only for older fetches and null for invalid values", () => {
    expect(formatLastFetchedAt(NOW.getTime() - 25 * 60 * 60 * 1000, NOW)).toBe("2026-12-03 09:00");
    expect(formatLastFetchedAt(undefined, NOW)).toBeNull();
    expect(formatLastFetchedAt(0, NOW)).toBeNull();
    expect(formatLastFetchedAt("2026-12-04", NOW)).toBeNull();
  });
});

describe("formatSourceHealthDuration / formatNodeCountChange", () => {
  it("formats durations in ms or seconds", () => {
    expect(formatSourceHealthDuration(250)).toBe("250 ms");
    expect(formatSourceHealthDuration(1800)).toBe("1.8 s");
    expect(formatSourceHealthDuration(undefined)).toBeNull();
    expect(formatSourceHealthDuration(-1)).toBeNull();
  });

  it("formats node count deltas with a sign", () => {
    expect(formatNodeCountChange(3)).toBe("+3");
    expect(formatNodeCountChange(-2)).toBe("-2");
    expect(formatNodeCountChange(0)).toBe("不变");
    expect(formatNodeCountChange(undefined)).toBeNull();
  });
});

describe("SourceHealthBadge", () => {
  it("renders a green badge for a healthy source", () => {
    const html = renderToStaticMarkup(React.createElement(SourceHealthBadge, { health: healthy }));
    expect(html).toContain("在线");
    expect(html).toContain("text-green-300");
    expect(html).toContain("最近刷新成功，共 8 个节点");
  });

  it("renders a red badge with the failure reason for a failed source", () => {
    const html = renderToStaticMarkup(React.createElement(SourceHealthBadge, { health: failed }));
    expect(html).toContain("异常");
    expect(html).toContain("text-red-400");
    expect(html).toContain("订阅链接不存在（HTTP 404）");
  });

  it("renders a gray badge for a never-fetched source", () => {
    const html = renderToStaticMarkup(React.createElement(SourceHealthBadge, { health: undefined }));
    expect(html).toContain("从未抓取");
    expect(html).toContain("text-white/50");
  });
});

describe("SourceHealthDetails", () => {
  it("renders fetch time, duration, http status and node delta for a healthy source", () => {
    const html = renderToStaticMarkup(
      React.createElement(SourceHealthDetails, { health: healthy, now: NOW })
    );
    expect(html).toContain("最近刷新");
    expect(html).toContain("抓取时间：2026-12-04 09:55（5 分钟前）");
    expect(html).toContain("耗时：250 ms");
    expect(html).toContain("HTTP 状态：200");
    expect(html).toContain("节点数：8 个节点（+3）");
    expect(html).not.toContain("失败原因");
  });

  it("renders the failure reason and suggestion for a failed source", () => {
    const html = renderToStaticMarkup(
      React.createElement(SourceHealthDetails, { health: failed, now: NOW })
    );
    expect(html).toContain("抓取时间：2026-12-04 08:00（2 小时前）");
    expect(html).toContain("HTTP 状态：404");
    expect(html).toContain("节点数：6 个节点（不变）");
    expect(html).toContain("失败原因：订阅链接不存在（HTTP 404）");
    expect(html).toContain("建议：检查订阅链接是否正确，或联系订阅提供方确认链接有效性");
  });

  it("renders a never-fetched line without a health record", () => {
    const html = renderToStaticMarkup(
      React.createElement(SourceHealthDetails, { health: undefined, now: NOW })
    );
    expect(html).toContain("最近刷新");
    expect(html).toContain("从未抓取");
  });

  it("omits rows for missing optional fields", () => {
    const html = renderToStaticMarkup(
      React.createElement(SourceHealthDetails, {
        health: { status: "healthy", lastFetchedAt: NOW.getTime() },
        now: NOW,
      })
    );
    expect(html).toContain("最近刷新");
    expect(html).not.toContain("耗时");
    expect(html).not.toContain("HTTP 状态");
    expect(html).not.toContain("节点数");
  });
});
