import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getMaintenanceGroupResponse,
  getMaintenanceRulesResponse,
  getMaintenanceSettingsResponse,
  getMaintenanceSourceResponse,
  patchMaintenanceGroupResponse,
  patchMaintenanceRulesResponse,
  patchMaintenanceSettingsResponse,
  patchMaintenanceSourceResponse,
  refreshMaintenanceSourceResponse,
  renameMaintenanceNodesResponse,
} from "./subscription-maintenance-handlers";

const mocks = vi.hoisted(() => {
  class FakeMaintenanceError extends Error {
    readonly status: number;
    readonly code: string;

    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return {
  FakeMaintenanceError,
  apiError: vi.fn(),
  json: vi.fn(),
  jsonBodyError: vi.fn(),
  readJsonBody: vi.fn(),
  withCurrentAdmin: vi.fn(),
  getSubscription: vi.fn(),
  getSubscriptionSource: vi.fn(),
  patchSubscriptionSource: vi.fn(),
  refreshSubscriptionSource: vi.fn(),
  getSubscriptionGroup: vi.fn(),
  patchSubscriptionGroup: vi.fn(),
  renameSubscriptionNodes: vi.fn(),
  patchSubscriptionRules: vi.fn(),
  patchSubscriptionSettings: vi.fn(),
  };
});

vi.mock("@local/lib/api-auth", () => ({ withCurrentAdmin: mocks.withCurrentAdmin }));
vi.mock("@local/lib/http", () => ({
  apiError: mocks.apiError,
  json: mocks.json,
  jsonBodyError: mocks.jsonBodyError,
  LOCAL_JSON_BODY_LIMITS: { small: 64 * 1024 },
  readJsonBody: mocks.readJsonBody,
}));
vi.mock("@local/lib/subscription-service", () => ({
  getSubscription: mocks.getSubscription,
}));
vi.mock("./subscription-maintenance", () => ({
  MaintenanceError: mocks.FakeMaintenanceError,
  getSubscriptionSource: mocks.getSubscriptionSource,
  patchSubscriptionSource: mocks.patchSubscriptionSource,
  refreshSubscriptionSource: mocks.refreshSubscriptionSource,
  getSubscriptionGroup: mocks.getSubscriptionGroup,
  patchSubscriptionGroup: mocks.patchSubscriptionGroup,
  renameSubscriptionNodes: mocks.renameSubscriptionNodes,
  patchSubscriptionRules: mocks.patchSubscriptionRules,
  patchSubscriptionSettings: mocks.patchSubscriptionSettings,
}));

function patchRequest(body: unknown) {
  return new Request("http://localhost/api/subscriptions/sub-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("local subscription maintenance route handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.withCurrentAdmin.mockImplementation(async (handler: (admin: { id: string }) => unknown) =>
      handler({ id: "admin-1" }),
    );
    mocks.json.mockImplementation((body: unknown, status = 200) => ({ body, status }));
    mocks.apiError.mockImplementation((message: string, code: string, status: number) => ({ message, code, status }));
    mocks.jsonBodyError.mockImplementation(() => ({ message: "Invalid JSON body.", code: "BAD_REQUEST", status: 400 }));
    mocks.readJsonBody.mockResolvedValue({ ok: true, value: {} });
  });

  it("gets and patches a source", async () => {
    mocks.getSubscriptionSource.mockResolvedValueOnce({ id: "source-1" });
    await expect(getMaintenanceSourceResponse("sub-1", "source-1")).resolves.toEqual({
      body: { source: { id: "source-1" } },
      status: 200,
    });
    expect(mocks.getSubscriptionSource).toHaveBeenCalledWith("admin-1", "sub-1", "source-1");

    mocks.getSubscriptionSource.mockResolvedValueOnce(null);
    await expect(getMaintenanceSourceResponse("sub-1", "missing")).resolves.toEqual({
      message: "Source not found.",
      code: "NOT_FOUND",
      status: 404,
    });

    mocks.readJsonBody.mockResolvedValueOnce({ ok: true, value: { nodePrefix: "X" } });
    mocks.patchSubscriptionSource.mockResolvedValueOnce({ id: "source-1", nodePrefix: "X" });
    await expect(patchMaintenanceSourceResponse(patchRequest({ nodePrefix: "X" }), "sub-1", "source-1")).resolves.toEqual({
      body: { source: { id: "source-1", nodePrefix: "X" } },
      status: 200,
    });
    expect(mocks.patchSubscriptionSource).toHaveBeenCalledWith("admin-1", "sub-1", "source-1", { nodePrefix: "X" });
  });

  it("reports invalid JSON and maps maintenance errors for patches", async () => {
    mocks.readJsonBody.mockResolvedValueOnce({ ok: false, reason: "invalid_json" });
    await expect(patchMaintenanceSourceResponse(patchRequest({}), "sub-1", "source-1")).resolves.toEqual({
      message: "Invalid JSON body.",
      code: "BAD_REQUEST",
      status: 400,
    });

    mocks.readJsonBody.mockResolvedValueOnce({ ok: true, value: { tag: "x" } });
    mocks.patchSubscriptionSource.mockRejectedValueOnce(
      new mocks.FakeMaintenanceError(409, "CONFLICT", "changed"),
    );
    await expect(patchMaintenanceSourceResponse(patchRequest({ tag: "x" }), "sub-1", "source-1")).resolves.toEqual({
      message: "changed",
      code: "CONFLICT",
      status: 409,
    });

    mocks.readJsonBody.mockResolvedValueOnce({ ok: true, value: { tag: "x" } });
    mocks.patchSubscriptionSource.mockRejectedValueOnce(new Error("boom"));
    await expect(patchMaintenanceSourceResponse(patchRequest({ tag: "x" }), "sub-1", "source-1")).resolves.toEqual({
      message: "boom",
      code: "BAD_REQUEST",
      status: 400,
    });
  });

  it("refreshes one source and passes through failure statuses", async () => {
    mocks.refreshSubscriptionSource.mockResolvedValueOnce({
      ok: true,
      subscriptionId: "sub-1",
      nodeCount: 2,
      previousNodeCount: 1,
      renamed: [],
    });
    const ok = await refreshMaintenanceSourceResponse("sub-1", "source-1");
    expect(ok).toMatchObject({ status: 200 });

    mocks.refreshSubscriptionSource.mockResolvedValueOnce({
      ok: false,
      error: "Bad gateway",
      code: "SOURCE_REFRESH_FAILED",
      status: 502,
    });
    await expect(refreshMaintenanceSourceResponse("sub-1", "source-1")).resolves.toEqual({
      body: { ok: false, error: "Bad gateway", code: "SOURCE_REFRESH_FAILED", source: undefined },
      status: 502,
    });

    mocks.refreshSubscriptionSource.mockResolvedValueOnce(null);
    await expect(refreshMaintenanceSourceResponse("sub-1", "missing")).resolves.toEqual({
      message: "Source not found.",
      code: "NOT_FOUND",
      status: 404,
    });
  });

  it("gets and patches a proxy group", async () => {
    mocks.getSubscriptionGroup.mockResolvedValueOnce({ id: "group-1", name: "G" });
    await expect(getMaintenanceGroupResponse("sub-1", "group-1")).resolves.toEqual({
      body: { group: { id: "group-1", name: "G" } },
      status: 200,
    });
    mocks.getSubscriptionGroup.mockResolvedValueOnce(null);
    await expect(getMaintenanceGroupResponse("sub-1", "missing")).resolves.toEqual({
      message: "Proxy group not found.",
      code: "NOT_FOUND",
      status: 404,
    });

    mocks.readJsonBody.mockResolvedValueOnce({ ok: true, value: { enabled: false } });
    mocks.patchSubscriptionGroup.mockResolvedValueOnce({ id: "group-1", enabled: false });
    await expect(patchMaintenanceGroupResponse(patchRequest({ enabled: false }), "sub-1", "group-1")).resolves.toEqual({
      body: { group: { id: "group-1", enabled: false } },
      status: 200,
    });
  });

  it("renames nodes", async () => {
    mocks.readJsonBody.mockResolvedValueOnce({ ok: true, value: { renames: [{ from: "A", to: "B" }] } });
    mocks.renameSubscriptionNodes.mockResolvedValueOnce({ renamed: [{ from: "A", to: "B" }], nodeCount: 3 });
    await expect(renameMaintenanceNodesResponse(patchRequest({}), "sub-1")).resolves.toEqual({
      body: { renamed: [{ from: "A", to: "B" }], nodeCount: 3 },
      status: 200,
    });
    mocks.readJsonBody.mockResolvedValueOnce({ ok: true, value: { renames: [] } });
    mocks.renameSubscriptionNodes.mockResolvedValueOnce(null);
    await expect(renameMaintenanceNodesResponse(patchRequest({}), "sub-1")).resolves.toEqual({
      message: "Subscription not found.",
      code: "NOT_FOUND",
      status: 404,
    });
  });

  it("gets and patches rules from the subscription detail", async () => {
    mocks.getSubscription.mockResolvedValueOnce(null);
    await expect(getMaintenanceRulesResponse("sub-1")).resolves.toEqual({
      message: "Subscription not found.",
      code: "NOT_FOUND",
      status: 404,
    });

    mocks.getSubscription.mockResolvedValueOnce({
      config: {
        customRules: [{ id: "r1" }],
        customRuleSets: [],
        builtinRuleEdits: { x: { enabled: false } },
        enabledRules: ["r1"],
        ruleOrder: ["r1"],
      },
    });
    await expect(getMaintenanceRulesResponse("sub-1")).resolves.toEqual({
      body: {
        customRules: [{ id: "r1" }],
        customRuleSets: [],
        builtinRuleEdits: { x: { enabled: false } },
        enabledRules: ["r1"],
        ruleOrder: ["r1"],
      },
      status: 200,
    });

    mocks.readJsonBody.mockResolvedValueOnce({ ok: true, value: { enabledRules: ["r1"] } });
    mocks.patchSubscriptionRules.mockResolvedValueOnce({ enabledRules: ["r1"] });
    await expect(patchMaintenanceRulesResponse(patchRequest({}), "sub-1")).resolves.toEqual({
      body: { enabledRules: ["r1"] },
      status: 200,
    });
  });

  it("gets and patches settings from the subscription detail", async () => {
    mocks.getSubscription.mockResolvedValueOnce(null);
    await expect(getMaintenanceSettingsResponse("sub-1")).resolves.toEqual({
      message: "Subscription not found.",
      code: "NOT_FOUND",
      status: 404,
    });

    mocks.getSubscription.mockResolvedValueOnce({ autoUpdateInterval: 43200, config: {} });
    await expect(getMaintenanceSettingsResponse("sub-1")).resolves.toEqual({
      body: { autoUpdateInterval: 43200, smartNodeMatchingEnabled: true },
      status: 200,
    });

    mocks.readJsonBody.mockResolvedValueOnce({ ok: true, value: { autoUpdateInterval: null } });
    mocks.patchSubscriptionSettings.mockResolvedValueOnce({
      autoUpdateInterval: null,
      smartNodeMatchingEnabled: true,
    });
    await expect(patchMaintenanceSettingsResponse(patchRequest({}), "sub-1")).resolves.toEqual({
      body: { autoUpdateInterval: null, smartNodeMatchingEnabled: true },
      status: 200,
    });
  });
});
