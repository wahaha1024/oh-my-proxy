import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MaintenanceError,
  getSubscriptionGroup,
  getSubscriptionSource,
  patchSubscriptionGroup,
  patchSubscriptionRules,
  patchSubscriptionSettings,
  patchSubscriptionSource,
  refreshSubscriptionSource,
  renameSubscriptionNodes,
} from "./subscription-maintenance";
import type { SubscriptionRow } from "./subscription-service";

const mocks = vi.hoisted(() => ({
  generateClashYaml: vi.fn(),
  buildGenerateOptionsFromConfig: vi.fn(),
  getEffectiveTestOptions: vi.fn(),
  buildProxyProvidersFromConfig: vi.fn(),
  refreshNodeSnapshot: vi.fn(),
  importSourceUrlDirect: vi.fn(),
  fetchSourceUserInfoHeadersDirect: vi.fn(),
  getAppUrl: vi.fn(),
  prisma: {
    subscription: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    subscriptionAutoUpdateState: { upsert: vi.fn() },
  },
}));

vi.mock("@subboost/core/generator", () => ({
  generateClashYaml: mocks.generateClashYaml,
}));

vi.mock("@subboost/core/subscription/config-utils", () => ({
  buildGenerateOptionsFromConfig: mocks.buildGenerateOptionsFromConfig,
  getEffectiveTestOptions: mocks.getEffectiveTestOptions,
}));

vi.mock("@subboost/core/subscription/proxy-providers", () => ({
  buildProxyProvidersFromConfig: mocks.buildProxyProvidersFromConfig,
}));

vi.mock("@subboost/server-core/subscription", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@subboost/server-core/subscription")>();
  return {
    ...actual,
    refreshNodeSnapshot: mocks.refreshNodeSnapshot,
  };
});

vi.mock("./crypto", () => ({
  encryptJson: (value: unknown) => JSON.stringify(value),
  decryptJson: (value: string | null | undefined, fallback: unknown) => {
    if (!value) return fallback;
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  },
  decryptJsonObject: (value: string | null | undefined) => {
    if (!value) return {};
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  },
}));

vi.mock("./env", () => ({
  getAppUrl: mocks.getAppUrl,
}));

vi.mock("./prisma", () => ({
  prisma: mocks.prisma,
}));

vi.mock("./source-import", () => ({
  importSourceUrlDirect: mocks.importSourceUrlDirect,
  fetchSourceUserInfoHeadersDirect: mocks.fetchSourceUserInfoHeadersDirect,
}));

function node(name: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    type: "ss",
    server: "node.example.com",
    port: 443,
    cipher: "aes-128-gcm",
    password: "secret",
    ...extra,
  };
}

function config(overrides: Record<string, unknown> = {}) {
  return {
    sources: [
      {
        id: "source-1",
        type: "url",
        content: "https://example.com/sub",
        nodePrefix: "【VPS-DR】",
      },
      { id: "source-2", type: "url", content: "https://example.com/sub2", enabled: false },
      { id: "source-3", type: "yaml", content: "ss://example" },
    ],
    customProxyGroups: [
      {
        id: "group-1",
        name: "🚀 VPS",
        emoji: "🚀",
        enabled: true,
        groupType: "select",
        advanced: {
          sourceIds: ["source-1"],
          memberOrder: [{ kind: "node", name: "【VPS-DR】Node A" }],
        },
      },
    ],
    customRules: [{ id: "rule-1", type: "DOMAIN-SUFFIX", value: "example.com", target: "🚀 VPS" }],
    smartNodeMatchingEnabled: true,
    ...overrides,
  };
}

function row(overrides: Partial<SubscriptionRow> = {}): SubscriptionRow {
  return {
    id: "sub-1",
    ownerId: "owner-1",
    name: "Saved",
    token: "token-1",
    isPrimary: true,
    encryptedUrls: JSON.stringify(["https://example.com/sub"]),
    encryptedNodes: JSON.stringify([
      node("【VPS-DR】Node A", { _originName: "Node A", _sourceIds: ["source-1"] }),
      node("Node B", { server: "other.example.com", _originName: "Node B", _sourceIds: ["source-2"] }),
      node("Shared", { server: "shared.example.com", _originName: "Shared", _sourceIds: ["source-1", "source-2"] }),
    ]),
    encryptedConfig: JSON.stringify(config()),
    encryptedSubscriptionInfo: JSON.stringify({ upload: 2048, total: 4096 }),
    autoUpdateInterval: null,
    cacheExpiresAt: new Date("2026-06-01T01:00:00.000Z"),
    lastAccessedAt: new Date("2026-06-01T02:00:00.000Z"),
    lastUpdatedAt: new Date("2026-06-01T03:00:00.000Z"),
    createdAt: new Date("2026-06-01T00:00:00.000Z"),
    updatedAt: new Date("2026-06-01T04:00:00.000Z"),
    autoUpdateState: null,
    ...overrides,
  };
}

function persistedConfig(): Record<string, unknown> {
  const call = mocks.prisma.subscription.updateMany.mock.calls.at(-1);
  expect(call).toBeDefined();
  const data = call?.[0]?.data as { encryptedConfig?: string };
  expect(typeof data?.encryptedConfig).toBe("string");
  return JSON.parse(data?.encryptedConfig as string) as Record<string, unknown>;
}

function persistedNodes(): Array<Record<string, unknown>> {
  const call = mocks.prisma.subscription.updateMany.mock.calls.at(-1);
  const data = call?.[0]?.data as { encryptedNodes?: string };
  expect(typeof data?.encryptedNodes).toBe("string");
  return JSON.parse(data?.encryptedNodes as string) as Array<Record<string, unknown>>;
}

describe("local subscription maintenance service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAppUrl.mockReturnValue("http://127.0.0.1:3001");
    mocks.prisma.subscription.findFirst.mockResolvedValue(row());
    mocks.prisma.subscription.updateMany.mockResolvedValue({ count: 1 });
    mocks.prisma.subscriptionAutoUpdateState.upsert.mockResolvedValue({});
    mocks.importSourceUrlDirect.mockResolvedValue({
      ok: true,
      parsedNodes: [node("Node A")],
      parseErrors: [],
      headers: { "subscription-userinfo": "upload=1; total=2048" },
      responseStatus: 200,
    });
    mocks.fetchSourceUserInfoHeadersDirect.mockResolvedValue(undefined);
  });

  describe("patchSubscriptionSource", () => {
    it("updates only the patched fields", async () => {
      const updated = await patchSubscriptionSource("owner-1", "sub-1", "source-1", {
        nodePrefix: "【VPS-DR-NEW】",
      });
      expect(updated?.nodePrefix).toBe("【VPS-DR-NEW】");
      expect(updated?.tag).toBeUndefined();
      const saved = persistedConfig();
      const sources = saved.sources as Array<Record<string, unknown>>;
      expect(sources.find((source) => source.id === "source-1")?.nodePrefix).toBe("【VPS-DR-NEW】");
      expect(sources.find((source) => source.id === "source-2")).toMatchObject({ enabled: false });
    });

    it("clears a field with null and rejects unknown fields", async () => {
      const updated = await patchSubscriptionSource("owner-1", "sub-1", "source-1", { tag: null });
      expect(updated?.tag).toBeUndefined();
      await expect(
        patchSubscriptionSource("owner-1", "sub-1", "source-1", { nope: true }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it("returns null for a missing subscription or source, and 409 on concurrent change", async () => {
      mocks.prisma.subscription.findFirst.mockResolvedValueOnce(null);
      await expect(patchSubscriptionSource("owner-1", "missing", "source-1", { tag: "x" })).resolves.toBeNull();
      await expect(patchSubscriptionSource("owner-1", "sub-1", "missing", { tag: "x" })).resolves.toBeNull();
      mocks.prisma.subscription.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(
        patchSubscriptionSource("owner-1", "sub-1", "source-1", { tag: "x" }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("reads a source back", async () => {
      const source = await getSubscriptionSource("owner-1", "sub-1", "source-2");
      expect(source?.id).toBe("source-2");
      expect(source?.enabled).toBe(false);
      await expect(getSubscriptionSource("owner-1", "sub-1", "missing")).resolves.toBeNull();
    });
  });

  describe("refreshSubscriptionSource", () => {
    it("refreshes one source and keeps the other sources' nodes intact", async () => {
      mocks.importSourceUrlDirect.mockResolvedValueOnce({
        ok: true,
        parsedNodes: [node("Node A"), node("Node C", { server: "new.example.com" })],
        parseErrors: [],
        headers: {},
        responseStatus: 200,
      });
      const result = await refreshSubscriptionSource("owner-1", "sub-1", "source-1");
      expect(result?.ok).toBe(true);
      if (!result?.ok) return;
      expect(result.nodeCount).toBe(2);
      expect(result.previousNodeCount).toBe(2);
      const savedNodes = persistedNodes();
      const names = savedNodes.map((item) => item.name);
      expect(names).toContain("Node B");
      expect(names).toContain("【VPS-DR】Node C");
      // Shared 不在新抓到的节点里：按全量刷新同样的合并语义，它从该源脱离，
      // 但因为还属于 source-2，节点本身保留。
      const shared = savedNodes.find((item) => item.name === "Shared");
      expect(shared?.["_sourceIds"]).toEqual(["source-2"]);
      const saved = persistedConfig();
      const sources = saved.sources as Array<Record<string, unknown>>;
      const source = sources.find((item) => item.id === "source-1");
      expect((source?.lastFetch as Record<string, unknown>)?.status).toBe("healthy");
      expect(source?.lastParsedNodePrefix).toBe("【VPS-DR】");
    });

    it("renames nodes when the prefix changed and rewrites custom group member refs", async () => {
      mocks.prisma.subscription.findFirst.mockResolvedValueOnce(
        row({
          encryptedConfig: JSON.stringify(
            config({
              sources: [
                {
                  id: "source-1",
                  type: "url",
                  content: "https://example.com/sub",
                  nodePrefix: "【NEW】",
                  lastParsedNodePrefix: "【VPS-DR】",
                },
                { id: "source-2", type: "url", content: "https://example.com/sub2", enabled: false },
              ],
            }),
          ),
        }),
      );
      const result = await refreshSubscriptionSource("owner-1", "sub-1", "source-1");
      expect(result?.ok).toBe(true);
      if (!result?.ok) return;
      expect(result.renamed).toContainEqual({ from: "【VPS-DR】Node A", to: "【NEW】Node A" });
      const saved = persistedConfig();
      const groups = saved.customProxyGroups as Array<Record<string, unknown>>;
      const advanced = groups[0].advanced as Record<string, unknown>;
      expect(advanced.memberOrder).toEqual([{ kind: "node", name: "【NEW】Node A" }]);
    });

    it("rejects disabled, yaml and missing sources without fetching", async () => {
      await expect(refreshSubscriptionSource("owner-1", "sub-1", "source-2")).resolves.toMatchObject({
        ok: false,
        code: "SOURCE_NOT_REFRESHABLE",
      });
      await expect(refreshSubscriptionSource("owner-1", "sub-1", "source-3")).resolves.toMatchObject({
        ok: false,
        code: "SOURCE_NOT_REFRESHABLE",
      });
      await expect(refreshSubscriptionSource("owner-1", "sub-1", "missing")).resolves.toBeNull();
      expect(mocks.importSourceUrlDirect).not.toHaveBeenCalled();
    });

    it("persists only the failure health record when the fetch fails", async () => {
      mocks.importSourceUrlDirect.mockResolvedValueOnce({
        ok: false,
        nodes: [],
        responseStatus: 502,
        error: "Bad gateway",
        errorInfo: { category: "network", message: "Bad gateway" },
      });
      const result = await refreshSubscriptionSource("owner-1", "sub-1", "source-1");
      expect(result).toMatchObject({ ok: false, code: "SOURCE_REFRESH_FAILED", status: 502 });
      const call = mocks.prisma.subscription.updateMany.mock.calls.at(-1);
      const data = call?.[0]?.data as Record<string, unknown>;
      expect(data).not.toHaveProperty("encryptedNodes");
      const saved = persistedConfig();
      const sources = saved.sources as Array<Record<string, unknown>>;
      expect((sources.find((item) => item.id === "source-1")?.lastFetch as Record<string, unknown>)?.status).toBe(
        "failed",
      );
    });
  });

  describe("patchSubscriptionGroup", () => {
    it("updates advanced sourceIds and rejects unknown sources", async () => {
      const updated = await patchSubscriptionGroup("owner-1", "sub-1", "group-1", {
        advanced: { sourceIds: ["source-2"] },
      });
      expect((updated?.advanced as Record<string, unknown>)?.sourceIds).toEqual(["source-2"]);
      await expect(
        patchSubscriptionGroup("owner-1", "sub-1", "group-1", { advanced: { sourceIds: ["missing"] } }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        patchSubscriptionGroup("owner-1", "sub-1", "group-1", { advanced: { includeRegex: "(" } }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it("renames a group and rewrites string rule targets", async () => {
      const updated = await patchSubscriptionGroup("owner-1", "sub-1", "group-1", { name: "🚀 VPS 新" });
      expect(updated?.name).toBe("🚀 VPS 新");
      const saved = persistedConfig();
      expect((saved.customRules as Array<Record<string, unknown>>)[0].target).toBe("🚀 VPS 新");
    });

    it("returns null for a missing group", async () => {
      await expect(patchSubscriptionGroup("owner-1", "sub-1", "missing", { name: "x" })).resolves.toBeNull();
      await expect(getSubscriptionGroup("owner-1", "sub-1", "missing")).resolves.toBeNull();
    });
  });

  describe("renameSubscriptionNodes", () => {
    it("renames nodes and rewrites custom group member refs", async () => {
      const result = await renameSubscriptionNodes("owner-1", "sub-1", {
        renames: [{ from: "【VPS-DR】Node A", to: "Node A 改名" }],
      });
      expect(result?.renamed).toEqual([{ from: "【VPS-DR】Node A", to: "Node A 改名" }]);
      const savedNodes = persistedNodes();
      expect(savedNodes.map((item) => item.name)).toContain("Node A 改名");
      const saved = persistedConfig();
      const groups = saved.customProxyGroups as Array<Record<string, unknown>>;
      const advanced = groups[0].advanced as Record<string, unknown>;
      expect(advanced.memberOrder).toEqual([{ kind: "node", name: "Node A 改名" }]);
    });

    it("rejects unknown nodes, collisions and duplicates", async () => {
      await expect(
        renameSubscriptionNodes("owner-1", "sub-1", { renames: [{ from: "Nope", to: "X" }] }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        renameSubscriptionNodes("owner-1", "sub-1", { renames: [{ from: "Shared", to: "Node B" }] }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        renameSubscriptionNodes("owner-1", "sub-1", {
          renames: [
            { from: "Shared", to: "X" },
            { from: "Shared", to: "Y" },
          ],
        }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(renameSubscriptionNodes("owner-1", "sub-1", { renames: [] })).rejects.toMatchObject({
        status: 400,
      });
    });
  });

  describe("patchSubscriptionRules", () => {
    it("replaces custom rules and generates ids for rules without one", async () => {
      const rules = await patchSubscriptionRules("owner-1", "sub-1", {
        customRules: [{ type: "DOMAIN", value: "example.org", target: "DIRECT" }],
      });
      expect(rules?.customRules?.[0].id).toBeTruthy();
      const saved = persistedConfig();
      expect((saved.customRules as Array<Record<string, unknown>>)[0].value).toBe("example.org");
    });

    it("rejects invalid rules and rule sets", async () => {
      await expect(
        patchSubscriptionRules("owner-1", "sub-1", {
          customRules: [{ type: "NOPE", value: "x", target: "DIRECT" }],
        }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        patchSubscriptionRules("owner-1", "sub-1", {
          customRuleSets: [{ name: "no-id" }],
        }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(patchSubscriptionRules("owner-1", "sub-1", {})).rejects.toMatchObject({ status: 400 });
    });
  });

  describe("patchSubscriptionSettings", () => {
    it("sets and clears the auto-update interval", async () => {
      const enabled = await patchSubscriptionSettings("owner-1", "sub-1", { autoUpdateInterval: 86400 });
      expect(enabled?.autoUpdateInterval).toBe(86400);
      const call = mocks.prisma.subscription.updateMany.mock.calls.at(-1);
      expect((call?.[0]?.data as Record<string, unknown>).autoUpdateInterval).toBe(86400);
      const disabled = await patchSubscriptionSettings("owner-1", "sub-1", { autoUpdateInterval: null });
      expect(disabled?.autoUpdateInterval).toBeNull();
    });

    it("rejects intervals below the minimum and non-boolean flags", async () => {
      await expect(
        patchSubscriptionSettings("owner-1", "sub-1", { autoUpdateInterval: 100 }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        patchSubscriptionSettings("owner-1", "sub-1", { smartNodeMatchingEnabled: "yes" }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(patchSubscriptionSettings("owner-1", "sub-1", {})).rejects.toMatchObject({ status: 400 });
    });

    it("resets the auto-update failure state when enabling from null", async () => {
      await patchSubscriptionSettings("owner-1", "sub-1", { autoUpdateInterval: 43200 });
      expect(mocks.prisma.subscriptionAutoUpdateState.upsert).toHaveBeenCalled();
    });
  });

  it("throws MaintenanceError with status and code", () => {
    const error = new MaintenanceError(400, "VALIDATION_ERROR", "bad");
    expect(error.status).toBe(400);
    expect(error.code).toBe("VALIDATION_ERROR");
  });
});
