import { describe, expect, it } from "vitest";
import {
  buildSourceFetchFailureHealth,
  buildSourceFetchSuccessHealth,
  classifySourceFetchFailure,
  normalizeSourceFetchHealth,
  resolveSourceHealthStatus,
} from "./source-health";

describe("resolveSourceHealthStatus", () => {
  it("returns never_fetched without a health record", () => {
    expect(resolveSourceHealthStatus(undefined)).toBe("never_fetched");
    expect(resolveSourceHealthStatus(null)).toBe("never_fetched");
  });

  it("returns the stored status when a health record exists", () => {
    expect(
      resolveSourceHealthStatus({
        status: "healthy",
        lastFetchedAt: 1795737600000,
        durationMs: 120,
        nodeCount: 3,
      })
    ).toBe("healthy");
    expect(
      resolveSourceHealthStatus({
        status: "failed",
        lastFetchedAt: 1795737600000,
        durationMs: 120,
        nodeCount: 3,
        error: "抓取超时",
      })
    ).toBe("failed");
  });
});

describe("normalizeSourceFetchHealth", () => {
  it("keeps a valid health record and drops the error fields of a success record", () => {
    expect(
      normalizeSourceFetchHealth({
        status: "healthy",
        lastFetchedAt: 1795737600000,
        httpStatus: 200,
        durationMs: 120,
        nodeCount: 5,
        nodeCountChange: 2,
        error: "stale error",
        suggestion: "stale suggestion",
      })
    ).toEqual({
      status: "healthy",
      lastFetchedAt: 1795737600000,
      httpStatus: 200,
      durationMs: 120,
      nodeCount: 5,
      nodeCountChange: 2,
    });
  });

  it("keeps error fields of a failure record", () => {
    expect(
      normalizeSourceFetchHealth({
        status: "failed",
        lastFetchedAt: 1795737600000,
        httpStatus: 404,
        durationMs: 300,
        nodeCount: 5,
        nodeCountChange: 0,
        error: "订阅链接不存在（HTTP 404）",
        errorCategory: "network",
        suggestion: "检查订阅链接是否正确",
      })
    ).toEqual({
      status: "failed",
      lastFetchedAt: 1795737600000,
      httpStatus: 404,
      durationMs: 300,
      nodeCount: 5,
      nodeCountChange: 0,
      error: "订阅链接不存在（HTTP 404）",
      errorCategory: "network",
      suggestion: "检查订阅链接是否正确",
    });
  });

  it("drops records with missing or invalid required fields", () => {
    expect(normalizeSourceFetchHealth(undefined)).toBeUndefined();
    expect(normalizeSourceFetchHealth(null)).toBeUndefined();
    expect(normalizeSourceFetchHealth("healthy")).toBeUndefined();
    expect(normalizeSourceFetchHealth({ status: "healthy" })).toBeUndefined();
    expect(
      normalizeSourceFetchHealth({
        status: "healthy",
        lastFetchedAt: 0,
        durationMs: 1,
        nodeCount: 1,
      })
    ).toBeUndefined();
    expect(
      normalizeSourceFetchHealth({
        status: "healthy",
        lastFetchedAt: 1795737600000,
        durationMs: -1,
        nodeCount: 1,
      })
    ).toBeUndefined();
    expect(
      normalizeSourceFetchHealth({
        status: "healthy",
        lastFetchedAt: 1795737600000,
        durationMs: 1,
        nodeCount: -1,
      })
    ).toBeUndefined();
    expect(
      normalizeSourceFetchHealth({
        status: "unknown",
        lastFetchedAt: 1795737600000,
        durationMs: 1,
        nodeCount: 1,
      })
    ).toBeUndefined();
  });

  it("drops out-of-range http status and unknown error categories", () => {
    expect(
      normalizeSourceFetchHealth({
        status: "failed",
        lastFetchedAt: 1795737600000,
        httpStatus: 99,
        durationMs: 1,
        nodeCount: 0,
        errorCategory: "weird",
        error: "抓取失败",
      })
    ).toEqual({
      status: "failed",
      lastFetchedAt: 1795737600000,
      durationMs: 1,
      nodeCount: 0,
      error: "抓取失败",
    });
  });

  it("sanitizes tokens and IPs out of the stored error text", () => {
    expect(
      normalizeSourceFetchHealth({
        status: "failed",
        lastFetchedAt: 1795737600000,
        durationMs: 1,
        nodeCount: 0,
        error: "fetch https://example.com/sub?token=secret123 failed from 1.2.3.4",
      })
    ).toMatchObject({
      error: expect.not.stringContaining("secret123"),
    });
  });
});

describe("classifySourceFetchFailure", () => {
  it.each([
    [401, "订阅服务拒绝访问（HTTP 401）", "检查订阅链接中的 Token 是否正确、订阅是否过期；确认链接没有被更换"],
    [403, "订阅服务拒绝访问（HTTP 403）", "检查订阅链接中的 Token 是否正确、订阅是否过期；确认链接没有被更换"],
    [404, "订阅链接不存在（HTTP 404）", "检查订阅链接是否正确，或联系订阅提供方确认链接有效性"],
    [429, "请求过于频繁（HTTP 429）", "稍后再试，并降低订阅更新频率"],
    [500, "订阅服务器出错（HTTP 500）", "稍后重试；如持续出现请联系订阅提供方"],
    [502, "订阅服务器出错（HTTP 502）", "稍后重试；如持续出现请联系订阅提供方"],
  ])("classifies HTTP %s with an actionable suggestion", (httpStatus, reason, suggestion) => {
    expect(classifySourceFetchFailure({ errorMessage: `HTTP ${httpStatus}`, httpStatus })).toEqual({
      reason,
      suggestion,
      errorCategory: "network",
    });
  });

  it("classifies timeout, DNS and connection failures from the message", () => {
    expect(classifySourceFetchFailure({ errorMessage: "fetch failed: ETIMEDOUT" })).toMatchObject({
      reason: "抓取超时",
      suggestion: "检查网络连接，稍后重试",
      errorCategory: "network",
    });
    expect(classifySourceFetchFailure({ errorMessage: "getaddrinfo ENOTFOUND sub.example.com" })).toMatchObject({
      reason: "域名解析失败",
      suggestion: "检查订阅链接的域名是否正确、网络 DNS 是否正常",
      errorCategory: "network",
    });
    expect(classifySourceFetchFailure({ errorMessage: "connect ECONNREFUSED 1.2.3.4:443" })).toMatchObject({
      reason: "无法连接到订阅服务器",
      suggestion: "检查订阅链接的地址与端口，确认服务器在线",
      errorCategory: "network",
    });
  });

  it("classifies empty parse results as a parse failure", () => {
    expect(
      classifySourceFetchFailure({ errorMessage: "未解析到可用节点", errorCategory: "parse" })
    ).toEqual({
      reason: "订阅内容解析失败，未得到可用节点",
      suggestion: "检查订阅链接返回的是否为有效订阅内容，或查看导入错误详情",
      errorCategory: "parse",
    });
  });

  it("prefers the caller-provided public reason but keeps the classified suggestion", () => {
    expect(
      classifySourceFetchFailure({
        errorMessage: "blocked by upstream",
        errorCategory: "network",
        httpStatus: 403,
        publicReason: "目标订阅服务返回 HTTP 403",
      })
    ).toEqual({
      reason: "目标订阅服务返回 HTTP 403",
      suggestion: "检查订阅链接中的 Token 是否正确、订阅是否过期；确认链接没有被更换",
      errorCategory: "network",
    });
  });

  it("falls back to a generic reason without leaking the raw message", () => {
    expect(classifySourceFetchFailure({ errorMessage: "something odd happened" })).toEqual({
      reason: "抓取失败",
      suggestion: "稍后重试；如持续出现请检查订阅链接",
      errorCategory: "network",
    });
  });
});

describe("buildSourceFetchSuccessHealth", () => {
  it("records timing, http status and the node count delta", () => {
    expect(
      buildSourceFetchSuccessHealth({
        startedAt: 1000,
        now: 1250,
        httpStatus: 200,
        nodeCount: 8,
        previousNodeCount: 5,
      })
    ).toEqual({
      status: "healthy",
      lastFetchedAt: 1250,
      httpStatus: 200,
      durationMs: 250,
      nodeCount: 8,
      nodeCountChange: 3,
    });
  });

  it("omits the node count delta on the first fetch", () => {
    expect(
      buildSourceFetchSuccessHealth({ startedAt: 1000, now: 1100, nodeCount: 4 })
    ).toEqual({
      status: "healthy",
      lastFetchedAt: 1100,
      durationMs: 100,
      nodeCount: 4,
    });
  });

  it("records a negative delta when nodes were removed", () => {
    expect(
      buildSourceFetchSuccessHealth({
        startedAt: 0,
        now: 10,
        nodeCount: 2,
        previousNodeCount: 7,
      }).nodeCountChange
    ).toBe(-5);
  });
});

describe("buildSourceFetchFailureHealth", () => {
  it("keeps the retained node count with a zero delta on failure", () => {
    expect(
      buildSourceFetchFailureHealth({
        startedAt: 1000,
        now: 1800,
        httpStatus: 404,
        nodeCount: 6,
        previousNodeCount: 6,
        errorMessage: "HTTP 404",
        errorCategory: "network",
      })
    ).toEqual({
      status: "failed",
      lastFetchedAt: 1800,
      durationMs: 800,
      nodeCount: 6,
      nodeCountChange: 0,
      httpStatus: 404,
      error: "订阅链接不存在（HTTP 404）",
      errorCategory: "network",
      suggestion: "检查订阅链接是否正确，或联系订阅提供方确认链接有效性",
    });
  });
});
