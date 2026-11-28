import { env } from "cloudflare:workers";
import type { GeneratedSubscriptionYaml } from "../src/lib/subscription-service";

type Row = Record<string, unknown>;
type Statement = {
  bind(...values: unknown[]): Statement;
  first<T = Row>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
};
type D1Database = { prepare(sql: string): Statement };
type Queue = { send(body: unknown): Promise<void> };
const bindings = env as unknown as { DB: D1Database; YAML_QUEUE: Queue };

/** 内容哈希：SHA-256 取前 16 字节（32 位十六进制），用于 ETag。 */
async function hashYamlContent(yaml: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(yaml));
  return Array.from(new Uint8Array(digest).slice(0, 16))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

type SubscriptionVersion = { id: string; updatedAt: string };
type CachedYaml = {
  sourceUpdatedAt: string;
  status: string;
  yaml: string | null;
  name: string | null;
  subscriptionInfo: string | null;
  cacheExpirySeconds: number | null;
  autoUpdateIntervalSeconds: number | null;
  isAdmin: number | null;
  failureCount: number;
  nextRetryAt: string | null;
  contentHash: string | null;
};

async function subscriptionByToken(token: string): Promise<SubscriptionVersion | null> {
  return bindings.DB.prepare(`SELECT "id", "updatedAt" FROM "Subscription" WHERE "token" = ?`).bind(token).first<SubscriptionVersion>();
}

async function claimGeneration(subscription: SubscriptionVersion): Promise<boolean> {
  const now = new Date();
  const retryBefore = new Date(now.getTime() - 60_000).toISOString();
  const result = await bindings.DB.prepare(`
    INSERT INTO "SubscriptionYamlCache" ("subscriptionId", "sourceUpdatedAt", "status", "enqueuedAt", "failureCount")
    VALUES (?, ?, 'pending', ?, 0)
    ON CONFLICT("subscriptionId") DO UPDATE SET
      "sourceUpdatedAt" = excluded."sourceUpdatedAt",
      "status" = 'pending',
      "enqueuedAt" = excluded."enqueuedAt",
      "failureCount" = CASE WHEN "SubscriptionYamlCache"."sourceUpdatedAt" <> excluded."sourceUpdatedAt" THEN 0 ELSE "SubscriptionYamlCache"."failureCount" END,
      "nextRetryAt" = NULL,
      "lastError" = NULL
    WHERE "SubscriptionYamlCache"."sourceUpdatedAt" <> excluded."sourceUpdatedAt"
       OR ("SubscriptionYamlCache"."status" = 'pending' AND "SubscriptionYamlCache"."enqueuedAt" < ?)
       OR ("SubscriptionYamlCache"."status" = 'error' AND "SubscriptionYamlCache"."nextRetryAt" <= ?)
       OR ("SubscriptionYamlCache"."status" = 'ready' AND "SubscriptionYamlCache"."yaml" IS NULL)
  `).bind(subscription.id, subscription.updatedAt, now.toISOString(), retryBefore, now.toISOString()).run();
  return result.meta.changes === 1;
}

function readyResult(cached: CachedYaml, stale: boolean): GeneratedSubscriptionYaml | null {
  if (!cached.yaml || !cached.name) return null;
  return {
    yaml: cached.yaml,
    name: cached.name,
    subscriptionInfo: JSON.parse(cached.subscriptionInfo || "{}"),
    cacheExpirySeconds: cached.cacheExpirySeconds ?? 3600,
    autoUpdateIntervalSeconds: cached.autoUpdateIntervalSeconds,
    isAdmin: Boolean(cached.isAdmin),
    stale,
    contentHash: cached.contentHash ?? null,
  };
}

async function recordGenerationFailure(subscriptionId: string, sourceUpdatedAt: string, error: unknown): Promise<void> {
  const row = await bindings.DB.prepare(`SELECT "failureCount" FROM "SubscriptionYamlCache" WHERE "subscriptionId" = ? AND "sourceUpdatedAt" = ?`)
    .bind(subscriptionId, sourceUpdatedAt).first<{ failureCount: number }>();
  if (!row) return;
  const nextCount = Math.min(20, row.failureCount + 1);
  const retrySeconds = Math.min(3600, 60 * 2 ** Math.min(6, nextCount - 1));
  const safeMessage = error instanceof Error ? error.name.slice(0, 80) : "YAML generation failed";
  await bindings.DB.prepare(`
    UPDATE "SubscriptionYamlCache" SET "status" = 'error', "failureCount" = ?, "nextRetryAt" = ?, "lastError" = ?
    WHERE "subscriptionId" = ? AND "sourceUpdatedAt" = ?
  `).bind(nextCount, new Date(Date.now() + retrySeconds * 1000).toISOString(), safeMessage, subscriptionId, sourceUpdatedAt).run();
}

type DeliveryRow = {
  id: string;
  currentUpdatedAt: string;
  sourceUpdatedAt: string | null;
  status: string | null;
  yaml: string | null;
  name: string | null;
  subscriptionInfo: string | null;
  cacheExpirySeconds: number | null;
  autoUpdateIntervalSeconds: number | null;
  isAdmin: number | null;
  failureCount: number | null;
  nextRetryAt: string | null;
  contentHash: string | null;
};

export async function getSubscriptionYamlForDelivery(token: string): Promise<GeneratedSubscriptionYaml | "pending" | null> {
  // 一次 LEFT JOIN 拿到订阅版本与缓存行，省掉串行的第二次 D1 查询。
  const row = await bindings.DB.prepare(`
    SELECT
      s."id" AS "id",
      s."updatedAt" AS "currentUpdatedAt",
      c."sourceUpdatedAt" AS "sourceUpdatedAt",
      c."status" AS "status",
      c."yaml" AS "yaml",
      c."name" AS "name",
      c."subscriptionInfo" AS "subscriptionInfo",
      c."cacheExpirySeconds" AS "cacheExpirySeconds",
      c."autoUpdateIntervalSeconds" AS "autoUpdateIntervalSeconds",
      c."isAdmin" AS "isAdmin",
      c."failureCount" AS "failureCount",
      c."nextRetryAt" AS "nextRetryAt",
      c."contentHash" AS "contentHash"
    FROM "Subscription" s
    LEFT JOIN "SubscriptionYamlCache" c ON c."subscriptionId" = s."id"
    WHERE s."token" = ?
  `).bind(token).first<DeliveryRow>();
  if (!row) return null;
  const subscription: SubscriptionVersion = { id: row.id, updatedAt: row.currentUpdatedAt };
  const cached: CachedYaml | null =
    row.status === null
      ? null
      : {
          sourceUpdatedAt: row.sourceUpdatedAt ?? "",
          status: row.status,
          yaml: row.yaml,
          name: row.name,
          subscriptionInfo: row.subscriptionInfo,
          cacheExpirySeconds: row.cacheExpirySeconds,
          autoUpdateIntervalSeconds: row.autoUpdateIntervalSeconds,
          isAdmin: row.isAdmin,
          failureCount: row.failureCount ?? 0,
          nextRetryAt: row.nextRetryAt,
          contentHash: row.contentHash,
        };
  if (cached?.sourceUpdatedAt === subscription.updatedAt && cached.status === "ready") return readyResult(cached, false);
  if (cached?.sourceUpdatedAt === subscription.updatedAt && cached.status === "empty") return null;
  try { await enqueueVersion(subscription, token); } catch { /* failure and retry time were saved by enqueueVersion */ }
  if (cached) return readyResult(cached, true) ?? "pending";
  return "pending";
}

export async function getYamlGenerationFailure(token: string): Promise<{ retryAfterSeconds: number } | null> {
  const row = await bindings.DB.prepare(`
    SELECT c."nextRetryAt" FROM "SubscriptionYamlCache" c
    JOIN "Subscription" s ON s."id" = c."subscriptionId"
    WHERE s."token" = ? AND c."status" = 'error' AND c."sourceUpdatedAt" = s."updatedAt"
  `).bind(token).first<{ nextRetryAt: string | null }>();
  if (!row) return null;
  return { retryAfterSeconds: Math.max(1, Math.min(3600, Math.ceil((Date.parse(row.nextRetryAt || "") - Date.now()) / 1000) || 60)) };
}

async function enqueueVersion(subscription: SubscriptionVersion, token: string): Promise<void> {
  if (await claimGeneration(subscription)) {
    try {
      await bindings.YAML_QUEUE.send({ subscriptionId: subscription.id, token, sourceUpdatedAt: subscription.updatedAt });
    } catch (error) {
      await recordGenerationFailure(subscription.id, subscription.updatedAt, error);
      throw error;
    }
  }
}

export async function enqueueSubscriptionYaml(token: string): Promise<void> {
  const subscription = await subscriptionByToken(token);
  if (subscription) await enqueueVersion(subscription, token);
}

export async function processYamlGenerationMessage(message: unknown): Promise<void> {
  if (!message || typeof message !== "object") return;
  const job = message as Row;
  if (typeof job.subscriptionId !== "string" || typeof job.token !== "string" || typeof job.sourceUpdatedAt !== "string") return;
  const before = await subscriptionByToken(job.token);
  if (!before || before.id !== job.subscriptionId || before.updatedAt !== job.sourceUpdatedAt) return;
  try {
    const { generateSubscriptionYaml } = await import("../src/lib/subscription-service");
    const generated = await generateSubscriptionYaml(job.token, false);
    const after = await subscriptionByToken(job.token);
    if (!after || after.updatedAt !== before.updatedAt) return;
    if (!generated) {
      await bindings.DB.prepare(`UPDATE "SubscriptionYamlCache" SET "status" = 'empty', "yaml" = NULL, "lastError" = NULL, "contentHash" = NULL WHERE "subscriptionId" = ? AND "sourceUpdatedAt" = ?`)
        .bind(before.id, before.updatedAt).run();
      return;
    }
    if (new TextEncoder().encode(generated.yaml).byteLength > 1_000_000) {
      throw new Error("Generated YAML exceeds personal D1 cache limit");
    }
    const contentHash = await hashYamlContent(generated.yaml);
    await bindings.DB.prepare(`
      UPDATE "SubscriptionYamlCache" SET
        "status" = 'ready', "yaml" = ?, "name" = ?, "subscriptionInfo" = ?,
        "cacheExpirySeconds" = ?, "autoUpdateIntervalSeconds" = ?, "isAdmin" = ?, "lastError" = NULL, "nextRetryAt" = NULL,
        "contentHash" = ?
      WHERE "subscriptionId" = ? AND "sourceUpdatedAt" = ?
    `).bind(
      generated.yaml, generated.name, JSON.stringify(generated.subscriptionInfo),
      generated.cacheExpirySeconds, generated.autoUpdateIntervalSeconds, Number(generated.isAdmin),
      contentHash,
      before.id, before.updatedAt,
    ).run();
  } catch (error) {
    await recordGenerationFailure(before.id, before.updatedAt, error);
    throw error;
  }
}
