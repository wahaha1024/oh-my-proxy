import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ExpiryBadge, getExpiryBadgeState, normalizeExpireTimestampSeconds } from "./expiry-badge";

const DAY_MS = 24 * 60 * 60 * 1000;
// 固定本地时间 2026-12-04 10:00，避免测试依赖运行环境的实际日期与时区。
const NOW = new Date(2026, 11, 4, 10, 0, 0);

function secondsOf(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

function daysLater(days: number, hours = 0): number {
  return secondsOf(new Date(NOW.getTime() + days * DAY_MS + hours * 60 * 60 * 1000));
}

function renderBadge(expire: unknown): string {
  return renderToStaticMarkup(React.createElement(ExpiryBadge, { expire, now: NOW }));
}

describe("normalizeExpireTimestampSeconds", () => {
  it("accepts seconds and milliseconds, rejects invalid values", () => {
    const seconds = secondsOf(NOW);
    expect(normalizeExpireTimestampSeconds(seconds)).toBe(seconds);
    expect(normalizeExpireTimestampSeconds(seconds * 1000)).toBe(seconds);
    expect(normalizeExpireTimestampSeconds(undefined)).toBeUndefined();
    expect(normalizeExpireTimestampSeconds(null)).toBeUndefined();
    expect(normalizeExpireTimestampSeconds("2026-12-04")).toBeUndefined();
    expect(normalizeExpireTimestampSeconds(Number.NaN)).toBeUndefined();
    expect(normalizeExpireTimestampSeconds(0)).toBeUndefined();
    expect(normalizeExpireTimestampSeconds(1)).toBeUndefined();
  });
});

describe("getExpiryBadgeState", () => {
  it("returns expiring state within 3 days, by local calendar day", () => {
    expect(getExpiryBadgeState(daysLater(1), NOW)).toEqual({
      state: { status: "expiring", daysLeft: 1 },
      expireSeconds: daysLater(1),
    });
    expect(getExpiryBadgeState(daysLater(2), NOW)?.state).toEqual({ status: "expiring", daysLeft: 2 });
    expect(getExpiryBadgeState(daysLater(3), NOW)?.state).toEqual({ status: "expiring", daysLeft: 3 });
    // 明天深夜到期仍是“1 天后到期”，不是 2 天。
    expect(getExpiryBadgeState(daysLater(1, 13), NOW)?.state).toEqual({ status: "expiring", daysLeft: 1 });
  });

  it("returns today state for an expiry later the same local day", () => {
    expect(getExpiryBadgeState(daysLater(0, 13), NOW)?.state).toEqual({ status: "today" });
  });

  it("returns expired state with overdue days", () => {
    // 1 小时前过期算“已过期 1 天”，不出现“0 天”。
    expect(getExpiryBadgeState(secondsOf(new Date(NOW.getTime() - 60 * 60 * 1000)), NOW)?.state).toEqual({
      status: "expired",
      daysOverdue: 1,
    });
    // 26 小时前过期算“已过期 2 天”。
    expect(getExpiryBadgeState(secondsOf(new Date(NOW.getTime() - 26 * 60 * 60 * 1000)), NOW)?.state).toEqual({
      status: "expired",
      daysOverdue: 2,
    });
  });

  it("returns null without usable expiry or when expiry is more than 3 days away", () => {
    expect(getExpiryBadgeState(undefined, NOW)).toBeNull();
    expect(getExpiryBadgeState(null, NOW)).toBeNull();
    expect(getExpiryBadgeState("not-a-timestamp", NOW)).toBeNull();
    expect(getExpiryBadgeState(0, NOW)).toBeNull();
    expect(getExpiryBadgeState(daysLater(4), NOW)).toBeNull();
    expect(getExpiryBadgeState(daysLater(30), NOW)).toBeNull();
  });
});

describe("ExpiryBadge", () => {
  it("renders an amber badge for expiry within 3 days", () => {
    const html = renderBadge(daysLater(2));
    expect(html).toContain("2 天后到期");
    expect(html).toContain("text-amber-300");
    expect(html).toContain("到期时间：2026-12-06");
  });

  it("renders a red badge for expiry today", () => {
    const html = renderBadge(daysLater(0, 13));
    expect(html).toContain("今天到期");
    expect(html).toContain("text-red-400");
  });

  it("renders a red badge for expired subscriptions", () => {
    const html = renderBadge(secondsOf(new Date(NOW.getTime() - 26 * 60 * 60 * 1000)));
    expect(html).toContain("已过期 2 天");
    expect(html).toContain("text-red-400");
  });

  it("renders nothing without expiry info or when expiry is more than 3 days away", () => {
    expect(renderBadge(undefined)).toBe("");
    expect(renderBadge(null)).toBe("");
    expect(renderBadge(daysLater(4))).toBe("");
    expect(renderBadge(daysLater(30))).toBe("");
  });
});
