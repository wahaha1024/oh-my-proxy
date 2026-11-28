# AGENTS.md

Oh My Proxy（SubBoost Cloudflare 版）是一个自托管的 Clash/Mihomo 订阅转换与管理系统，运行在 Cloudflare Workers + D1 + Queues 上，单管理员。

## 常用命令

- `npm run dev` — 本地 Next 开发服务器（127.0.0.1:3001）
- `npm run local:typecheck` — TypeScript 类型检查（提交前必跑）
- `npm run lint` — ESLint + UI 一致性检查
- `npm run test:unit` — 项目单测（`packages/**`、`local/**`，应保持全绿）
- `npm run test:coverage` — 跑上游 `test/**` 回归套件并出覆盖率；该套件自带 5 个既存失败，不作为提交门禁
- `npm run check:version` — 校验各包版本与根 `package.json` 一致
- `npm run check:hygiene` — 仓库卫生检查（密钥 / 真实配置 / 临时脚本）
- `npm run deploy` — 构建 vinext 并部署到 Cloudflare
- `npm run deploy:dry` — 只构建并打印合并后的部署配置，不部署

## 约定

- 禁止 `as any`；修改导出符号前先用 LSP 查引用。
- 提交前必须 `npm run local:typecheck` 与 `npm run lint` 通过。
- 不提交任何密钥或真实部署配置：`local/wrangler.production.jsonc`、`local/.production-secrets`、`local/.dev.vars`、`*.pem` 均被 `.gitignore` 忽略。
- 数据库变更写成 `local/cloudflare/migrations/NNNN_*.sql`，序号递增；`local/cloudflare/schema.prisma` 并非所有表都有对应 model（如 `SubscriptionYamlCache` 为手写 SQL）。
- 上游节点输出顺序必须与配置的「源」顺序一致：并发抓取只发生在抓取阶段，合并阶段仍按源顺序串行执行。

## 架构速览

- `packages/core` — 订阅解析、YAML 生成、节点/来源状态处理。
- `packages/server-core` — 节点快照刷新、响应头、刷新缓存结果。
- `packages/ui` — React 组件与 dashboard。
- `local` — Next.js 应用 + Cloudflare 适配（`local/cloudflare/*` 为 Worker 端实现，`local/src/lib/*` 为 Next/Node 侧实现，vite alias 按文件存在与否选择）。
