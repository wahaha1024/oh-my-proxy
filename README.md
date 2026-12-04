<p align="center">
  <img src="docs/assets/logo.png" width="88" alt="Oh My Proxy logo">
</p>

<h1 align="center">Oh My Proxy</h1>

<p align="center">把多个机场和自建节点，整理成一条稳定不变的 Clash / Mihomo 订阅地址。</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg" alt="License: AGPL-3.0-only"></a>
  <a href="https://developers.cloudflare.com/workers/"><img src="https://img.shields.io/badge/platform-Cloudflare%20Workers-orange.svg" alt="Platform: Cloudflare Workers"></a>
  <a href="https://nextjs.org/"><img src="https://img.shields.io/badge/Next.js-16%20%2B%20vinext-black.svg" alt="Next.js 16 + vinext"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.x-3178c6.svg" alt="TypeScript 5.x"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/CLOUDFLARE_DEPLOY.md">部署指南</a> ·
  <a href="#http-api">HTTP API</a> ·
  <a href="README.en.md">English</a>
</p>

![配置生成器](docs/assets/screenshot-converter-light.png)

## 为什么需要它

每一次换机场、改分组、调规则，都要在客户端里重做一遍配置——这是自托管订阅转换要解决的问题。

Oh My Proxy 把「抓取来源 → 合并去重 → 套模板/分组/规则/DNS → 输出 YAML」这条链路搬到 Cloudflare Workers 上：没有服务器、没有数据库实例，免费套餐即可跑一个个人实例。客户端只认一条订阅地址，服务端怎么改，客户端「更新订阅」一次就生效。

它面向的是**自己管理多个节点来源的个人用户**——不是在找现成节点的人（本项目不提供任何节点）。

```
导入来源  →  选模板、勾选分组、配正则  →  复制订阅地址  →  客户端更新即生效
```

## 功能亮点

| 能力 | 说明 |
| --- | --- |
| 多协议解析 | Clash / Mihomo YAML、base64 节点列表、单条节点链接（ss / vmess / vless / trojan / hysteria2 / tuic 等） |
| 多来源合并 | 一条订阅最多 10 个来源；节点严格按**来源顺序**输出，跨源同名自动去重并确定性重命名 |
| 14 个内置分组模块 | 节点选择 / 自动选择 / 广告拦截 / 私有网络 / 国内服务 / 非中国 / AI 服务 / 油管 / 谷歌 / 微软 / 苹果 / 代码托管 / 电报 / 漏网之鱼，逐项开关 |
| 高级筛选 | 来源过滤 → 地区过滤 → 包含正则 → 排除正则，四级顺序生效，可作用于任意分组 |
| 自定义分组与规则 | DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD / IP-CIDR / PROCESS-NAME / RULE-SET 等，规则可指向任意分组 |
| 规则集可控 | 自定义基址（默认 GitHub raw，国内可换 jsDelivr）、刷新间隔、拉取时使用的代理组 |
| 流量信息兼容 | 优先读 `Subscription-Userinfo`；来源只给「剩余流量」时回退推算总量，避免面板显示 0 |
| 流量信息来源可选 | 多个来源各有流量时，可在订阅链接设置里指定用哪一个来源的流量信息作为最终订阅的 `subscription-userinfo`；默认自动聚合（求和、取最早到期） |
| 转换保真 | 解析器补读各协议缺失参数（udp / tfo / mptcp / ip-version 等），未识别参数随节点保留并透传，导入时提示「本节点有 N 个参数未被识别」；生成端修正 Mihomo 不认的字段（`spider-x`、`grpc-service-name`、hysteria `obfs`），不再静默降级 |
| 流量面板 | 来源流量弹窗显示总流量 / 剩余流量独立行与使用百分比进度条 |
| 来源健康诊断 | 每个来源记录最近抓取时间、HTTP 状态、耗时、节点数变化；失败时给出可操作的原因与建议 |
| 导入差异与回滚 | 重导入时按节点指纹对比，展示新增 / 删除 / 修改数，可一键回滚到上一版快照 |
| 持久化过滤规则 | 节点过滤规则可按来源 / 标签 / 协议 / 正则持久化，刷新自动应用，界面显示被过滤数量 |
| 到期提醒 | 订阅卡片与来源列表按各来源到期日显示「X 天后到期」「今天到期」「已过期 X 天」 |
| 异步生成 + 缓存 | YAML 由 Queues 生成、D1 缓存，请求命中直接返回（带 `ETag` / `304`），cron 每 5 分钟巡检 |
| 单管理员 + TOTP | 一次性令牌初始化，无公开注册；密码以 bcrypt 哈希 + 全局 pepper 存储，会话签名 JWT，来源敏感字段加密入库 |
| 响应式界面 | 配置生成器、订阅管理、模板库、深浅色主题，桌面与移动端可用 |

## 它是怎么工作的

```mermaid
flowchart LR
  C[Clash / Mihomo 客户端] -->|GET /api/subscriptions/:token/config.yaml| W[Cloudflare Worker]
  W -->|读缓存| D1[(D1: SubscriptionYamlCache)]
  W -->|未命中 / 过期| Q[[Queue: YAML_QUEUE]]
  Q -->|消费者: 抓来源 + 生成 YAML| D1
  CRON[Cron: */5 * * * *] --> W
  W -->|缺失或过期时入队| Q
  W -->|管理界面静态资源| A[ASSETS]
  B[浏览器管理面板] -->|/api/*| W
```

- **Worker**（`local/cloudflare/worker.ts`）：路由、鉴权、订阅端点、静态资源、Queue 消费者与 cron 入口。
- **D1**：全部业务数据（管理员、来源、订阅、模板、规则目录、YAML 缓存、限流计数），迁移在 `local/cloudflare/migrations/`。
- **Queues**：YAML 生成、来源导入、手动刷新等耗时任务，避免在请求中同步抓取多个机场。
- **Cron**（`*/5 * * * *`）：按各订阅的自动更新间隔巡检，过期即重新入队。

生成逻辑是**纯函数**，与运行时无关：

| 包 | 职责 |
| --- | --- |
| `packages/core` | 解析来源、生成 Clash 配置、规则与分组装配、节点名处理；无 I/O，可直接单测 |
| `packages/server-core` | 抓取来源、UA 回退、流量信息解析、节点快照刷新 |
| `packages/ui` | React 组件与页面级 UI（配置生成器、订阅管理、登录） |
| `packages/config` | 构建期共享配置 |
| `local` | Next.js 16 App Router + vinext 构建 + Cloudflare 适配层 |

## 快速开始

### 前置条件

- Cloudflare 账号，Workers / D1 / Queues 可用
- Node.js `>=22.13.0 <23 || >=24.0.0`（仓库 `.nvmrc` 为 `22.19.0`）、Git、npm
- `npx wrangler login` 已登录

### 一键导入（可选）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/wahaha1024/oh-my-proxy)

> 该按钮只会把仓库导入你的 Cloudflare 账号并按默认命令构建。本项目的构建必须走 `vinext`，且还需要创建 D1、Queues 并注入五项密钥——**按钮产出的项目若构建失败，请按下面的手动步骤重来**，或直接跳过按钮。

### 手动部署

| 步骤 | 命令 | 说明 |
| --- | --- | --- |
| 1. 取代码 | `git clone https://github.com/wahaha1024/oh-my-proxy.git && cd oh-my-proxy && npm ci` | |
| 2. 建资源 | `npx wrangler d1 create oh-my-proxy`<br>`npx wrangler queues create oh-my-proxy-jobs` | 记下输出的 `database_id` |
| 3. 生成本实例配置 | `cp local/wrangler.example.jsonc local/wrangler.production.jsonc` | 改 `name`、`database_name`、`database_id`、队列名 |
| 4. 生成密钥 | `node local/scripts/create-cloudflare-secrets.mjs production https://sub.example.com` | 写出 `local/.production-secrets`（0600）并打印一次性管理员设置地址 |
| 5. 迁移 + 部署 | `npm run deploy` | 内部依次执行 vinext 构建、`d1 migrations apply`、`wrangler deploy`；`npm run deploy:dry` 只打印将被部署的配置 |
| 6. 创建管理员 | 打开 `https://<你的域名>/login#setup-token=<LOCAL_SETUP_TOKEN>` | 令牌一次性，创建成功后失效 |
| 7. 自定义域名（可选） | 在 `local/wrangler.production.jsonc` 加 `routes: [{ "pattern": "sub.example.com", "custom_domain": true }]`，重跑 `npm run deploy`，再把 `APP_URL` 改成新域名 | 订阅地址由 `APP_URL` 拼出 |

> 构建必须用 `npm run build:vinext`（vinext）。跑 `npm run build`（`next build`）不会生成 `dist/client`，部署时报
> `The directory specified by the "assets.directory" field does not exist`。

> 绑了自定义域名后 `*.workers.dev` 会返回 404，这是 wrangler 关闭预览地址的正常行为。

更细的图文说明见 [docs/CLOUDFLARE_DEPLOY.md](docs/CLOUDFLARE_DEPLOY.md)。

### 用到的 Cloudflare 服务

| 服务 | 用途 | 免费套餐（以 Cloudflare 当前文档为准） |
| --- | --- | --- |
| Workers | 请求处理、API、Queue 消费者、cron | 10 万请求/天 |
| Workers Assets | 管理界面静态资源 | 与 Workers 请求额度合并计算 |
| D1 | 业务数据与 YAML 缓存 | 500 万行读/天、10 万行写/天、5 GB 存储 |
| Queues | 异步生成与导入 | 1 万次操作/天 |
| Cron Triggers | 每 5 分钟巡检订阅 | 免费 |

个人实例（3 个订阅、每天几次更新）的用量远低于上述额度；客户端每次拉订阅都会走 Worker 与 D1 读取，节点多的订阅注意读次数。

## 使用

部署完成后：

1. 在「我的订阅」新建订阅，粘贴机场订阅链接或单节点链接。
2. 进入配置生成器，选模板、勾选代理组模块、按需配地区组 / 正则 / 自定义规则。
3. 生成配置后复制订阅地址，粘进 Clash Verge / Mihomo / FlClash / Stash 等客户端。
4. 之后只改服务端，客户端点一次「更新订阅」即可。

订阅地址形如 `https://<APP_URL>/api/subscriptions/<token>/config.yaml`。客户端按 UA 拉取，服务端返回 YAML 与 `subscription-userinfo`（流量、到期）等响应头。

### HTTP API

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health/live` | 存活探针 |
| `GET /api/health/ready` | 就绪探针（含 D1 连通性） |
| `POST /api/auth/login` | 管理员登录（密码 + 可选 TOTP） |
| `GET /api/auth/me` | 当前会话与初始化状态 |
| `POST /api/setup/admin` | 用一次性令牌创建管理员（需 `X-SubBoost-Setup-Token`） |
| `GET/POST /api/subscriptions` | 订阅列表 / 新建 |
| `GET/PUT/DELETE /api/subscriptions/:id` | 订阅详情 / 整份覆盖配置 / 删除 |
| `GET /api/subscriptions/:token/config.yaml` | **客户端订阅端点**，返回 YAML |
| `GET /api/releases/latest` | 版本检查（代理 GitHub Releases） |

## 配置项

### 五项密钥（`local/scripts/create-cloudflare-secrets.mjs` 生成）

| 名称 | 用途 |
| --- | --- |
| `JWT_SECRET` | 会话 JWT 签名 |
| `AUTH_PEPPER` | 密码哈希的全局 pepper |
| `ENCRYPTION_KEY` | 加密存储敏感字段（来源 token 等） |
| `LOCAL_SETUP_TOKEN` | 一次性管理员初始化令牌（`/login#setup-token=…`） |
| `APP_URL` | 站点公开地址，决定订阅链接与页脚链接的域名 |

`.production-secrets` 请自行离线备份，**不要提交**（已在 `.gitignore` 中忽略，`npm run check:hygiene` 会在提交前拦截）。

### 构建期变量

| 变量 | 说明 |
| --- | --- |
| `NEXT_PUBLIC_SOURCE_REPOSITORY_URL` | 页脚「本版本源码 (AGPL)」链接。按 AGPL 要求，部署并向他人提供服务时应指向**你实际运行的版本**的公开源码。 |

### 订阅级配置（面板可视编辑，也可直接改 API）

| 键 | 说明 |
| --- | --- |
| `ruleProviderBaseUrl` | 规则集基址。默认 `https://github.com/MetaCubeX/meta-rules-dat/raw/refs/heads/meta/geo`；国内拉不动时换 `https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo` |
| `ruleProviderInterval` | 规则集刷新间隔（秒，≥60，默认 86400） |
| `ruleProviderProxy` | 拉取规则集时使用的代理组名（如 `⚡ 自动选择`）。Mihomo / Clash Verge 生效，部分客户端会忽略 |
| `dnsYaml` | 完整 DNS 段，给了就整段替换默认；`fake-ip` / `redir-host` 均可 |
| `nodeNameFilter` | 节点名排除正则，可用来滤掉机场塞进来的广告伪节点 |
| `subscriptionUserInfoSource` | 最终订阅 `subscription-userinfo` 的流量来源：某个来源的 id，或空字符串表示自动聚合（默认） |
| `sourceFilters` | 持久化节点过滤规则数组：`{ id, scope: { kind: "all" } \| { kind: "source", sourceId }, match: { kind: "name-contains" \| "name-regex" \| "protocol" \| "tag", value }, enabled }`，最多 50 条；全局 `nodeNameFilter` 先执行，再执行这些规则 |
| `proxyGroupAdvanced` | 逐组高级筛选：`sourceIds` / `regions` / `includeRegex` / `excludeRegex` / `groupType` / `strategy` |
| `customProxyGroups` / `customRules` | 自定义分组与自定义规则 |

## 订阅生成与缓存行为

- YAML **不是**每次请求实时生成。Worker 先读 D1 的 `SubscriptionYamlCache`，命中即返回；未命中或已过期才投递 `YAML_QUEUE`，由消费者抓来源、生成、写回。
- 缓存以订阅记录的 `updatedAt` 为失效锚点：**改了订阅配置就相当于要求重生成**。改了 Worker 侧生成代码后，也要保存一次订阅才会重新生成。
- 响应带内容哈希 `ETag`（`W/"<sha256前32位>"`）与 `cache-control: private, max-age=0, must-revalidate`：客户端带 `If-None-Match` 且内容未变时返回 `304`，不再传输整份 YAML。生成中的旧内容会带 `x-subboost-stale` 头，此时不参与 `304`。
- 调试时给订阅 URL 加 `?ts=<时间戳>` 可强制拿到新内容（跳过 `304`）。
- 上游来源在生成阶段**并发抓取**（默认并发 4），合并仍按来源顺序，输出顺序不受抓取完成顺序影响。
- 客户端兼容性：只有 Clash 系 UA（`clash.meta/1.19.24`、`Clash/v1.18.0` 等）才会从部分机场拿到 `Subscription-Userinfo`。来源可单独配置 `userinfoUserAgent` 指定抓流量信息用的 UA。

## 订阅流量与来源管理

### 流量信息来源

多个上游来源各有自己的流量（已用 / 总量 / 到期），默认合并订阅的 `subscription-userinfo` 是自动聚合（求和、取最早到期）。不同账号的流量求和没有意义时，在订阅链接设置的「订阅链接流量信息」里从「自动聚合（默认）」改成某一个来源，生成的订阅链接就只展示该来源的 upload / download / total / expire；切回自动聚合即恢复聚合值。来源流量弹窗会显示总流量 / 剩余流量与使用百分比进度条。

### 来源健康与刷新诊断

每个来源记录最近一次抓取的时间、HTTP 状态、耗时与节点数变化；抓取失败时按原因分类（401/403、404、429、5xx、超时、DNS、连接拒绝等），并给出可操作的建议（如检查订阅链接是否过期、稍后重试）。

### 导入差异对比与回滚

重导入来源时按节点指纹对比，展示新增 / 删除 / 修改的数量；导入后可一键回滚到上一版快照（只恢复该来源的节点，不动其他来源）。只保留上一版快照，再次导入会覆盖。

### 持久化节点过滤规则

除全局 `nodeNameFilter` 正则外，还可以在节点管理区加按来源 / 标签 / 协议 / 正则的过滤规则，规则随订阅配置持久化，刷新自动应用，界面显示被过滤的节点数。名称匹配按节点原始名（`_originName`），不区分大小写。

### 到期提醒

订阅卡片与来源列表按各来源的到期日显示「X 天后到期」（3 天内）、「今天到期」「已过期 X 天」。页面提示为主，未接入 Webhook 通知。

## 使用限制

| 项目 | 上限 |
| --- | --- |
| 单条订阅节点数 | 600 |
| 单实例订阅数 | 20 |
| 单条订阅来源数 | 10 |

这些是内置的防滥用上限（可在管理员配额中调整），超出会在导入/生成阶段被截断。

## 常见问题

**部署时报 `assets.directory` 不存在？**
用了 `next build`。改用 `npm run build:vinext`，或直接 `npm run deploy`。

**`wrangler deploy` 报 `fetch failed` 或代理相关错误？**
先 `unset HTTPS_PROXY HTTP_PROXY ALL_PROXY` 再直连部署；Cloudflare API 走本地代理常被 TLS 层截断。

**管理面板刚保存的配置，订阅里没生效？**
见[订阅生成与缓存行为](#订阅生成与缓存行为)：等一次队列生成，或用 `?ts=` 拉新的。

**订阅里没有流量信息 / 显示 0？**
来源可能只对 Clash 系 UA 返回 `Subscription-Userinfo`。给该来源设置 `userinfoUserAgent`，或在文本型信息节点里保留「剩余流量：…」让服务端回退解析。

**规则集一直拉取失败？**
把 `ruleProviderBaseUrl` 换成 jsDelivr 镜像，并给 `ruleProviderProxy` 指定一个可用的 `url-test` 组。

**生成的配置能不能先校验？**
`mihomo -t -d /tmp/test -f your-config.yaml`，返回 `configuration file test is successful` 即语法通过。

## 安全说明

- 密码以 bcrypt 哈希 + 全局 pepper 存储；会话使用签名 JWT；敏感来源字段用 `ENCRYPTION_KEY` 加密后入库。
- 只有一个管理员账户，没有公开注册；初始化依赖一次性令牌，创建后失效。
- 建议：使用长随机密码并开启 TOTP；对外暴露时再加一层 Cloudflare Access 或 WAF；`.production-secrets` 与 `wrangler.production.jsonc` 永不入库。
- 部署者需自行确认所在地区对相关服务的法律与合规要求。

## 开发与贡献

```bash
npm ci

npm --prefix local run dev:vinext     # 本地 vinext dev server（Cloudflare 适配路径）
npm --prefix local run dev            # Next.js 开发服务器（需要 PostgreSQL / Prisma）

npm run lint                          # ESLint + UI 一致性检查
npm run local:typecheck               # tsc --noEmit（local 应用与 Cloudflare 适配层）
npm run test:unit                     # vitest 全量单测
npm run test:core                     # 只跑 packages/core 的纯逻辑测试
npm run test:coverage                 # 覆盖率报告（test/** 回归套件，当前 5 个既存失败）

npm run check:version                 # 校验各 package.json 版本与根版本一致
npm run check:hygiene                 # 拦截密钥文件、根目录临时脚本、明文密钥进入 git
npm run deploy:dry                    # 打印将被部署的 worker 配置（不部署）
npm run deploy                        # 构建并部署到 Cloudflare
```

约定见 [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md)：一个 PR 只做一件事、不提交机密或个人配置、不 bump 版本号、README 中英文同步更新。CI 在 `main` 分支的 push 与 PR 上跑 lint、typecheck、单测与仓库卫生检查（`.github/workflows/ci.yml`）。

### 目录结构

```text
.
├── local/                      # Next.js 16 应用 + Cloudflare 适配
│   ├── app/                    # App Router 路由（(site)/ = 页面，api/ = 接口）
│   ├── src/                    # 客户端组件、状态、请求封装
│   ├── cloudflare/
│   │   ├── worker.ts           # Worker 入口：fetch / queue / scheduled
│   │   ├── migrations/         # D1 迁移 SQL
│   │   └── *.ts                # D1 仓储、YAML 投递、限流等
│   ├── scripts/                # 密钥生成、冒烟测试、构建辅助
│   ├── wrangler.example.jsonc  # 部署配置模板
│   └── wrangler.production.jsonc  # 你的实例配置（不入库）
├── packages/                   # core / server-core / ui / config
├── docs/                       # 部署指南、贡献约定、第三方声明、截图
├── scripts/                    # 仓库级脚本（部署、版本、卫生检查）
├── test/                       # 跨包集成测试
└── NOTICE.md / LICENSE
```

## 出处与许可

本项目以 [GNU AGPL-3.0-only](LICENSE) 分发。

实现参考并派生自 [SubBoost/subboost](https://github.com/SubBoost/subboost)（AGPL-3.0）；来源、变更与第三方组件声明见 [NOTICE.md](NOTICE.md) 与 [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md)，原版权声明与许可证文本必须保留。**AGPL 义务**：修改并通过网络向他人提供服务时，必须在界面中提供你所运行版本的对应源码——页脚「本版本源码 (AGPL)」即入口，用 `NEXT_PUBLIC_SOURCE_REPOSITORY_URL` 指向你自己的仓库。

## 免责声明

本项目只做订阅格式转换与配置管理，**不提供任何节点、机场或网络服务**，仓库内不含任何可用订阅地址或凭据。使用者需自行准备来源，并自行承担遵守所在地法律法规及所使用服务商条款的责任。