-- ETag 支持：记录已生成 YAML 的内容哈希，用于条件请求（If-None-Match）返回 304。
-- 历史行为 NULL，读取时不发 ETag，仅返回 200；下一次重新生成时补齐。
ALTER TABLE "SubscriptionYamlCache" ADD COLUMN "contentHash" TEXT;
