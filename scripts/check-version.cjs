#!/usr/bin/env node
"use strict";

// 校验各 workspace 包版本与根 package.json 一致（单一版本真相源）。
// 用法：
//   node scripts/check-version.cjs            # 只检查，不一致退出码 1
//   node scripts/check-version.cjs --set      # 把不一致的包版本改成根版本
//   node scripts/check-version.cjs --set --dry-run  # 只打印将要做的修改

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));

const rootPkg = readJson("package.json");
const expected = rootPkg.version;

const packagesDir = path.join(root, "packages");
const targets = ["local/package.json"];
for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const rel = `packages/${entry.name}/package.json`;
  if (fs.existsSync(path.join(root, rel))) targets.push(rel);
}

const setMode = process.argv.includes("--set");
const dryRun = process.argv.includes("--dry-run");
let mismatches = 0;

for (const rel of targets) {
  const abs = path.join(root, rel);
  const pkg = JSON.parse(fs.readFileSync(abs, "utf8"));
  if (pkg.version === expected) {
    console.log(`✓ ${rel}: ${pkg.version}`);
    continue;
  }
  if (setMode) {
    pkg.version = expected;
    if (!dryRun) fs.writeFileSync(abs, `${JSON.stringify(pkg, null, 2)}\n`);
    console.log(`${dryRun ? "[dry-run] 将设置" : "已设置"} ${rel} -> ${expected}`);
    continue;
  }
  console.error(`✗ ${rel}: ${pkg.version} != ${expected}（根 package.json）`);
  mismatches += 1;
}

if (mismatches > 0) {
  console.error(`\n版本不一致（${mismatches} 个）。运行 \`node scripts/check-version.cjs --set\` 统一到 ${expected}。`);
  process.exit(1);
}

console.log(`\n版本一致：${expected}`);
