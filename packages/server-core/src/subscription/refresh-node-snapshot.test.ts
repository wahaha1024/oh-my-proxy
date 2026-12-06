import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshNodeSnapshot } from "./refresh-node-snapshot";
import type { ParsedNode } from "@subboost/core/types/node";
import { ORIGIN_NAME_KEY, SOURCE_IDS_KEY } from "@subboost/core/subscription/node-source-state";
import * as parser from "@subboost/core/parser";

const node: ParsedNode = {
  name: "node-a",
  type: "trojan",
  server: "example.com",
  port: 443,
  password: "secret",
};

describe("refreshNodeSnapshot", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses shared saved-source normalization for fallback URLs", async () => {
    const fetchUrlNodes = vi.fn(async () => ({
      ok: true,
      nodes: [node],
      headers: {},
    }));

    const result = await refreshNodeSnapshot({
      config: {},
      urls: [" https://example.com/sub&token=abc "],
      storedNodes: [],
      fetchUrlNodes,
    });

    expect(fetchUrlNodes).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "source_1",
        type: "url",
        content: "https://example.com/sub?token=abc",
      })
    );
    expect(result.savedSources).toEqual([
      {
        id: "source_1",
        type: "url",
        content: "https://example.com/sub?token=abc",
        lastParsedContent: "https://example.com/sub?token=abc",
        lastFetch: {
          status: "healthy",
          lastFetchedAt: expect.any(Number),
          durationMs: expect.any(Number),
          nodeCount: 1,
          nodeCountChange: 1,
        },
      },
    ]);
    expect(result.nodes).toHaveLength(1);
    expect(result.attemptedUrlFetch).toBe(true);
    expect(result.usedUrlFetch).toBe(true);
  });

  it("returns the smart-match rename needed by relationship reconciliation", async () => {
    const result = await refreshNodeSnapshot({
      config: {
        sources: [{ id: "source", type: "url", content: "https://example.com/sub" }],
      },
      urls: [],
      storedNodes: [
        {
          ...node,
          name: "Old Node",
          _originName: "Old Node",
          _sourceIds: ["source"],
        } as ParsedNode,
      ],
      fetchUrlNodes: vi.fn(async () => ({
        ok: true,
        nodes: [{ ...node, name: "New Node" }],
        headers: {},
      })),
    });

    expect(result.nodes).toEqual([expect.objectContaining({ name: "New Node", _originName: "New Node" })]);
    expect(Array.from(result.renameMap ?? [])).toEqual([["Old Node", "New Node"]]);
  });

  it("reorders refreshed nodes to follow the configured source order", async () => {
    const withSource = (name: string, sourceId: string): ParsedNode =>
      ({ ...node, name, [SOURCE_IDS_KEY]: [sourceId] }) as ParsedNode;

    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          { id: "source-a", type: "url", content: "https://a.example.com/sub" },
          { id: "source-b", type: "url", content: "https://b.example.com/sub" },
        ],
      },
      urls: [],
      storedNodes: [
        withSource("b-1", "source-b"),
        withSource("a-1", "source-a"),
        withSource("b-2", "source-b"),
        withSource("a-2", "source-a"),
      ],
      fetchUrlNodes: vi.fn(async (source) =>
        source.id === "source-a"
          ? { ok: true, nodes: [withSource("a-1", "source-a"), withSource("a-2", "source-a")], headers: {} }
          : { ok: true, nodes: [withSource("b-1", "source-b"), withSource("b-2", "source-b")], headers: {} }
      ),
    });

    expect(result.nodes.map((entry) => entry.name)).toEqual(["a-1", "a-2", "b-1", "b-2"]);
  });

  it("detaches proxy-provider source nodes and still collects supplemental userinfo", async () => {
    const fetchUrlNodes = vi.fn();
    const fetchUrlUserInfo = vi.fn(async () => ({
      "subscription-userinfo": "upload=1024; download=2048; total=4096",
      "profile-web-page-url": "https://profile.example.com/",
      "plan-name": "Premium",
    }));

    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "provider",
            type: "url",
            content: "https://provider.example.com/sub",
            useProxyProviders: true,
            userinfoUrl: "https://provider.example.com/userinfo",
          },
        ],
      },
      urls: [],
      storedNodes: [
        {
          ...node,
          name: "provider node",
          [SOURCE_IDS_KEY]: ["provider"],
        } as ParsedNode,
        {
          ...node,
          name: "manual node",
          server: "manual.example.com",
        },
      ],
      fetchUrlNodes,
      fetchUrlUserInfo,
    });

    expect(fetchUrlNodes).not.toHaveBeenCalled();
    expect(fetchUrlUserInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "provider",
        useProxyProviders: true,
      })
    );
    expect(result.nodes.map((item) => item.name)).toEqual(["manual node"]);
    expect(result.detachedSourceCount).toBe(1);
    expect(result.refreshedSourceCount).toBe(1);
    expect(result.subscriptionInfo).toMatchObject({
      upload: 1024,
      download: 2048,
      total: 4096,
      profileWebPageUrl: "https://profile.example.com/",
      planName: "Premium",
    });
  });

  it("records URL fetch failures with structured import metadata", async () => {
    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "broken",
            type: "url",
            content: "https://broken.example.com/sub",
          },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(async () => ({
        ok: false,
        nodes: [],
        errors: ["parse fallback"],
        errorInfo: {
          category: "network" as const,
          message: "HTTP 403",
          detail: "blocked by upstream",
          httpStatus: 403,
        },
        publicReason: "目标订阅服务返回 HTTP 403",
        responseStatus: 403,
      })),
    });

    expect(result.usedUrlFetch).toBe(false);
    expect(result.failedSourceCount).toBe(1);
    expect(result.failedSources).toEqual([
      {
        id: "broken",
        type: "url",
        content: "https://broken.example.com/sub",
        errorMessage: "blocked by upstream",
        errorCategory: "network",
        httpStatus: 403,
        publicReason: "目标订阅服务返回 HTTP 403",
      },
    ]);
  });

  it("refreshes static node sources and records parse failures", async () => {
    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "static-ok",
            type: "nodes",
            content: "trojan://secret@static.example.com:443#Static",
            tag: "Local",
            nameTemplate: "[{tag}]{name}",
          },
          {
            id: "static-bad",
            type: "nodes",
            content: "not a node link",
          },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(),
    });

    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]).toMatchObject({
      name: "[Local]Static",
      server: "static.example.com",
      [SOURCE_IDS_KEY]: ["static-ok"],
    });
    expect(result.refreshedStaticSourceCount).toBe(1);
    expect(result.failedSourceCount).toBe(1);
    expect(result.failedSources[0]).toMatchObject({
      id: "static-bad",
      errorCategory: "parse",
      errorMessage: "未解析到可用节点",
    });
  });

  it("uses supplemental userinfo after a successful URL refresh when headers are incomplete", async () => {
    const fetchUrlUserInfo = vi.fn(async () => ({
      "subscription-userinfo": "upload=4096; download=8192; total=16384",
      "plan-name": "URL Plan",
    }));

    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "url",
            type: "url",
            content: "https://url.example.com/sub",
            userinfoUrl: "https://url.example.com/userinfo",
          },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(async () => ({
        ok: true,
        nodes: [node],
        headers: {
          "profile-web-page-url": "https://profile.example.com/",
        },
      })),
      fetchUrlUserInfo,
    });

    expect(fetchUrlUserInfo).toHaveBeenCalledTimes(1);
    expect(result.usedUrlFetch).toBe(true);
    expect(result.refreshedUrlSourceCount).toBe(1);
    expect(result.subscriptionInfo).toMatchObject({
      upload: 4096,
      download: 8192,
      total: 16384,
      profileWebPageUrl: "https://profile.example.com/",
      planName: "URL Plan",
    });
    expect(result.savedSources[0]).toMatchObject({
      id: "url",
      subscriptionUserInfo: {
        upload: 4096,
        download: 8192,
        total: 16384,
      },
    });
  });

  it("records the applied node prefix so a later prefix change still renames nodes", async () => {
    const source = {
      id: "static",
      type: "nodes" as const,
      content: "trojan://secret@example.com:443#Alpha",
    };

    const first = await refreshNodeSnapshot({
      config: { sources: [{ ...source, nodePrefix: "T-" }] },
      urls: [],
      storedNodes: [
        {
          ...node,
          name: "T-Alpha",
          [ORIGIN_NAME_KEY]: "Alpha",
          [SOURCE_IDS_KEY]: ["static"],
        } as ParsedNode,
      ],
    });

    expect(first.savedSources[0]).toMatchObject({ nodePrefix: "T-", lastParsedNodePrefix: "T-" });
    expect(first.nodes.map((item) => item.name)).toEqual(["T-Alpha"]);

    const second = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            ...source,
            nodePrefix: "N-",
            lastParsedNodePrefix: first.savedSources[0].lastParsedNodePrefix,
          },
        ],
      },
      urls: [],
      storedNodes: first.nodes,
    });

    expect(second.nodes.map((item) => item.name)).toEqual(["N-Alpha"]);
    expect(second.savedSources[0]).toMatchObject({ nodePrefix: "N-", lastParsedNodePrefix: "N-" });
  });

  it("updates per-source userinfo without copying it to unrelated sources", async () => {
    const fetchUrlNodes = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        nodes: [{ ...node, name: "source a", server: "a.example.com" }],
        headers: { "subscription-userinfo": "upload=1024; download=2048; total=4096" },
      })
      .mockResolvedValueOnce({
        ok: true,
        nodes: [{ ...node, name: "source b", server: "b.example.com" }],
        headers: {},
      });

    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          { id: "a", type: "url", content: "https://a.example.com/sub" },
          { id: "b", type: "url", content: "https://b.example.com/sub" },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes,
    });

    expect(result.subscriptionInfo).toMatchObject({ upload: 1024, download: 2048, total: 4096 });
    expect(result.savedSources).toEqual([
      expect.objectContaining({
        id: "a",
        subscriptionUserInfo: { upload: 1024, download: 2048, total: 4096 },
      }),
      expect.not.objectContaining({
        subscriptionUserInfo: expect.anything(),
      }),
    ]);
  });

  it("preserves failed source userinfo snapshots", async () => {
    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "stale",
            type: "url",
            content: "https://stale.example.com/sub",
            subscriptionUserInfo: { upload: 1, total: 1024 },
          },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(async () => ({
        ok: false,
        nodes: [],
        error: "network",
      })),
    });

    expect(result.failedSourceCount).toBe(1);
    expect(result.savedSources[0]).toMatchObject({
      id: "stale",
      subscriptionUserInfo: { upload: 1, total: 1024 },
    });
  });

  it("ignores malformed deleted-node descriptors while preserving identical stable metadata", async () => {
    const fetchUrlNodes = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        nodes: [{ ...node, name: "source a", server: "a.example.com" }],
        headers: {
          "profile-web-page-url": "https://same-profile.example.com/",
          "plan-name": "Shared Plan",
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        nodes: [{ ...node, name: "source b", server: "b.example.com" }],
        headers: {
          "profile-web-page-url": "https://same-profile.example.com/",
          "plan-name": "Shared Plan",
        },
      });

    const result = await refreshNodeSnapshot({
      config: {
        deletedNodes: [null, ["bad"], { sourceId: "url-a", name: "Missing" }],
        sources: [
          { id: "url-a", type: "url", content: "https://a.example.com/sub" },
          { id: "url-b", type: "url", content: "https://b.example.com/sub" },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes,
    });

    expect(result.subscriptionInfo).toMatchObject({
      profileWebPageUrl: "https://same-profile.example.com/",
      planName: "Shared Plan",
    });
    expect(result.usedUrlFetch).toBe(true);
  });

  it("skips provider supplemental fetches when no userinfo metadata is configured", async () => {
    const fetchUrlUserInfo = vi.fn();

    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "provider",
            type: "url",
            content: "https://provider.example.com/sub",
            useProxyProviders: true,
          },
        ],
      },
      urls: [],
      storedNodes: [
        {
          ...node,
          name: "provider node",
          [SOURCE_IDS_KEY]: ["provider"],
        } as ParsedNode,
      ],
      fetchUrlNodes: vi.fn(),
      fetchUrlUserInfo,
    });

    expect(fetchUrlUserInfo).not.toHaveBeenCalled();
    expect(result.detachedSourceCount).toBe(1);
    expect(result.refreshedSourceCount).toBe(1);
  });

  it("merges supplemental stable metadata even when supplemental userinfo is absent", async () => {
    const fetchUrlUserInfo = vi.fn(async () => ({
      "profile-web-page-url": "https://supplemental.example.com/",
      "plan-name": "Supplemental Plan",
    }));

    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "url",
            type: "url",
            content: "https://url.example.com/sub",
            userinfoUrl: "https://url.example.com/userinfo",
          },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(async () => ({
        ok: true,
        nodes: [{ ...node, name: "url node", server: "url.example.com" }],
        headers: {},
      })),
      fetchUrlUserInfo,
    });

    expect(fetchUrlUserInfo).toHaveBeenCalledTimes(1);
    expect(result.subscriptionInfo).toMatchObject({
      profileWebPageUrl: "https://supplemental.example.com/",
      planName: "Supplemental Plan",
    });
    expect(result.savedSources[0]).not.toHaveProperty("subscriptionUserInfo");
  });

  it("merges URL userinfo from nodes while suppressing conflicted stable metadata", async () => {
    const fetchUrlNodes = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        nodes: [
          { name: "剩余流量: 8 GB", type: "direct" } as ParsedNode,
          { name: "总流量: 10 GB", type: "direct" } as ParsedNode,
        ],
        headers: {
          "profile-web-page-url": "https://profile-a.example.com/",
          "plan-name": "Plan A",
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        nodes: [{ ...node, name: "regular node", server: "b.example.com" }],
        headers: {
          "profile-web-page-url": "https://profile-b.example.com/",
          "plan-name": "Plan B",
        },
      });

    const result = await refreshNodeSnapshot({
      config: {
        smartNodeMatchingEnabled: false,
        deletedNodeNames: ["deleted"],
        sources: [
          {
            id: "url-a",
            type: "url",
            content: "https://a.example.com/sub",
            lastParsedContent: "https://old.example.com/sub",
          },
          {
            id: "url-b",
            type: "url",
            content: "https://b.example.com/sub",
          },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes,
    });

    expect(result.usedUrlFetch).toBe(true);
    expect(result.refreshedUrlSourceCount).toBe(2);
    expect(result.subscriptionInfo).toMatchObject({
      upload: 2 * 1024 ** 3,
      download: 0,
      total: 10 * 1024 ** 3,
    });
    expect(result.subscriptionInfo).not.toHaveProperty("profileWebPageUrl");
    expect(result.subscriptionInfo).not.toHaveProperty("planName");
  });

  it("records URL failures from message, fetch error, parse error, and default fallback", async () => {
    const fetchUrlNodes = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        nodes: [],
        errorInfo: {
          category: "network",
          message: "HTTP 500",
        },
        responseStatus: 500,
      })
      .mockResolvedValueOnce({
        ok: false,
        nodes: [],
        error: "fetch failed",
      })
      .mockResolvedValueOnce({
        ok: true,
        nodes: [],
        errors: ["parse failed"],
      })
      .mockResolvedValueOnce({
        ok: true,
        nodes: [],
      });

    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          { id: "message", type: "url", content: "https://message.example.com/sub" },
          { id: "fetch", type: "url", content: "https://fetch.example.com/sub" },
          { id: "parse", type: "url", content: "https://parse.example.com/sub" },
          { id: "default", type: "url", content: "https://default.example.com/sub" },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes,
    });

    expect(result.failedSources).toEqual([
      expect.objectContaining({ id: "message", errorMessage: "HTTP 500", errorCategory: "network", httpStatus: 500 }),
      expect.objectContaining({ id: "fetch", errorMessage: "fetch failed" }),
      expect.objectContaining({ id: "parse", errorMessage: "parse failed", errorCategory: "parse" }),
      expect.objectContaining({ id: "default", errorMessage: "未解析到可用节点" }),
    ]);
    expect(result.failedSourceCount).toBe(4);
    expect(result.usedUrlFetch).toBe(false);
  });

  it("skips supplemental provider userinfo when no headers are returned", async () => {
    const fetchUrlUserInfo = vi.fn(async () => undefined);

    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "provider",
            type: "url",
            content: "https://provider.example.com/sub",
            useProxyProviders: true,
            userinfoUrl: "https://provider.example.com/userinfo",
          },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(),
      fetchUrlUserInfo,
    });

    expect(fetchUrlUserInfo).toHaveBeenCalledTimes(1);
    expect(result.subscriptionInfo).toEqual({});
    expect(result.detachedSourceCount).toBe(0);
    expect(result.refreshedSourceCount).toBe(0);
  });

  it("records non-Error static parse exceptions with the generic parse message", async () => {
    vi.spyOn(parser, "parseSubscription").mockImplementationOnce(() => {
      throw "bad parser";
    });

    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "static-throw",
            type: "nodes",
            content: "trojan://secret@static.example.com:443#Static",
          },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(),
    });

    expect(result.failedSources).toEqual([
      expect.objectContaining({
        id: "static-throw",
        errorCategory: "parse",
        errorMessage: "解析失败",
      }),
    ]);
  });

  it("records per-source fetch health with the node count delta on URL success", async () => {
    const source = {
      id: "url",
      type: "url",
      content: "https://url.example.com/sub",
    };

    const first = await refreshNodeSnapshot({
      config: { sources: [source] },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(async () => ({
        ok: true,
        nodes: [
          { ...node, name: "a-1" },
          { ...node, name: "a-2", server: "a2.example.com" },
          { ...node, name: "a-3", server: "a3.example.com" },
        ],
        headers: {},
        responseStatus: 200,
      })),
    });

    expect(first.savedSources[0].lastFetch).toMatchObject({
      status: "healthy",
      httpStatus: 200,
      nodeCount: 3,
      nodeCountChange: 3,
    });
    expect(first.savedSources[0].lastFetch?.lastFetchedAt).toEqual(expect.any(Number));
    expect(first.savedSources[0].lastFetch?.durationMs).toEqual(expect.any(Number));

    const second = await refreshNodeSnapshot({
      config: { sources: first.savedSources },
      urls: [],
      storedNodes: first.nodes,
      fetchUrlNodes: vi.fn(async () => ({
        ok: true,
        nodes: [{ ...node, name: "a-1" }],
        headers: {},
        responseStatus: 200,
      })),
    });

    expect(second.savedSources[0].lastFetch).toMatchObject({
      status: "healthy",
      httpStatus: 200,
      nodeCount: 1,
      nodeCountChange: -2,
    });
    // 上一次的健康记录随配置透传进来，第二次刷新覆盖它而不是追加。
    expect(second.savedSources[0].lastFetch?.lastFetchedAt).toBeGreaterThanOrEqual(
      first.savedSources[0].lastFetch?.lastFetchedAt ?? 0
    );
  });

  it("records actionable failure health and keeps retained nodes on URL failure", async () => {
    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "broken",
            type: "url",
            content: "https://broken.example.com/sub",
          },
        ],
      },
      urls: [],
      storedNodes: [
        { ...node, name: "kept-1", [SOURCE_IDS_KEY]: ["broken"] } as ParsedNode,
        { ...node, name: "kept-2", server: "kept2.example.com", [SOURCE_IDS_KEY]: ["broken"] } as ParsedNode,
      ],
      fetchUrlNodes: vi.fn(async () => ({
        ok: false,
        nodes: [],
        errorInfo: {
          category: "network" as const,
          message: "HTTP 404",
          detail: "not found",
          httpStatus: 404,
        },
        responseStatus: 404,
      })),
    });

    expect(result.failedSourceCount).toBe(1);
    expect(result.nodes).toHaveLength(2);
    expect(result.savedSources[0].lastFetch).toMatchObject({
      status: "failed",
      httpStatus: 404,
      // 失败时旧节点被保留：节点数记为保留数、变化为 0，而不是归零。
      nodeCount: 2,
      nodeCountChange: 0,
      error: "订阅链接不存在（HTTP 404）",
      errorCategory: "network",
      suggestion: "检查订阅链接是否正确，或联系订阅提供方确认链接有效性",
    });
  });

  it("records fetch health for static sources on success and on parse failure", async () => {
    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "static-ok",
            type: "nodes",
            content: "trojan://secret@static.example.com:443#Static",
          },
          {
            id: "static-bad",
            type: "nodes",
            content: "not a node link",
          },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(),
    });

    expect(result.savedSources[0].lastFetch).toMatchObject({
      status: "healthy",
      nodeCount: 1,
      nodeCountChange: 1,
    });
    expect(result.savedSources[0].lastFetch).not.toHaveProperty("httpStatus");
    expect(result.savedSources[1].lastFetch).toMatchObject({
      status: "failed",
      nodeCount: 0,
      nodeCountChange: 0,
      error: "订阅内容解析失败，未得到可用节点",
      errorCategory: "parse",
      suggestion: "检查订阅链接返回的是否为有效订阅内容，或查看导入错误详情",
    });
  });

  it("leaves previous health untouched for proxy-provider sources that are not fetched", async () => {
    const previousHealth = {
      status: "healthy" as const,
      lastFetchedAt: 1795737600000,
      durationMs: 100,
      nodeCount: 0,
    };
    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          {
            id: "provider",
            type: "url",
            content: "https://provider.example.com/sub",
            useProxyProviders: true,
            lastFetch: previousHealth,
          },
          {
            id: "provider-never",
            type: "url",
            content: "https://never.example.com/sub",
            useProxyProviders: true,
          },
        ],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(),
    });

    expect(result.savedSources[0].lastFetch).toEqual(previousHealth);
    expect(result.savedSources[1]).not.toHaveProperty("lastFetch");
  });

  it("skips disabled URL sources: no fetch, old nodes detached, source kept", async () => {
    const fetchUrlNodes = vi.fn(async (source) =>
      source.id === "active"
        ? { ok: true, nodes: [node], headers: {} }
        : { ok: false, nodes: [], headers: {} }
    );

    const result = await refreshNodeSnapshot({
      config: {
        sources: [
          { id: "disabled", type: "url", content: "https://disabled.example.com/sub", enabled: false },
          { id: "active", type: "url", content: "https://active.example.com/sub" },
        ],
      },
      urls: [],
      storedNodes: [
        {
          ...node,
          name: "old disabled node",
          server: "disabled.example.com",
          [SOURCE_IDS_KEY]: ["disabled"],
        } as ParsedNode,
      ],
      fetchUrlNodes,
    });

    // 禁用的源不抓取，只抓启用的源。
    expect(fetchUrlNodes).toHaveBeenCalledTimes(1);
    expect(fetchUrlNodes).toHaveBeenCalledWith(expect.objectContaining({ id: "active" }));
    expect(fetchUrlNodes).not.toHaveBeenCalledWith(expect.objectContaining({ id: "disabled" }));
    // 旧节点被剥离，只剩启用源抓回的节点。
    expect(result.nodes.map((item) => item.name)).toEqual(["node-a"]);
    expect(result.refreshableSourceCount).toBe(1);
    expect(result.detachedSourceCount).toBe(1);
    expect(result.attemptedUrlFetch).toBe(true);
    // 来源保留在结果里（不删除），只是带 enabled:false；启用的源不带该字段。
    expect(result.savedSources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "disabled", enabled: false }),
        expect.objectContaining({ id: "active" }),
      ])
    );
    expect(result.savedSources.find((s) => s.id === "active")).not.toHaveProperty("enabled");
  });

  it("detaches disabled static sources and re-fetches them once re-enabled", async () => {
    const staticContent = "trojan://secret@static.example.com:443#static-1";

    // 禁用时：不解析，旧节点被剥离，来源保留。
    const disabled = await refreshNodeSnapshot({
      config: {
        sources: [{ id: "static", type: "nodes", content: staticContent, enabled: false }],
      },
      urls: [],
      storedNodes: [
        {
          ...node,
          name: "static-1",
          server: "static.example.com",
          [SOURCE_IDS_KEY]: ["static"],
        } as ParsedNode,
      ],
      fetchUrlNodes: vi.fn(),
    });
    expect(disabled.nodes).toHaveLength(0);
    expect(disabled.savedSources).toEqual([expect.objectContaining({ id: "static", enabled: false })]);
    expect(disabled.detachedSourceCount).toBe(1);

    // 重新启用（去掉 enabled）：再次解析并合并回来。
    const enabled = await refreshNodeSnapshot({
      config: {
        sources: [{ id: "static", type: "nodes", content: staticContent }],
      },
      urls: [],
      storedNodes: [],
      fetchUrlNodes: vi.fn(),
    });
    expect(enabled.nodes.map((item) => item.name)).toEqual(["static-1"]);
    expect(enabled.savedSources).toEqual([expect.objectContaining({ id: "static" })]);
    expect(enabled.savedSources[0]).not.toHaveProperty("enabled");
  });
});
