#!/usr/bin/env node
"use strict";

// 一键构建并部署到 Cloudflare Workers。
//   npm run deploy           # 构建 + 合并配置 + wrangler deploy
//   npm run deploy:dry       # 只构建并打印合并后的配置，不部署
//   node scripts/deploy-worker.cjs --no-build   # 跳过构建，直接用 dist 产物
//
// 前提：local/wrangler.production.jsonc 存在（含真实 D1 id / 域名，已 gitignore）。
// 注意：本机如需代理访问 Cloudflare，请在运行时自行清除 HTTPS_PROXY/HTTP_PROXY。

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const {
  LOCAL_DIR,
  PRODUCTION_CONFIG,
  DIST_CONFIG,
  readJson,
  buildDeployConfig,
  summarize,
} = require("./lib/deploy-config.cjs");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const skipBuild = args.includes("--no-build");
const wranglerJs = path.join(LOCAL_DIR, "..", "node_modules", "wrangler", "bin", "wrangler.js");

function run(command, commandArgs) {
  console.log(`\n$ ${command} ${commandArgs.join(" ")}`);
  execFileSync(command, commandArgs, { cwd: LOCAL_DIR, stdio: "inherit" });
}

function main() {
  if (!fs.existsSync(PRODUCTION_CONFIG)) {
    console.error(`缺少 ${PRODUCTION_CONFIG}`);
    console.error("该文件含真实 D1 / 域名配置，被 local/.gitignore 忽略；请先创建它。");
    process.exit(1);
  }
  if (!fs.existsSync(wranglerJs)) {
    console.error(`找不到 wrangler：${wranglerJs}（先在仓库根执行 npm install）`);
    process.exit(1);
  }

  if (!skipBuild) {
    run("npm", ["run", "build:vinext"]);
  }
  if (!fs.existsSync(DIST_CONFIG)) {
    console.error(`构建产物不存在：${DIST_CONFIG}`);
    process.exit(1);
  }

  const base = readJson(DIST_CONFIG);
  const production = readJson(PRODUCTION_CONFIG);
  const merged = buildDeployConfig({ base, production });
  fs.writeFileSync(DIST_CONFIG, JSON.stringify(merged));

  console.log("\n合并后的部署配置：\n  " + summarize(merged));
  if (dryRun) {
    console.log("\n[dry-run] 不执行 wrangler deploy。");
    return;
  }

  run(process.execPath, [wranglerJs, "deploy", "--config", DIST_CONFIG]);
}

main();
