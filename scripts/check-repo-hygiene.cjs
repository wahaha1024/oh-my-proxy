#!/usr/bin/env node
"use strict";

// 仓库卫生检查：防止密钥、真实部署配置、临时脚本进入版本库。
// 依赖 git ls-files，请在仓库根目录运行。

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");

let tracked;
try {
  tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root })
    .toString()
    .split("\0")
    .filter(Boolean);
} catch (error) {
  console.error("无法执行 git ls-files（是否在 git 仓库内？）", error.message);
  process.exit(1);
}

const failures = [];

// 1) 禁止被跟踪的敏感/真实配置（这些含真实 D1 id、域名或密钥，必须在 .gitignore 中）。
const forbidden = [
  /^local\/\.production-secrets$/,
  /^local\/\.production-admin$/,
  /^local\/\.staging-secrets$/,
  /^local\/\.dev\.vars$/,
  /^local\/wrangler\.production\.jsonc$/,
  /^local\/wrangler\.staging\.jsonc$/,
  /\.pem$/,
];
for (const file of tracked) {
  if (forbidden.some((re) => re.test(file))) {
    failures.push(`敏感文件被跟踪：${file}（应从版本库移除并加入 .gitignore）`);
  }
}

// 2) 根目录不得跟踪临时脚本（*.sh / *.py 仅允许在 scripts/ 等子目录）。
for (const file of tracked) {
  if (!file.includes("/") && /\.(sh|py)$/.test(file)) {
    failures.push(`根目录临时脚本被跟踪：${file}（请移入 scripts/ 或加 .gitignore）`);
  }
}

// 3) 明文密钥扫描：只看被跟踪的配置类文本文件，忽略 .example。
const secretPattern =
  /\b(JWT_SECRET|AUTH_PEPPER|ENCRYPTION_KEY|GATE_KEY|CRON_SECRET|LOCAL_SETUP_TOKEN)\b["']?\s*[:=]\s*["']([^"']{24,})["']/;
const candidates = tracked.filter(
  (f) => /(^|\/)(\.env[^/]*|wrangler\.[^/]*\.jsonc?|.*\.toml)$/.test(f) && !/\.example$/.test(f)
);
for (const file of candidates) {
  const abs = path.join(root, file);
  if (!fs.existsSync(abs)) continue;
  const match = secretPattern.exec(fs.readFileSync(abs, "utf8"));
  if (match) failures.push(`疑似明文密钥：${file} 中的 ${match[1]}`);
}

if (failures.length > 0) {
  console.error("仓库卫生检查未通过：");
  for (const item of failures) console.error(`  ✗ ${item}`);
  process.exit(1);
}

console.log(`✓ 仓库卫生检查通过（扫描 ${tracked.length} 个被跟踪文件）`);
