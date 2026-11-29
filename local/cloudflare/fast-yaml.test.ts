import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSubscriptionYamlForDelivery: vi.fn(),
  getYamlGenerationFailure: vi.fn(),
  consumeLocalRateLimits: vi.fn(),
}));

vi.mock("./yaml-delivery", () => mocks);
vi.mock("./rate-limit", () => ({
  consumeLocalRateLimits: mocks.consumeLocalRateLimits,
  getTrustedClientRateLimitKey: () => "203.0.113.7",
  hashLocalRateLimitKey: (token: string) => `hash:${token}`,
  localRateLimitResponse: (_message: string, retryAfterSeconds: number) =>
    new Response(null, { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } }),
}));

import { fastYaml } from "./fast-yaml";

const TOKEN = "sub-token";
const ENDPOINT = "https://proxy.example.com/api/subscriptions/sub-token/config.yaml";

function readyYaml(overrides: Record<string, unknown> = {}) {
  return {
    yaml: "proxies: []\nproxy-groups: []\n",
    name: "demo",
    subscriptionInfo: {},
    cacheExpirySeconds: 3600,
    autoUpdateIntervalSeconds: null,
    isAdmin: false,
    stale: false,
    contentHash: "0123456789abcdef0123456789abcdef",
    ...overrides,
  };
}

function request(headers: Record<string, string> = {}, url = ENDPOINT): Request {
  return new Request(url, { headers });
}

describe("fastYaml ETag handling", () => {
  beforeEach(() => {
    mocks.getSubscriptionYamlForDelivery.mockReset();
    mocks.getYamlGenerationFailure.mockReset();
    mocks.consumeLocalRateLimits.mockReset();
    mocks.consumeLocalRateLimits.mockResolvedValue([
      { allowed: true, retryAfterSeconds: 0 },
      { allowed: true, retryAfterSeconds: 0 },
    ]);
  });

  it("counts both rate-limit windows in a single batch call", async () => {
    mocks.getSubscriptionYamlForDelivery.mockResolvedValue(readyYaml());

    await fastYaml(request(), TOKEN);

    expect(mocks.consumeLocalRateLimits).toHaveBeenCalledTimes(1);
    expect(mocks.consumeLocalRateLimits).toHaveBeenCalledWith([
      expect.objectContaining({ scope: "subscription-yaml-client" }),
      expect.objectContaining({ scope: "subscription-yaml-token", key: `hash:${TOKEN}` }),
    ]);
  });

  it("returns 429 with the blocking window's Retry-After", async () => {
    mocks.consumeLocalRateLimits.mockResolvedValue([
      { allowed: true, retryAfterSeconds: 0 },
      { allowed: false, retryAfterSeconds: 42 },
    ]);

    const response = await fastYaml(request(), TOKEN);

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
    expect(mocks.getSubscriptionYamlForDelivery).not.toHaveBeenCalled();
  });

  it("returns a weak ETag and a revalidating cache-control on a fresh response", async () => {
    mocks.getSubscriptionYamlForDelivery.mockResolvedValue(readyYaml());

    const response = await fastYaml(request(), TOKEN);

    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe('W/"0123456789abcdef0123456789abcdef"');
    expect(response.headers.get("cache-control")).toBe("private, max-age=0, must-revalidate");
    await expect(response.text()).resolves.toContain("proxies: []");
  });

  it("answers 304 with no body when If-None-Match matches the cached content hash", async () => {
    mocks.getSubscriptionYamlForDelivery.mockResolvedValue(readyYaml());

    const response = await fastYaml(request({ "if-none-match": 'W/"0123456789abcdef0123456789abcdef"' }), TOKEN);

    expect(response.status).toBe(304);
    expect(response.headers.get("etag")).toBe('W/"0123456789abcdef0123456789abcdef"');
    await expect(response.text()).resolves.toBe("");
  });

  it("accepts a bare hash, a comma list and the wildcard in If-None-Match", async () => {
    mocks.getSubscriptionYamlForDelivery.mockResolvedValue(readyYaml());

    for (const header of ['"0123456789abcdef0123456789abcdef"', 'W/"other", W/"0123456789abcdef0123456789abcdef"', "*"]) {
      const response = await fastYaml(request({ "if-none-match": header }), TOKEN);
      expect(response.status).toBe(304);
    }
  });

  it("returns 200 for a stale entry even when If-None-Match matches", async () => {
    mocks.getSubscriptionYamlForDelivery.mockResolvedValue(readyYaml({ stale: true }));

    const response = await fastYaml(request({ "if-none-match": 'W/"0123456789abcdef0123456789abcdef"' }), TOKEN);

    expect(response.status).toBe(200);
    expect(response.headers.get("x-subboost-stale")).toBe("1");
  });

  it("returns 200 when ?ts= bypasses the conditional request", async () => {
    mocks.getSubscriptionYamlForDelivery.mockResolvedValue(readyYaml());

    const response = await fastYaml(
      request({ "if-none-match": 'W/"0123456789abcdef0123456789abcdef"' }, `${ENDPOINT}?ts=1700000000`),
      TOKEN
    );

    expect(response.status).toBe(200);
  });

  it("omits the ETag when the cached row has no content hash yet", async () => {
    mocks.getSubscriptionYamlForDelivery.mockResolvedValue(readyYaml({ contentHash: null }));

    const response = await fastYaml(request({ "if-none-match": "*" }), TOKEN);

    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBeNull();
  });

  it("still reports pending and not-found states", async () => {
    mocks.getSubscriptionYamlForDelivery.mockResolvedValue("pending");
    mocks.getYamlGenerationFailure.mockResolvedValue(null);
    const pending = await fastYaml(request(), TOKEN);
    expect(pending.status).toBe(503);
    expect(pending.headers.get("retry-after")).toBe("3");

    mocks.getSubscriptionYamlForDelivery.mockResolvedValue(null);
    const missing = await fastYaml(request(), TOKEN);
    expect(missing.status).toBe(404);
  });
});