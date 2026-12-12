# Phase 1 跨仓接线契约与最小化性能/额度验证方案

> **日期**：2026-12-12（Asia/Shanghai）
> **基线**：`phase1-profit-v1-contracts` @ `4a558f61`（Tracker Phase 1 Tasks 1–5 已落地）
> **权威架构决策**：[`2026-12-12-tracker-v2-strangler-architecture.md`](../specs/2026-12-12-tracker-v2-strangler-architecture.md)
> **Phase 1 实施计划**：[`2026-12-12-phase1-profit-ledger-and-v1-contracts.md`](2026-12-12-phase1-profit-ledger-and-v1-contracts.md)
> **契约单一事实源（SSOT）**：`src/lib/v1-contracts.ts` · `src/lib/api-key-auth.ts` · `src/lib/v1-write-guard.ts` · `src/lib/v1-ports.ts`

本文档面向 **Agent Hub (`cloudflare-agent-feishu`)**、**EmDash (`dongtaiworkers-emdash`)** 与 **性能/额度验收脚本** 提供可直接执行的跨仓接线契约与最小化验证规范。所有端点路径、作用域、请求头、错误码与遥测阶段名均与 `src/lib/v1-contracts.ts` 代码逐字一致。

---

## 1. Agent Hub（`cloudflare-agent-feishu`）最小权限接入契约

### 1.1 签发独立 Service API Key，替换共享 `ADMIN_JWT_SECRET`

Tracker 已在 `migrations/0083_v2_three_plane_foundation.sql` 引入 `service_api_keys`，并通过 `src/routes/admin/api-keys.ts` 开放多作用域签发（DB 仅存 64-hex SHA-256 哈希，明文 `trk_live_<64hex>` 仅创建响应返回一次；鉴权失败或过期一律返回 `401` + `Cache-Control: no-store`）。

在 Tracker 管理端（需 `requireAdmin` JWT）签发 3 把职责隔离的密钥，分别写入 Agent Hub 的 Cloudflare Secrets：

| 作用域（`SERVICE_API_SCOPES`） | 签发调用 | Agent Hub Secret 名称 | 用途与红线 |
|---|---|---|---|
| `agent:read` | `POST /api/admin/api-keys` `{"name":"hub-read","scope":"agent:read","expires_at":"<ISO-8601>"}` | `TRACKER_KEY_AGENT_READ` | 只读查询：能力发现、利润分析、审计回溯；调任何写接口必被 Tracker `403 forbidden` 拒绝 |
| `agent:operate` | `POST /api/admin/api-keys` `{"name":"hub-operate","scope":"agent:operate","expires_at":"<ISO-8601>"}` | `TRACKER_KEY_AGENT_OPERATE` | 常规可逆写操作：外部花费入账（`/api/v1/costs/ingest`）及后续调价/启停；禁止用于删除 |
| `agent:delete` | `POST /api/admin/api-keys` `{"name":"hub-delete","scope":"agent:delete","expires_at":"<ISO-8601>"}` | `TRACKER_KEY_AGENT_DELETE` | 高危删除专用，仅限已通过飞书精确审批流（ApprovalStore）放行的执行节点持有 |

**切换与退场步骤**：

1. 签发完成后，通过 `GET /api/admin/api-keys` 核对 3 条记录 `active: true` 与 `prefix`（`trk_live_...`），禁止任何日志打印完整 token。
2. 改造 `cloudflare-agent-feishu` 的 `Hub/src/clients/keitaro.js`：只读方法使用 `env.TRACKER_KEY_AGENT_READ`，常规写方法使用 `env.TRACKER_KEY_AGENT_OPERATE`，删除工作流独立读取 `env.TRACKER_KEY_AGENT_DELETE`。
3. 验证全部 V1 路径绿灯后，从 `cloudflare-agent-feishu` 生产环境彻底移除共享 `ADMIN_JWT_SECRET`（保留旧管理端路径迁移清单至 Phase 2 完成清零）；如需紧急止血，直接调用 `DELETE /api/admin/api-keys/:id` 软撤销对应单把密钥，下一次请求立即 `401`。

### 1.2 `Hub/src/clients/keitaro.js` 经 `env.KEITARO` Service Binding 接线规范

复用既有 Cloudflare Service Binding `env.KEITARO`（`env.KEITARO.fetch(new Request("https://tracker.internal/api/v1/...", ...))`），不额外暴露公网回环，避免额外公网 RTT 与重复计费。

#### 端点与最小权限矩阵（对齐 `V1_ENDPOINTS` / `V1_ENDPOINT_SCOPES`）

| 端点 | 方法 | 允许 Scopes | 幂等 | Dry-Run | 用途 |
|---|---|---|---|---|---|
| `/api/v1/capabilities` | `GET` | `agent:read`, `agent:operate`, `read:overview` | 是 | 否 | 启动/巡检时发现支持的实体、维度、指标、写头与遥测阶段（SSOT：`V1_CAPABILITIES`） |
| `/api/v1/overview` | `GET` | `read:overview` | 是 | 否 | 存量非敏感只读总览（保持字节兼容） |
| `/api/v1/analytics/query` | `POST` | `agent:read`, `agent:operate` | 是 | 否 | 统一账户币种利润查询 + `dataQuality`（`fxComplete`, `costCoverageRatio`, `maturityStatus`, `safeForAutoOptimize`, `blockReasons`） |
| `/api/v1/costs/ingest` | `POST` | `agent:operate` | 是 | 是 | 按 `(platform, accountId, externalCampaignId)` 经 `external_bindings` 写入 `zone_account_conv_hourly` 并回吐 `unmappedRows` / `unmappedSpend` / `unmappedCampaignIds` |
| `/api/v1/audit/:agentRunId` | `GET` | `agent:read`, `agent:operate` | 是 | 否 | 按 `agentRunId`（1..128 位可打印非空 ASCII）回查 `entity_revisions`（支持 `?limit=1..200`，默认 100） |
| `/api/v1/events/emdash-go` | `POST` | `emdash:bridge` | 否 | 否 | EmDash `/go` 出站归因桥接：签发唯一 `clickId`、展开安全 `https:` 目标 URL、经 `waitUntil` 异步调度 `CLICK_CONTEXT_DO` 归因与 `CLICK_AE` A/B 埋点，并强制附 `Cache-Control: private, no-store, max-age=0` 与 `Vary: Cookie, Accept-Encoding` |

#### 精确请求头契约（对齐 `V1_WRITE_HEADERS` 与 `parseWriteHeaders`）

- **全部 `/api/v1/*` 必填**：
  - `Authorization: Bearer trk_live_<64hex>`
  - `Content-Type: application/json`（POST 端点）
- **全部写端点（`POST /api/v1/costs/ingest` 及后续写端点）必填/可选头**：
  - `Idempotency-Key`（**必填**，正则 `/^[\x21-\x7e]{1,128}$/`）：建议格式 `hub:<workflow>:<step>:<runId>:<bucketHash>`，TTL 24 小时。同键同 canonical JSON 重放返回原响应且 `meta.replayed === true`（不重复写库）；同键异参返回 `409 idempotency_payload_mismatch`。
  - `X-Actor-Trace`（**必填**，正则 `/^[\x21-\x7e]{1,192}$/`）：建议格式 `feishu:<role>:<actorId>:<agentRunId>`，末端 `:<agentRunId>` 直接供 `GET /api/v1/audit/:agentRunId` 精确后缀匹配检索。
  - `X-Dry-Run`（可选，仅允许 `'true'` 或 `'false'`，默认 `false`）：`true` 时仅执行计划与绑定映射，返回 `data.dryRun === true` 与 `wouldUpsertCount`，对业务表、`entity_revisions`、`api_idempotency_keys` 写 **0 行**。

#### 关键请求/响应契约要点

- **`POST /api/v1/analytics/query` 请求体**（`v1AnalyticsQuerySchema`）：
  - `since`（必填 ISO-8601 带时区）、`until`（可选，须严格晚于 `since`）、`campaignId`（可选，1..128）、`dims`（可选，枚举子集 `["campaignId","offerId","flowId","landingId","sourceId"]`）、`maturityLagHours`（可选 `0..8760` 或 `null`）、`minCostCoverageRatio`（可选 `0..1`，默认 `0.95`）。
  - 响应 `data.dataQuality.safeForAutoOptimize !== true` 时，Agent Hub **必须自动阻断扩量/止损写动作**并把 `data.dataQuality.blockReasons`（`fx_incomplete` / `cost_unmapped` / `cost_coverage_low` / `revenue_immature` / `maturity_unknown`）原样附到飞书战报卡。
- **`POST /api/v1/costs/ingest` 请求体**（`v1CostIngestSchema`）：
  - `platform`（1..64）、`accountId`（1..128）、`currency`（3 位大写 ISO，默认 `"USD"`）、`rows`（1..200 行）。
  - 每行：`hourUtc`（必须对齐整点 `:00:00.000Z`）、`externalCampaignId`（1..128）、`zoneId`（默认 `""`）、`spend`（有限非负数）、`clicks` / `conversions`（非负整数，默认 0）、`revenue`（有限数，允许负值退款扣回，默认 0）。同一批次内相同 `(hourUtc, campaignId, zoneId)` 会由服务端合并累加后再原子 UPSERT。

#### 统一响应与错误信封处理（`V1OkEnvelope` / `V1ErrEnvelope`）

- 成功信封：`{ ok: true, success: true, data, meta: { requestId, apiVersion: "v1", ... } }`（且响应带 `Cache-Control: no-store` 与 `Server-Timing`）。
- 失败信封：`{ ok: false, success: false, error: { code, message, retryable, details? } }`。
- **`keitaro.js` 重试与失败策略**：

| HTTP 状态 | `error.code` 示例 | `retryable` | `keitaro.js` 必执行行为 |
|---|---|---|---|
| `400` | `missing_idempotency_key` / `invalid_actor_trace` / `validation_error` / `invalid_json` | `false` | 立即失败并上报 Schema/Header 异常，**禁止重试** |
| `401` | `unauthorized` / `key_expired` | `false` | 触发密钥失效告警，**禁止重试**，禁止降级回退到 Admin JWT |
| `403` | `forbidden` | `false` | 判定作用域越权，记录审计并终止执行，**禁止重试** |
| `409` | `idempotency_payload_mismatch` | `false` | 视为幂等键误复用告警，转人工核查，**禁止自动换键覆盖** |
| `503` / `5xx` | `auth_unavailable` 等 | `true` | 保持**同一个 `Idempotency-Key`** 指数退避重试（最多 3 次），重试后校验 `meta.replayed` |

### 1.3 Phase 2 前置安全清单（未全部勾绿禁止放量实盘）

进入 Phase 2（PropellerAds × Impact/PB × `dongtaiworkers-emdash` 单切片自主盈利）前，Agent Hub 必须完成以下 4 项硬门禁：

1. **审批模式强制收紧（Fail-Closed）**：
   - 将线上环境变量从 `APPROVAL_POLICY_MODE=shadow` 切换为 **`APPROVAL_POLICY_MODE=enforce`**；
   - 审批策略引擎 / `ApprovalStore` DO 不可用、超时或解析异常时一律 **fail-closed 拒绝写操作**（严禁静默放行）；
   - 所有删除类操作必须持有 `agent:delete` 密钥 + 飞书精确审批凭据，未批准删除数硬红线 = `0`。
2. **AI Gateway 隐私与成本留痕**：
   - 所有经 Cloudflare AI Gateway（`agent-gateway`）的推理调用统一携带头 **`cf-aig-collect-log-payload: false`**；
   - 仅保留请求元数据、Token/费用账单与可复核的 `agentRunId` / `revisionId` 证据引用，禁止在网关持久化原始敏感正文或业务凭据。
3. **统一账户日敞口护栏（Atomic Budget Guard）**：
   - 在 Agent Hub 服务端实现确定性硬校验（Code Mode 沙箱仅做只读分析与产出 Plan JSON，不直持写凭据）；
   - 按账户聚合**当日已花 + 审批中/执行中预占 + 本次拟新增预算**，严格受限于统一账户日总敞口上限（如 `APPROVAL_MAX_AUTO_DAILY_BUDGET`），预占原子扣减；任何媒体暂停操作（如低效 Zone/PubID）必须**回读流量源 API 确认状态已变更为 paused** 才允许回报成功。
4. **B2 两档新建 Campaign 启停策略**：
   - **档位 1（常规规则新建）**：默认以 **`paused`** 状态创建，立即推送飞书战报卡（附目标预算、预期 ROI、回放依据）供买手一键启投；
   - **档位 2（白名单模板 / 已验证盈利克隆）**：仅当同时满足「命中白名单模板或已验证盈利 Campaign 克隆」**且**「账户剩余日新增敞口充足」**且**「`dataQuality.safeForAutoOptimize === true`」时，允许自动创建为 **`active`** 并立即推送飞书实时战报卡（附 `agentRunId` 与一键急停入口）。

---

## 2. EmDash（`dongtaiworkers-emdash`）`/go` 桥接与首站试点契约

### 2.1 边缘缓存边界与 `/go` Service Binding 归因桥接

以首站 `dongtaiworkers-emdash`（`em.isuyee.com`）为试点，严守“内容渲染与归因裁决分离”的零串号红线：

1. **内容页 100% 保持公共边缘缓存**：
   - 文章页、列表页、静态资源继续由 EmDash + Cloudflare Cache API / CDN 100% 公共缓存承接；
   - 禁止在公共 HTML 响应中注入访客专属 `click_id` 或写入 `Set-Cookie`（防止 CDN 把访客 A 的 `click_id` 缓存后错发给访客 B）。
2. **`/go/:slug` 桥接路由强制走 Service Binding + `emdash:bridge` 作用域 Key**：
   - 在 `dongtaiworkers-emdash` Worker 配置指向 `keitaro-benchmark-cf` 的 Service Binding（如 `env.TRACKER`）与独立密钥 Secret `TRACKER_KEY_EMDASH_BRIDGE`（经 `POST /api/admin/api-keys` 签发，scope 固定为 **`emdash:bridge`**）；
   - 访客点击内容页 CTA 命中 `/go/:slug` 时，EmDash 不在本地另建第二套点击账本（消除 `emdash` 与 `tracker` 双账），而是将标准化入站参数（`campaign_key` / `offer_slug` / `sub_id_1..5` / `emdash_post_id` / `ab_arm` / 透传 `User-Agent` / `Referer` / `CF-Connecting-IP` / `CF-IPCountry`）经 Service Binding 交给 Tracker 做唯一路由裁决与唯一 `click_id` 生成，并原样返回 Tracker 产出的 `302 Location`（含下游联盟 `subid={click_id}`）。
3. **防访客串号硬红线（`Cache-Control: private, no-store`）**：
   - `/go/*` 的每一条响应（无论 302 跳转、兜底页或 4xx/5xx）必须强制附带：
     - `Cache-Control: private, no-store, max-age=0`
     - `Vary: Cookie, Accept-Encoding`（若透传访客 Cookie 时）
   - 严禁在 Cloudflare Page Rules / Cache Rules 中对 `/go/*` 开启 `Cache Everything`；
   - **并发验收基线**：并发发送 2 名独立访客（不同 IP / UA / subId）命中同一 `/go/:slug`，必须获得 2 个互不相同的 `click_id`，`Location` 中的 `subid` 与各自点击记录 1:1 匹配，`CLICK_AE` 与转化回传账本 0 串号。

### 2.2 付费流量 A/B Test（`direct_302` vs `emdash_landing`）埋点字段对齐

针对同一可控预算隔离 Campaign（Phase 2/3 B1 靶场：PropellerAds × Impact/PB × `em.isuyee.com`），仅对**合格真实流量**（经 Bot 过滤与基础定向过滤后的非阻断流量）按确定性随机分组分流到两个试验臂：

- **`direct_302`**：Tracker `/c/*` 直接 302 跳联盟 Offer；
- **`emdash_landing`**：Tracker `/c/*` 分流至 `em.isuyee.com` 预热页，再经 `/go/*` 桥接跳同一联盟 Offer。

#### 跨平面统一埋点字段对齐表

| 业务字段 | Tracker 入站/参数位 | `CLICK_AE` 落库位置（`src/lib/ae.ts`） | EmDash `/go` 透传参数 | 用途 |
|---|---|---|---|---|
| 实验编号 | `sub_id_4`（或独立入站参数） | `blobs[16]`（`subId4`） | `ab_exp` | 隔离不同周期的对照实验 |
| 试验臂 | `sub_id_5` | `blobs[17]`（`subId5`） | `ab_arm`（枚举：`direct_302` \| `emdash_landing`） | 与 `landing-alias.ts` 既有 `subIds[4]=variant` 约定一致，按臂汇总 EPC/CVR/ROI |
| 内容页标识 | `landingId` / `context.emdashPostId` | `blobs[3]`（`landingId`）+ `blobs[19]`（`contextJson`） | `emdash_post_id` | 区分不同落地文章的转化贡献 |
| 合格流量标记 | `isBot` / `blocked` | `blobs[9]`（`isBot="0"`）+ `doubles[9]`（`blocked=0`） | 仅合格流量入组 | 严禁把 Bot 或被拦截流量计入分母污染 A/B 显著性 |
| 外部广告位 | `sub_id_1` / `zone_id` | `blobs[13]`（`subId1`）+ `blobs[12]`（`subId`） | 透传不变 | 与 `zone_account_conv_hourly.zone_id` 对齐计算分臂净利润 |

---

## 3. 最小化性能与 Cloudflare Workers 额度验证方案

> 所有量化结论上线汇报必须满足 `AGENTS.md §5` 证据四要素：`基线 commit` · `核对日期` · `观测口径` · `样本量 + 冷热分组`。

### 3.1 硬验收底线与测量口径

#### 指标 A：客户端 302 首跳 `P95 < 150ms`（挑战目标 `120ms`）

- **观测口径**：独立探针从真实边缘地区发起 HTTP 请求，**禁止跟随重定向**（`curl --max-redirs 0` / `fetch(..., { redirect: "manual" })`），只测量请求发出到**收到完整 `302` 响应头且 `Location` 目标域名/参数校验通过**的端到端 TTFB（`time_starttransfer`）；绝不把第三方落地页或联盟跳转耗时混入 Tracker 指标。
- **分层分组与样本量**：
  - 维度：**地区**（至少 2 个目标买量地区，如 US / EU 或 SG）× **路径**（`direct_302` / `emdash_go_bridge`）× **冷热状态**（`cold`：首次冷启动或缓存失效首击；`warm`：热路径稳态）；
  - 每组样本量 **≥ 200** 次有效 302 请求；分别输出 `P50 / P95 / P99` 与 Worker 侧 `Server-Timing: worker;dur`，禁止冷热混算掩盖尾延迟。

#### 指标 B：热路径缓存命中率 `> 98%`

- **数据源**：
  - 持久化缓存遥测：`CACHE_AE`（数据集 `keitaro_cache_events`，`index1 = '__cache'`，`index2 = layer`，`blob1 = outcome` 为 `hit|miss|bypass`，`blob2 = cohort` 为 `memo|cache|kv|d1`，对齐 `src/lib/cache-telemetry-ae.ts` 与 `src/lib/cache-hitrate-query.ts`）；
  - 点击侧交叉校验：`CLICK_AE`（数据集 `keitaro_click_events`，`blob20` 即 `contextJson` 中的 `cfgSrc`、`capSrc`、`d1From`，对齐 `src/routes/click.ts`）。
- **分层统计要求**：
  - 按层独立输出 `L0 (memo)`、`L1 (Cache API / cache)`、`KV (kv)` 与 `回源 D1 (d1)` 占比；
  - 单独披露 `isolate_first_click`（冷启动）与配置变更失效后首击的回源占比，**严禁将冷启动与稳态合并或省略 D1 回源占比**。
  - 参考 AE SQL 核验口径：
    - 稳态热路径命中率 = `(memo + cache + kv) / (memo + cache + kv + d1)`；
    - 边缘零中心回源率（L0+L1）= `(memo + cache) / total`；同时核对 `CACHE_AE` 的 `hits / (hits + misses)` 与 `missBySource.{d1, cache, kv, other}`。

#### 指标 C：除去后台请求外 `≤ 2 req/click` Cloudflare Workers 账单额度消耗

- **精确账单拆解公式**：

  $$\text{Workers Billed Requests / Click} = \underbrace{1}_{\text{Edge Worker fetch}} + \underbrace{N_{\text{DO}}}_{\le 1\text{（按需单次合并 DO 调用）}} + \underbrace{N_{\text{SB}}}_{0\text{（直跳）；}1\text{（仅 EmDash 桥接入口）}}$$

  - **直跳主路径（`/c/*` → 302）稳态预算**：
    1. **Edge Worker 主请求**：固定 `1 req/click`；
    2. **Durable Object 子请求（`N_DO`）**：
       - 默认 `edge` / 边缘签名 Cookie 判重命中 / 静态 Bot 短路 / 非高水位 Offer Cap：**`0` 次 DO RTT**（总计 **`1 req/click`**）；
       - 仅当开启强一致判重（`exact` / `bindVisitors` / `uniqueness` 过滤 / 跨 Campaign 转走）或高水位 Offer Cap 原子预留时，允许**至多 `1` 次合并 DO 调用**（总计 **`≤ 2 req/click`**）；
       - 严禁单次点击散落多次访问 `UniqueShard` + `GlobalUniqueShard` + `ClickContextShard` 导致 `> 2 req/click`。
    3. **D1 / AE / KV 零额外同步成本**：
       - **0 次同步 D1 读**（配置与容量均命中 L0 `memo` / L1 `Cache API` / KV）；
       - **0 次同步 AE SQL 查询**（点击落盘仅走非阻塞 `CLICK_AE.writeDataPoint` / `CACHE_AE.writeDataPoint`，不计入额外 Worker 请求）；
       - **KV 读优先被 L0/L1 吸收**（仅 L1 过期/未命中时回源 KV，受 `CLICK_CONFIG_CACHE_TTL` 单一真源治理）；
       - 任何异步上下文落盘必须受 `stateTier` 裁剪并放 `waitUntil`，且纳入 DO 请求上限核算。

- **最小验证探针脚本须采集与核验的字段**：

| 核验字段 | 来源（现役实现 / Phase 3 探针扩展） | 合格阈值（稳态热路径） |
|---|---|---|
| `Server-Timing` | HTTP 响应头（`worker;dur`, `ph-*`, `cfg-src:*`, `cap-src:*`, `state-tier:*`） | `worker;dur` 与客户端 P95 趋势一致；无 `cfg-src:d1` / `cap-src:d1` |
| `cache_source` | `Server-Timing` `cfg-src:<memo\|cache\|kv\|d1>` & `cap-src:<none\|memo\|cache\|kv\|d1>` + `CLICK_AE.context.cfgSrc/capSrc` | 稳态 `d1` 占比 `< 2%`（命中率 `> 98%`） |
| `d1_reads` | `CLICK_AE.context.d1From`（空 = 0 回源）及开启诊断头时的 `x-d1-usage` / `Server-Timing: db;desc="q=.. r=.. w=.."` | 稳态 `= 0` |
| `kv_reads` | `CACHE_AE`（`blob2='kv'`）及探针单点击计数扩展 | 稳态每千点击回源受 TTL 控制，L0+L1 吸收绝大部分读 |
| `do_calls` | `CLICK_AE` `d15`（`uniqueMs`）+ `state-tier` + Phase 3 探针单点击计数扩展 | 稳态每点击均值 `≤ 1`（含 Worker 主请求总计 `≤ 2 req/click`） |

- **Cloudflare Analytics / Workers Logs 账单核账步骤**：
  1. 选定静默验证窗口（如 15 分钟，记录精确 UTC 起止时间 `T0..T1`），隔离测试 Campaign ID 并停止期间一切后台 Cron / Admin 批量脚本干扰；
  2. 通过探针向目标 Campaign 发射 `N ≥ 200` 次稳态点击（按地区 × 路径分组），记录实际发出请求数 `N_sent`；
  3. 核对三处真实账单/遥测口径并填入证据表：
     - **Cloudflare Dashboard / GraphQL Analytics（Workers Invocations）**：读取 `keitaro-benchmark-cf` 在 `T0..T1` 的总 `requests`（扣除同期 `/api/admin/*` 与 Cron 触发数 `N_bg`）得到 `Worker_req`；
     - **Cloudflare Durable Objects Analytics**：读取 `UniqueShard` / `GlobalUniqueShard` / `ClickContextShard` 在 `T0..T1` 的总 `requests` 得到 `DO_req`；
     - **Workers Logs / `CLICK_AE` / `CACHE_AE`**：读取同期该 Campaign 的 `clicks` 数、分层 `cfgSrc`/`capSrc` 分布、`d7` P95 与 `d14..d16` 分段耗时；
  4. 计算 **`(Worker_req + DO_req) / N_sent`**，必须满足 **`≤ 2.0 req/click`**（直跳无强一致 DO 场景应接近 `1.0 req/click`），且实测客户端 302 P95 `< 150ms`、缓存命中率 `> 98%` 同步成立，方可判定通过。

### 3.2 SSOT + Ports & Adapters 埋点规范与字段映射总表

为确保 `/api/v1/*` 控制/数据接口与 `/c/*` 点击热路径使用同一套可验证的观测语言，下表汇总已落地的结构化埋点真源映射：

#### A. `/api/v1/*` 接口遥测（SSOT：`src/lib/v1-contracts.ts` · `src/routes/v1/index.ts`）

- **结构化日志事件名**：`v1_api_telemetry`（经 `V1TelemetryPort.emitEvent` 输出，严禁包含 API Key、Authorization 头或原始 PII）
- **通用字段**：`event`, `route`, `status`, `scope`（`ServiceApiScope | "anonymous"`）, `actorTrace?`, `totalMs`, `stages`（`<stage>_ms`）, `meta?`（`replayed`, `dryRun`, `fxComplete`, `safeForAutoOptimize`, `blockReasons`, `unmappedRows`）
- **标准 `Server-Timing` 阶段映射（对齐 `V1_TELEMETRY_STAGES`）**：

| `V1_TELEMETRY_STAGES` | `Server-Timing` 令牌 | `v1_api_telemetry.stages` 键 | 覆盖端点与含义 |
|---|---|---|---|
| `auth` | `v1-auth;dur=<ms>` | `auth_ms` | 全部 V1 端点：SHA-256 查 `service_api_keys` / `external_api_keys` 与 scope 校验耗时 |
| `validate` | `v1-validate;dur=<ms>` | `validate_ms` | `analytics/query`, `costs/ingest`, `audit/:agentRunId`：请求头与 Zod Schema 校验耗时 |
| `query` | `v1-query;dur=<ms>` | `query_ms` | `analytics/query`, `audit/:agentRunId`：经 `V1AnalyticsPort` / `V1AuditPort` 查询 D1/AE 耗时 |
| `plan` | `v1-plan;dur=<ms>` | `plan_ms` | `costs/ingest`：经 `V1CostIngestPort` 查 `external_bindings`、去重拆分与构造语句耗时 |
| `quality_gate` | `v1-quality-gate;dur=<ms>` | `quality_gate_ms` | `analytics/query`：`evaluateProfitDataQuality` 汇率/成本/成熟度闸门裁决耗时 |
| `commit` | `v1-commit;dur=<ms>` | `commit_ms` | `costs/ingest`：`executeIdempotentWrite`（幂等检查 + 单批原子提交/回放/Dry-Run）总耗时 |
| `total` | `v1-total;dur=<ms>` | `total_ms` | 全部 V1 端点（含 401/403 拒签）：端到端 Worker 处理耗时 |

#### B. 点击热路径遥测（SSOT：`src/routes/click.ts` · `src/lib/ae.ts` · `src/lib/cache-telemetry-ae.ts`）

| 观测维度 | 响应头 `Server-Timing` | 诊断日志 `click-timing`（`CLICK_TIMING_LOG=true`） | `CLICK_AE` / `CACHE_AE` 持久化列 |
|---|---|---|---|
| Worker 首跳总耗时 | `worker;dur=<ms>` | — | `CLICK_AE.double7`（`bridgeTimeMs`，与 `worker;dur` 严格同源） |
| 阶段检查点 | `ph-start`, `ph-config-loaded`, `ph-pre-uniqueness`, `ph-post-uniqueness`, `ph-pre-capacity-offer`, `ph-post-capacity-offer` | `phase`, `ms` | `CLICK_AE.double14`（`configMs`）, `double15`（`uniqueMs`）, `double16`（`capacityMs`） |
| 最终状态与动作 | HTTP Status | — | `CLICK_AE.double11`（`httpStatus`）, `double12`（`botScore`）, `double13`（`outboundActionCode`） |
| 路由与容量缓存来源 | `cfg-src:<memo\|cache\|kv\|d1>`, `cap-src:<none\|memo\|cache\|kv\|d1>`, `d1-live-config;dur=<ms>` | `phase="d1-live-config"` | `CLICK_AE.blob20`（`context.cfgSrc`, `context.capSrc`, `context.d1From`）+ `CACHE_AE`（`index1='__cache'`, `blob1=hit\|miss\|bypass`, `blob2=memo\|cache\|kv\|d1`） |
| 点击状态分档 | `state-tier:<edge\|tracked\|exact>` | — | `CLICK_AE.blob20`（`context.stateTier`） |
| 诊断期 D1 用量 | `db;desc="q=.. r=.. w=.."`（携带诊断头时） | — | 配合 `x-d1-usage` 头用于单次探针核对 0 D1 读 |
