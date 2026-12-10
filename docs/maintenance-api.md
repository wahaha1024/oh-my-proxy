# 订阅维护 API

不用打开面板，也能完成日常订阅维护：改源前缀、单源重抓、改分组、批量改名、改规则、改自动更新。写操作都走管理员会话鉴权；改完自动重建 YAML 缓存，不用单独“保存”。

> 约定：`[id]` 是订阅 UUID，`[sourceId]` 是源 id，`[groupId]` 是自定义分组 id。响应默认 JSON；未登录返回 401；校验失败返回 400（`code: "VALIDATION_ERROR"`）；并发冲突返回 409（`code: "CONFLICT"`，见下）。

## 鉴权

两种方式拿到管理员会话 cookie（`subboost_local_session`，7 天有效）：

- 免密：`GET /gate/<GATE_KEY>`，成功返回 302 并写 cookie；key 错返回 404。
- 密码：`POST /api/auth/login`（用户名 + 密码），成功后同样写 cookie。

之后每次请求带 `Cookie: subboost_local_session=<token>`。密钥只通过环境变量传，不要写进文档、日志或聊天记录。命令行用法见 [CLI](#cli-local-scripts-omp-maint-sh)。

## 端点一览

### 已有端点

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/subscriptions` | 订阅列表 |
| POST | `/api/subscriptions` | 新建订阅 |
| GET | `/api/subscriptions/[id]` | 订阅详情（含完整 config：sources、customProxyGroups、customRules 等） |
| PUT | `/api/subscriptions/[id]` | 全量替换订阅配置（面板“保存”走的就是这个） |
| DELETE | `/api/subscriptions/[id]` | 删除订阅 |
| POST | `/api/subscriptions/[id]/refresh` | 重抓**全部**源并保存 |
| GET | `/api/subscriptions/[id]/config.yaml` | 生成后的 YAML（token 链接） |
| POST | `/api/source-import` | 抓取并解析一个订阅链接，**不保存**（另有 `GET /api/source-import?jobId=` 查任务） |
| GET/POST | `/api/templates` | 模板列表 / 新建 |
| GET/PUT/DELETE | `/api/templates/[id]` | 模板详情 / 修改 / 删除 |
| GET | `/api/rules/cn-candidates`、`/api/rules/search` | 规则库查询（只读） |
| GET/PATCH | `/api/settings/source-import` | 是否允许不安全的订阅源（`allowUnsafeSubscriptionSources`） |

### 新增端点（维护 API）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/subscriptions/[id]/sources/[sourceId]` | 读一个源 |
| PATCH | `/api/subscriptions/[id]/sources/[sourceId]` | 改一个源的元数据 |
| POST | `/api/subscriptions/[id]/sources/[sourceId]/refresh` | 只重抓**一个**源 |
| GET | `/api/subscriptions/[id]/groups/[groupId]` | 读一个自定义分组 |
| PATCH | `/api/subscriptions/[id]/groups/[groupId]` | 改一个自定义分组 |
| POST | `/api/subscriptions/[id]/nodes/rename` | 批量改名 |
| GET | `/api/subscriptions/[id]/rules` | 读规则与规则集 |
| PATCH | `/api/subscriptions/[id]/rules` | 改规则与规则集 |
| GET | `/api/subscriptions/[id]/settings` | 读自动更新与智能匹配 |
| PATCH | `/api/subscriptions/[id]/settings` | 改自动更新与智能匹配 |

## 并发保护

所有写操作都用 `updatedAt` 做 CAS：读到的订阅在你写之前被别人（或面板）改过，返回 409 `"Subscription changed while …"`，不会静默覆盖。收到 409 后重新 GET 再改。

## 改源

`PATCH /api/subscriptions/[id]/sources/[sourceId]`

只传要改的字段；没传的字段不动。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `nodePrefix` | string \| null | 节点名前缀；`null` 或 `""` 清除 |
| `tag` | string \| null | 标签；`null` 或 `""` 清除 |
| `nameTemplate` | string \| null | 命名模板；`null` 或 `""` 清除 |
| `enabled` | boolean | 是否启用该源 |
| `content` | string | 订阅链接或 YAML 内容（非空） |
| `userinfoUrl` | string \| null | 专用用量查询地址；`null` 或 `""` 清除 |
| `userinfoUserAgent` | string \| null | 用量查询 UA；`null` 或 `""` 清除 |

响应：`{ "source": { …修改后的源… } }`。源不存在返回 404。

> 注意：改 `nodePrefix` / `tag` / `nameTemplate` 只改配置，**不改已存节点名**。节点名在下一次重抓该源时才按新规则生成（见单源重抓）。想立刻生效：先 PATCH 前缀，再 POST 单源重抓。

```bash
omp-maint.sh PATCH /api/subscriptions/<id>/sources/<sourceId> '{"nodePrefix":"【VPS-DR】"}'
```

## 单源重抓

`POST /api/subscriptions/[id]/sources/[sourceId]/refresh`

只抓这一个源，合并逻辑与全量刷新完全一致（改名检测、删除名单、智能匹配、节点排序、健康记录），其余源的节点原样保留；共享节点不会丢另一源的归属。订阅级的用量汇总（`subscriptionInfo` 是全源聚合）不改写。

成功响应：

```json
{
  "ok": true,
  "subscriptionId": "…",
  "source": { "id": "…", "lastFetch": { "status": "healthy", "nodeCount": 12 } },
  "nodeCount": 12,
  "previousNodeCount": 10,
  "renamed": [{ "from": "旧名", "to": "新名" }],
  "updatedAt": "…"
}
```

失败响应（`ok: false`）：

| code | status | 含义 |
| --- | --- | --- |
| `SOURCE_NOT_REFRESHABLE` | 400 | 源被禁用，或不是 URL 源（含 `useProxyProviders` 的源） |
| `SOURCE_REFRESH_FAILED` | 502 | 抓取/解析失败；节点不动，只把失败健康记录写回该源 |
| `SUBSCRIPTION_CHANGED` | 409 | 刷新过程中订阅被别人改过 |

```bash
omp-maint.sh POST /api/subscriptions/<id>/sources/<sourceId>/refresh
```

## 改分组

`GET` / `PATCH /api/subscriptions/[id]/groups/[groupId]`（只针对自定义分组；内置模块组的 `proxyGroupAdvanced` 与 `enabledGroups` 仍走全量 PUT）

PATCH 只传要改的字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string | 分组名（非空，不可与其它自定义分组重名；改名会顺带改掉按旧名引用的分流规则目标） |
| `emoji` | string | 图标 |
| `enabled` | boolean | 是否启用 |
| `description` | string \| null | 说明；`null` 或 `""` 清除 |
| `groupType` | string | `select` / `url-test` / `fallback` / `load-balance` / `relay` |
| `strategy` | string | 仅 `load-balance` 组可用，如 `consistent-hashing` |
| `advanced` | object | 见下 |

`advanced` 子字段（只传要改的；传空数组/空字符串清除该项）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `sourceIds` | string[] | 导入源 id（必须已存在） |
| `regions` | string[] | 地区，如 `us`、`sg`、`hk` |
| `includeRegex` / `excludeRegex` | string \| null | 节点名过滤正则（必须能编译） |
| `groupType` / `strategy` | string | 与分组级同义，优先于分组级 |
| `extraMembers` / `excludedMembers` / `memberOrder` | array | 成员引用：`{ "kind": "node", "name": "…" }`、`{ "kind": "module"/"custom", "id": "…" }`、`{ "kind": "direct" }`、`{ "kind": "reject" }`；引用的节点/分组必须存在 |

响应：`{ "group": { …修改后的分组… } }`。分组不存在返回 404。

```bash
omp-maint.sh PATCH /api/subscriptions/<id>/groups/<groupId> \
  '{"advanced":{"sourceIds":["<sourceId-1>","<sourceId-2>"]}}'
```

## 批量改名

`POST /api/subscriptions/[id]/nodes/rename`

```json
{ "renames": [{ "from": "旧名", "to": "新名" }] }
```

校验：`renames` 非空（上限 600 条）；`from` 必须存在；`to` 不可与其它节点重名、不可重复；`from` 不可重复。改名后所有按名引用的地方都会跟着改：`listenerPorts`、中继组、内置组与**自定义组**的成员列表（`memberOrder` / `extraMembers` / `excludedMembers`）。

响应：`{ "renamed": [{ "from": "…", "to": "…" }], "nodeCount": 97 }`。

```bash
omp-maint.sh POST /api/subscriptions/<id>/nodes/rename \
  '{"renames":[{"from":"旧名","to":"新名"}]}'
```

## 规则与规则集

`GET` / `PATCH /api/subscriptions/[id]/rules`

GET 返回：`{ "customRules": […], "customRuleSets": […], "builtinRuleEdits": {…}, "enabledRules": […], "ruleOrder": […] }`。

PATCH 按字段**整体替换**（只传要换的字段）：

- `customRules`：数组；每条 `{ "type", "value", "target", "noResolve?" }`，`type` 必须是 `DOMAIN` / `DOMAIN-SUFFIX` / `DOMAIN-KEYWORD` / `IP-CIDR` / `IP-CIDR6` / `GEOIP` / `GEOSITE` / `PROCESS-NAME` / `DST-PORT` / `SRC-PORT` 之一；`target` 是分组名（字符串）或 `{ "kind": "module"/"custom", "id": "…" }`；`id` 缺省时自动生成。
- `customRuleSets`：数组；每条必须有 `id`，非法条目会被拒绝（不静默丢弃）。
- `builtinRuleEdits`：对象，key 是内置规则 id，值是 `{ "target"?, "enabled"?: false }`（`enabled` 只能是 `false`）。
- `enabledRules` / `ruleOrder`：字符串数组（去重保序）。

```bash
omp-maint.sh PATCH /api/subscriptions/<id>/rules \
  '{"enabledRules":["rule-1","rule-2"],"ruleOrder":["rule-2","rule-1"]}'
```

## 设置

`GET` / `PATCH /api/subscriptions/[id]/settings`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `autoUpdateInterval` | number \| null | 自动更新间隔（秒，整数，最小 360）；`null` 关闭。关闭后重开会清掉失败计数与禁用状态。 |
| `smartNodeMatchingEnabled` | boolean | 智能节点匹配开关 |

GET 返回：`{ "autoUpdateInterval": 43200, "smartNodeMatchingEnabled": true }`。

```bash
omp-maint.sh PATCH /api/subscriptions/<id>/settings '{"autoUpdateInterval":43200}'
```

## 典型流程：改前缀并生效

```bash
ID=<订阅 id>
SRC=<源 id>
omp-maint.sh PATCH /api/subscriptions/$ID/sources/$SRC '{"nodePrefix":"【VPS-DR】"}'
omp-maint.sh POST /api/subscriptions/$ID/sources/$SRC/refresh
```

第二步返回的 `renamed` 就是受影响的节点改名清单。

## CLI：`local/scripts/omp-maint.sh`

```bash
export OMP_BASE=https://vpn.zjyyy.top   # 默认 http://127.0.0.1:3001
export OMP_GATE_KEY='<gate key>'        # 必填；只放环境变量，不要写进命令历史以外的文件
local/scripts/omp-maint.sh GET /api/subscriptions
local/scripts/omp-maint.sh PATCH /api/subscriptions/<id>/sources/<sourceId> '{"enabled":false}'
local/scripts/omp-maint.sh POST /api/subscriptions/<id>/sources/<sourceId>/refresh
```

用法：`omp-maint.sh <METHOD> <PATH> [JSON | @文件 | -]`（`-` 从 stdin 读 body；不传 body 则无 body）。每次调用先用 gate key 换会话 cookie（存在 `$TMPDIR/omp-maint-cookies.txt`），再调 API；返回 401 时自动重新登录一次。HTTP 状态 ≥ 400 时把响应体打到 stderr 并以非零码退出；gate key 本身永不打印。

## 还需要面板的操作

- **新增 / 删除一个源**：维护 API 没有单源增删端点，先 `GET` 订阅详情，在 `config.sources` 里增删，再全量 `PUT`（或走面板）。
- **新建 / 删除自定义分组、调整分组顺序**：同上，先 GET 再全量 PUT（改已有分组走 `PATCH /groups/[groupId]`）。
- **内置模块组的高级设置**（`proxyGroupAdvanced`、`enabledGroups`）：全量 PUT。
- **手动删节点**（`deletedNodeNames` / `deletedNodes`）、**导入差异回滚**：面板功能，API 未覆盖。
- 其余日常维护（改源、单源重抓、改分组、改名、改规则、改自动更新、模板、订阅增删改、全量重抓、读 YAML）都已有 API。
