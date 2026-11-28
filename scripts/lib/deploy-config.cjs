"use strict";

// 部署配置合并：把 local/wrangler.production.jsonc（真实 D1 id / 域名 / 队列，gitignore）
// 注入 vinext build 生成的 dist/server/wrangler.json。等价于此前手工 python 步骤。

const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const LOCAL_DIR = path.join(REPO_ROOT, "local");
const PRODUCTION_CONFIG = path.join(LOCAL_DIR, "wrangler.production.jsonc");
const DIST_CONFIG = path.join(LOCAL_DIR, "dist", "server", "wrangler.json");
const MIGRATIONS_DIR = "../../cloudflare/migrations";

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function buildDeployConfig({ base, production }) {
  const merged = { ...base };
  merged.name = production.name;
  merged.topLevelName = production.name;
  merged.compatibility_date = production.compatibility_date;
  merged.compatibility_flags = production.compatibility_flags;
  merged.triggers = production.triggers;
  merged.queues = production.queues;
  merged.routes = production.routes;
  merged.d1_databases = (production.d1_databases || []).map((db) => ({
    ...db,
    migrations_dir: MIGRATIONS_DIR,
  }));
  return merged;
}

function summarize(config) {
  const routes = (config.routes || []).map((r) => r.pattern).join(",");
  const d1 = (config.d1_databases || []).map((db) => `${db.binding}:${db.database_name}`).join(",");
  const crons = ((config.triggers || {}).crons || []).join(",");
  const queueProducers = ((config.queues || {}).producers || []).map((q) => q.queue).join(",");
  return [
    `name=${config.name}`,
    `main=${config.main}`,
    `compat=${config.compatibility_date} [${(config.compatibility_flags || []).join(",")}]`,
    `routes=${routes}`,
    `d1=${d1}`,
    `crons=${crons}`,
    `queues=${queueProducers}`,
  ].join("\n  ");
}

module.exports = {
  REPO_ROOT,
  LOCAL_DIR,
  PRODUCTION_CONFIG,
  DIST_CONFIG,
  readJson,
  buildDeployConfig,
  summarize,
};
