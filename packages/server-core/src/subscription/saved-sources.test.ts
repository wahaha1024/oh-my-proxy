import { describe, expect, it } from "vitest";
import { normalizeSavedSourcesForPersistence } from "./saved-sources";

describe("normalizeSavedSourcesForPersistence", () => {
  it("normalizes URL sources and preserves supported source metadata", () => {
    expect(
      normalizeSavedSourcesForPersistence([
        {
          id: " src-1 ",
          type: "url",
          content: " https://example.com/sub&token=abc ",
          useProxyProviders: true,
          userinfoUrl: " https://info.example/user&token=abc ",
          userinfoUserAgent: " LocalAgent/1.0 ",
          subscriptionUserInfo: {
            upload: 1024,
            download: -1,
            total: 4096,
            expire: 1893456000,
          },
          tag: " premium ",
          nameTemplate: " {name} ",
          lastParsedContent: " https://old.example/sub&token=old ",
          lastParsedTag: " old-tag ",
          lastParsedNameTemplate: " old-{name} ",
        },
      ])
    ).toEqual([
      {
        id: "src-1",
        type: "url",
        content: "https://example.com/sub?token=abc",
        useProxyProviders: true,
        userinfoUrl: "https://info.example/user?token=abc",
        userinfoUserAgent: "LocalAgent/1.0",
        subscriptionUserInfo: {
          upload: 1024,
          total: 4096,
          expire: 1893456000,
        },
        tag: "premium",
        nameTemplate: "{name}",
        lastParsedContent: "https://old.example/sub?token=old",
        lastParsedTag: "old-tag",
        lastParsedNameTemplate: "old-{name}",
      },
    ]);
  });

  it("persists trimmed node prefixes and drops blank ones", () => {
    const [kept] = normalizeSavedSourcesForPersistence([
      { id: "s1", type: "url", content: "https://a.example/sub", nodePrefix: " T- ", lastParsedNodePrefix: " OLD " },
    ]);
    expect(kept).toMatchObject({ nodePrefix: "T-", lastParsedNodePrefix: "OLD" });

    const [dropped] = normalizeSavedSourcesForPersistence([
      { id: "s2", type: "url", content: "https://b.example/sub", nodePrefix: "   ", lastParsedNodePrefix: "" },
    ]);
    expect(dropped).not.toHaveProperty("nodePrefix");
    expect(dropped).not.toHaveProperty("lastParsedNodePrefix");
  });

  it("creates fallback URL sources when no saved sources are valid", () => {
    expect(
      normalizeSavedSourcesForPersistence([{ id: "bad", type: "url", content: "   " }], {
        fallbackUrls: [" https://fallback.example/sub ", "", 42],
      })
    ).toEqual([
      {
        id: "source_1",
        type: "url",
        content: "https://fallback.example/sub",
        lastParsedContent: "https://fallback.example/sub",
      },
    ]);
  });

  it("splits multi-line URL sources while keeping stable preferred ids", () => {
    expect(
      normalizeSavedSourcesForPersistence(
        [
          {
            id: "src-1",
            type: "url",
            content: "https://a.example/sub\n\n https://b.example/sub ",
            userinfoUserAgent: "Agent/1.0",
            tag: "tag-a",
            nameTemplate: "{name}",
          },
        ],
        {
          idFactory: () => "generated-id",
          splitUrlLines: true,
        }
      )
    ).toEqual([
      {
        id: "src-1",
        type: "url",
        content: "https://a.example/sub",
        userinfoUserAgent: "Agent/1.0",
        tag: "tag-a",
        nameTemplate: "{name}",
      },
      {
        id: "src-1-2",
        type: "url",
        content: "https://b.example/sub",
        userinfoUserAgent: "Agent/1.0",
        tag: "tag-a",
        nameTemplate: "{name}",
      },
    ]);
  });

  it("deduplicates repeated preferred ids across valid sources", () => {
    expect(
      normalizeSavedSourcesForPersistence([
        { id: "same", type: "yaml", content: "proxies: []" },
        { id: "same", type: "nodes", content: "[]" },
      ]).map((source) => source.id)
    ).toEqual(["same", "same-2"]);
  });

  it("drops empty or invalid source subscription userinfo", () => {    expect(
      normalizeSavedSourcesForPersistence([
        {
          id: "empty",
          type: "yaml",
          content: "proxies: []",
          subscriptionUserInfo: { upload: -1, expire: 1 },
        },
        {
          id: "bad",
          type: "nodes",
          content: "trojan://secret@example.com:443#Node",
          subscriptionUserInfo: "upload=1",
        },
      ])
    ).toEqual([
      {
        id: "empty",
        type: "yaml",
        content: "proxies: []",
      },
      {
        id: "bad",
        type: "nodes",
        content: "trojan://secret@example.com:443#Node",
      },
    ]);
  });

  it("preserves valid source fetch health for persistence", () => {
    const [kept] = normalizeSavedSourcesForPersistence([
      {
        id: "s1",
        type: "url",
        content: "https://a.example/sub",
        lastFetch: {
          status: "failed",
          lastFetchedAt: 1795737600000,
          httpStatus: 404,
          durationMs: 300,
          nodeCount: 5,
          nodeCountChange: 0,
          error: "订阅链接不存在（HTTP 404）",
          errorCategory: "network",
          suggestion: "检查订阅链接是否正确",
        },
      },
    ]);
    expect(kept.lastFetch).toEqual({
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

  it("round-trips enabled:false and drops enabled:true (missing means enabled)", () => {
    const [disabled, enabled, missing] = normalizeSavedSourcesForPersistence([
      { id: "s1", type: "url", content: "https://a.example/sub", enabled: false },
      { id: "s2", type: "url", content: "https://b.example/sub", enabled: true },
      { id: "s3", type: "nodes", content: "trojan://secret@example.com:443#n1" },
    ]);
    expect(disabled).toMatchObject({ enabled: false });
    expect(enabled).not.toHaveProperty("enabled");
    expect(missing).not.toHaveProperty("enabled");
  });

  it("propagates enabled:false to every line when a URL source is split", () => {
    const sources = normalizeSavedSourcesForPersistence(
      [
        {
          id: "s1",
          type: "url",
          content: "https://a.example/sub\nhttps://b.example/sub",
          enabled: false,
        },
      ],
      { splitUrlLines: true }
    );
    expect(sources).toHaveLength(2);
    expect(sources[0]).toMatchObject({ enabled: false });
    expect(sources[1]).toMatchObject({ enabled: false });
  });

  it("drops invalid source fetch health instead of persisting it", () => {
    const [noTimestamp, badStatus] = normalizeSavedSourcesForPersistence([
      {
        id: "s1",
        type: "url",
        content: "https://a.example/sub",
        lastFetch: { status: "healthy", durationMs: 100, nodeCount: 1 },
      },
      {
        id: "s2",
        type: "url",
        content: "https://b.example/sub",
        lastFetch: { status: "weird", lastFetchedAt: 1795737600000, durationMs: 100, nodeCount: 1 },
      },
    ]);
    expect(noTimestamp).not.toHaveProperty("lastFetch");
    expect(badStatus).not.toHaveProperty("lastFetch");
  });
});
