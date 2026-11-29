import { createHash } from "node:crypto";
import { env } from "cloudflare:workers";
import { apiError } from "../src/lib/http";

type Statement = { bind(...values: unknown[]): Statement; first<T>(): Promise<T | null>; run(): Promise<unknown> };
type BucketRow = { count: number; resetAt: number };
type BatchResult = { results?: BucketRow[] };
type D1Database = {
  prepare(sql: string): Statement;
  batch?(statements: Statement[]): Promise<BatchResult[]>;
};
const db = (env as unknown as { DB: D1Database }).DB;

export type LocalRateLimitResult = { allowed: boolean; retryAfterSeconds: number };
export type LocalRateLimitCheck = { scope: string; key: string; limit: number; windowMs: number; now?: number };

function bucketStatement(scope: string, key: string, windowMs: number, now: number): Statement {
  return db.prepare(`
    INSERT INTO "RateLimitBucket" ("key", "count", "resetAt") VALUES (?, 1, ?)
    ON CONFLICT("key") DO UPDATE SET
      "count" = CASE WHEN "resetAt" <= ? THEN 1 ELSE "count" + 1 END,
      "resetAt" = CASE WHEN "resetAt" <= ? THEN ? ELSE "resetAt" END
    RETURNING "count", "resetAt"
  `).bind(`${scope}:${key}`, now + windowMs, now, now, now + windowMs);
}

function toResult(row: BucketRow, limit: number, now: number): LocalRateLimitResult {
  return row.count <= limit
    ? { allowed: true, retryAfterSeconds: 0 }
    : { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((row.resetAt - now) / 1000)) };
}

export function hashLocalRateLimitKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export async function consumeLocalRateLimit(scope: string, key: string, options: { limit: number; windowMs: number; now?: number }): Promise<LocalRateLimitResult> {
  const now = options.now ?? Date.now();
  const limit = Math.max(1, Math.floor(options.limit));
  const windowMs = Math.max(1000, Math.floor(options.windowMs));
  const result = await bucketStatement(scope, key, windowMs, now).first<BucketRow>();
  if (!result) throw new Error("Rate limit state unavailable");
  return toResult(result, limit, now);
}

/**
 * 一次 D1 batch 完成多个窗口的计数，订阅热路径只付一次往返。
 * 某条语句没有返回行时（例如 D1 版本不支持批内 RETURNING）回退为串行，保持原语义。
 */
export async function consumeLocalRateLimits(checks: LocalRateLimitCheck[]): Promise<LocalRateLimitResult[]> {
  if (checks.length === 0) return [];
  if (checks.length === 1) {
    const [check] = checks;
    return [await consumeLocalRateLimit(check.scope, check.key, check)];
  }
  const now = checks[0].now ?? Date.now();
  const normalized = checks.map((check) => ({
    ...check,
    limit: Math.max(1, Math.floor(check.limit)),
    windowMs: Math.max(1000, Math.floor(check.windowMs)),
  }));
  if (typeof db.batch === "function") {
    let rows: BatchResult[];
    try {
      const statements = normalized.map((check) => bucketStatement(check.scope, check.key, check.windowMs, now));
      rows = await db.batch(statements);
    } catch {
      // batch 事务失败会整体回滚，串行重试不会重复计数。
      return Promise.all(normalized.map((check) => consumeLocalRateLimit(check.scope, check.key, check)));
    }
    if (rows.length !== normalized.length || !rows.every((row) => row.results?.length)) {
      // 事务已提交，不能再重试计数（会重复累加）；用只读查询取回当前值。
      return Promise.all(normalized.map(async (check) => {
        const row = await db.prepare(`SELECT "count", "resetAt" FROM "RateLimitBucket" WHERE "key" = ?`)
          .bind(`${check.scope}:${check.key}`).first<BucketRow>();
        if (!row) throw new Error("Rate limit state unavailable");
        return toResult(row, check.limit, now);
      }));
    }
    return normalized.map((check, index) => {
      const row = rows[index].results?.[0];
      if (!row) throw new Error("Rate limit state unavailable");
      return toResult(row, check.limit, now);
    });
  }
  return Promise.all(normalized.map((check) => consumeLocalRateLimit(check.scope, check.key, check)));
}

export function getTrustedClientRateLimitKey(request: Request): string | null {
  const ip = request.headers.get("cf-connecting-ip")?.trim();
  return ip ? hashLocalRateLimitKey(ip) : null;
}

export async function resetLocalRateLimit(scope: string, key: string): Promise<void> {
  await db.prepare(`DELETE FROM "RateLimitBucket" WHERE "key" = ?`).bind(`${scope}:${key}`).run();
}

export function localRateLimitResponse(message: string, retryAfterSeconds: number): Response {
  const response = apiError(message, "RATE_LIMITED", 429);
  response.headers.set("Retry-After", String(Math.max(1, retryAfterSeconds)));
  return response;
}
