import { buildSubscriptionResponseHeaders } from "@subboost/server-core/subscription";
import { getSubscriptionYamlForDelivery, getYamlGenerationFailure } from "./yaml-delivery";
import { consumeLocalRateLimits, getTrustedClientRateLimitKey, hashLocalRateLimitKey, localRateLimitResponse, type LocalRateLimitCheck } from "./rate-limit";

function failure(message: string, code: string, status: number): Response {
  return new Response(JSON.stringify({ error: message, code }), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function fastYaml(request: Request, token: string): Promise<Response> {
  const clientKey = getTrustedClientRateLimitKey(request);
  const checks: LocalRateLimitCheck[] = [];
  if (clientKey) checks.push({ scope: "subscription-yaml-client", key: clientKey, limit: 600, windowMs: 60_000 });
  checks.push({ scope: "subscription-yaml-token", key: hashLocalRateLimitKey(token), limit: 120, windowMs: 60_000 });
  // 两个窗口合并成一次 D1 batch（失败时回退并行），热路径少一次主库往返。
  const limits = await consumeLocalRateLimits(checks);
  const blocked = limits.find((limit) => !limit.allowed);
  if (blocked) return localRateLimitResponse("Too many subscription requests. Try again later.", blocked.retryAfterSeconds);
  const result = await getSubscriptionYamlForDelivery(token);
  if (result === "pending") {
    const failed = await getYamlGenerationFailure(token);
    const response = failed
      ? failure("Subscription YAML generation failed and will retry automatically.", "GENERATION_FAILED", 503)
      : failure("Subscription YAML is being prepared. Retry shortly.", "PREPARING", 503);
    response.headers.set("Retry-After", String(failed?.retryAfterSeconds ?? 3));
    return response;
  }
  if (!result) return failure("Subscription YAML not found.", "NOT_FOUND", 404);
  const etag = result.contentHash ? `W/"${result.contentHash}"` : null;
  // 条件请求：内容哈希未变（非 stale、未强制刷新）时返回 304，省掉重复传输。
  if (etag && !result.stale && !new URL(request.url).searchParams.has("ts")) {
    const ifNoneMatch = request.headers.get("if-none-match");
    const target = etag.slice(2);
    const matched = Boolean(ifNoneMatch) && ifNoneMatch!.split(",").some((part) => {
      const value = part.trim();
      return value === "*" || (value.startsWith("W/") ? value.slice(2) : value) === target;
    });
    if (matched) {
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, "cache-control": "private, max-age=0, must-revalidate" },
      });
    }
  }
  const headers = new Headers(buildSubscriptionResponseHeaders(result.name, result.subscriptionInfo, {
    cacheControl: "private, max-age=0, must-revalidate",
    cacheExpirySeconds: result.cacheExpirySeconds,
    autoUpdateIntervalSeconds: result.autoUpdateIntervalSeconds,
    isAdmin: result.isAdmin,
    etag: etag ?? undefined,
  }));
  if (result.stale) headers.set("X-SubBoost-Stale", "1");
  return new Response(result.yaml, { headers });
}
