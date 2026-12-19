# Web 性能监控与着陆页行为分析双阶段设计（Issue #1561）

> **状态**：待评审确认 · **日期**：2026-12-16 · **关联 Issue**：[#1561](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1561)

---

## 1. 背景、目标与非目标

### 1.1 意图与背景
流量追踪平台需要同时看清**链路性能**与**着陆页真实体验**：
1. 服务端 302 跳转边缘耗时（`bridgeTimeMs` / `ttbAvg`）已在线上采集，但缺少着陆页真实浏览器体验（TTFB、LCP、CLS、FCP、INP）的小时级历史沉淀与多维下钻。
2. 未来需要在着陆页（含本系统托管的 `landing-site` 与独立部署在另一 Cloudflare Worker 上的 **EMDASH**）部署轻量 JS 探针，实现用户交互行为（硬跳出、停留时长、滚动深度、微转化）与前端性能的统一全量上报。

为避免一次性铺开过大、且考虑到着陆页 JS 探针本身即可合并上报性能与行为，本设计拆分为**两个独立阶段**：
- **Phase 1（本次实施）**：接入 **Cloudflare 原生 Web Analytics（RUM）** + 既有 302 `ttbAvg`，每小时同步至 D1 物化表 `rum_vitals_hourly`，并将性能指标整合进系统所有趋势与报表入口（`Trends`、`Create Report`、实体列表页、`Dashboard`）。
- **Phase 2（本次仅预留接口与契约，暂不实现）**：构建 `POST /api/rum`、`RUM_AE` 与着陆页轻量探针，支持 `landing-site`（同源）与 `EMDASH`（跨站 CORS）接入，复用 Phase 1 的 D1 Schema 与报表列体系。

### 1.2 Goals
- **Phase 1**：
  1. 新增 D1 小时物化表 `rum_vitals_hourly`（`migrations/0080_rum_vitals_hourly.sql`），永久留存按小时 + 多维度的 Web 性能分位数与样本数。
  2. 在 `src/cron.ts` 每小时任务中增量同步 Cloudflare GraphQL RUM 数据（3 小时回看窗口吸收延迟），完成 `/c/:id` 与 `(request_host, request_path)` 到 `campaign_id` / `landing_id` 的归因回填。
  3. 抽出统一的 D1 性能查询合并层，将 `ttfbP75`、`lcpP75`、`clsP75`、`inpP75`、`fcpP75`（以及补齐 `Trends`/`Dashboard` 缺失的 `ttbAvg`）接入：
     - `Trends`（时间趋势 + 维度趋势）
     - `Create Report`（自定义多维报表、指标目录、自定义公式、CSV 导出）
     - 实体列表页（`Campaigns`、`Landings` 等指标列，沿用 `ttbAvg` 模式）
     - `Dashboard`（概览性能指标卡 + 趋势图可选指标）
  4. 为 Phase 2 在 `shared/` 与 D1 表结构中预留清晰、向后兼容的接口契约。

### 1.3 Non-Goals & Anti-Goals
- **Non-Goals（Phase 1 不做）**：
  - 不在本阶段修改 `wrangler.jsonc` 新增 `RUM_AE` / `RUM_RATE_LIMITER` 线上绑定（待 Phase 2 实施时再加，避免空数据集与预览环境同步负担）。
  - 不在本阶段实现 `POST /api/rum` 端点、不向 `landing-site` 或 `EMDASH` 注入行为探针 JS。
  - 不在 Phase 1 建设 `lp_behavior_hourly` 及飞书低质发布商自动预警（留待 Phase 3 / Phase 2 之后）。
- **Anti-Goals（严禁踩踏）**：
  - 严禁在 `/c` 302 热路径增加同步 D1 / 外部 API 查询（保持 P95 < 200ms 约束）。
  - 严禁在报表请求链路实时请求 Cloudflare GraphQL API（必须读本地 D1 `< 10ms`）。
  - 严禁向 `CLICK_AE`（`keitaro_click_events`，20 blobs 已满）追加行为字段或额外行（避免污染 `COUNT()` 点击口径）。

---

## 2. 仓库现状核查与硬约束

核查当前主仓（基线 `migrations/0079_conversion_backfill_state.sql`），需特别注意以下事实与架构红线：
1. **迁移号起点**：当前最新迁移为 `0079`，本设计对应迁移为 `0080_rum_vitals_hourly.sql`（非原 Issue 草案的 `0085`）。
2. **既有基建**：
   - `CF_API_TOKEN` / `CF_ACCOUNT_ID` 凭据体系已存在于 `src/lib/domain-orchestration.ts`（`CF_API_TOKEN | CF_DOMAIN_TOKEN | CLOUDFLARE_API_TOKEN` 与 `CF_ACCOUNT_ID | CLOUDFLARE_ACCOUNT_ID`）。
   - `src/cron.ts` 每 5 分钟触发一次，小时任务在 `:05` 分执行，具备 `runWithTimeout`（20s）超时隔离。
   - `CLICK_AE` 的 `double7`（`bridgeTimeMs`）与 `ttbAvg` 已在 `src/lib/report.ts`、`src/lib/report-object.ts`、`web/src/lib/report-catalog.ts`、`web/src/lib/entity-ui.ts` 中运行。
3. **仓库硬不变量（`AGENTS.md`）**：
   - D1 唯一入口：`src/infra/db/`（禁止裸 `.prepare/.batch`）。
   - D1 迁移：expand-only（只增不删改）。
   - 管理端路由：`/api/admin/*` 仅在 `src/app.ts` 经 `requireAdmin` 挂载；SPA 安全头禁 `unsafe-inline`（`src/app.ts` 已放行 `static.cloudflareinsights.com` / `cloudflareinsights.com`）。
   - 读写对称：平均值/分位数指标不参与汇总行求和（参考 `entity-metrics.ts` 中 `ttbAvg` 返回 `null`）。

---

## 3. 备选方案对比与选型

| 维度 | **方案一：Cron 直写 D1 物化表 + 统一报表合并层（已选）** | 方案二：Cron 写 `RUM_AE` 再由 Rollup 聚合进 D1 | 方案三：报表查询实时调 CF GraphQL API |
| :--- | :--- | :--- | :--- |
| **查询延迟** | 本地 D1 `< 10ms`，可预测 | 本地 D1 `< 10ms` | 外部 API `200-1000ms+`，受限流与抖动影响 |
| **AE 限制风险** | 无（Phase 1 不写 AE） | **高**：AE 单次请求最多 25 Data Points，Cron 批量维度组合直接超限 | 无 |
| **数据保真度** | 保留 CF 原始分位数 + 样本数加权聚合 | 二次写入 AE 会丢失或扭曲原生分位数 | 保留原生分位数，但受限于 CF 短期保留窗口 |
| **历史留存** | D1 永久留存，支持跨月/跨年趋势 | 永久留存 | 受限（通常 30 天内） |
| **结论** | **采用** | 淘汰 | 淘汰 |

---

## 4. Phase 1 详细设计：CF 原生 RUM 接入与全报表整合

### 4.1 D1 物化表：`migrations/0080_rum_vitals_hourly.sql`

```sql
CREATE TABLE IF NOT EXISTS rum_vitals_hourly (
  hour_utc TEXT NOT NULL,                  -- 'YYYY-MM-DDTHH:00:00Z'
  source_kind TEXT NOT NULL DEFAULT 'cf_rum', -- 'cf_rum' | 'lp_beacon'（Phase 2 预留）
  request_host TEXT NOT NULL,
  request_path TEXT NOT NULL DEFAULT '',
  campaign_id TEXT NOT NULL DEFAULT '',    -- 归因成功填 ID，未匹配为空串 ''
  landing_id TEXT NOT NULL DEFAULT '',     -- 归因成功填 ID，未匹配为空串 ''
  country TEXT NOT NULL DEFAULT '',        -- ISO 2 位大写（如 'US'）
  device TEXT NOT NULL DEFAULT '',         -- 归一化为平台口径（Desktop/Mobile/Tablet/Other）
  browser TEXT NOT NULL DEFAULT '',
  samples INTEGER NOT NULL DEFAULT 0,      -- 用于跨桶加权聚合权重
  ttfb_p50_ms INTEGER,
  ttfb_p75_ms INTEGER,
  lcp_p75_ms INTEGER,
  cls_p75 REAL,                            -- CLS 为无量纲小数（如 0.085）
  inp_p75_ms INTEGER,
  fcp_p75_ms INTEGER,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (hour_utc, source_kind, request_host, request_path, country, device, browser)
);

CREATE INDEX IF NOT EXISTS idx_rum_vitals_hour_campaign
  ON rum_vitals_hourly (hour_utc, campaign_id) WHERE campaign_id != '';

CREATE INDEX IF NOT EXISTS idx_rum_vitals_hour_landing
  ON rum_vitals_hourly (hour_utc, landing_id) WHERE landing_id != '';

CREATE INDEX IF NOT EXISTS idx_rum_vitals_hour_host
  ON rum_vitals_hourly (hour_utc, request_host);
```

> **关键设计点**：
> - 主键包含 `source_kind`，保证 Phase 1 的 `cf_rum` 与 Phase 2 的 `lp_beacon` 可以在同一张物化表中并存、对比或按优先级合并，互不覆盖。
> - 唯一主键不依赖 `campaign_id` / `landing_id`（避免归因规则调整后重跑 Cron 产生重复行），通过 `ON CONFLICT(...) DO UPDATE SET ...` 幂等覆盖。

### 4.2 Cron 同步与归因：`src/lib/cf-rum-sync.ts`

1. **调度与开关**：
   - 接入 `src/cron.ts` 每小时任务（与既有 rollup 对齐，受 `runWithTimeout` 保护）。
   - 凭据缺失（`CF_API_TOKEN` / `CF_ACCOUNT_ID` 未配置）或显式关闭（可选环境变量 `CF_RUM_SYNC_ENABLED === "off"`）时安全跳过并打结构化日志，不阻塞其他 Cron 任务。
   - 可选白名单 `CF_RUM_SITE_TAGS`（逗号分隔）：未配置时拉取账号下全部 Web Analytics 数据；配置时仅拉取指定 `siteTag`。
2. **Cloudflare GraphQL 拉取与单位换算**：
   - 请求 `https://api.cloudflare.com/client/v4/graphql`，查询 `viewer.accounts(filter: { accountTag: $accountId }) { rumWebVitalsEventsAdaptiveGroups(...) }`，回看最近 **3 个完整小时**（与 `ROLLUP_LOOKBACK_HOURS` 一致）。
   - **单位与空值规则（关键）**：CF GraphQL 时间类分位数返回单位为**微秒（µs）**，入库前必须 `Math.round(us / 1000)` 转为毫秒（`ms`）；任何负值或非有限值一律转为 `null`（不可用），禁止写成 `0`。`cls_p75` 保留浮点原值（负值转 `null`）。
   - 分页/截断保护：若单小时返回行数达到 GraphQL `limit`（如 `10000`），按时间切片细分或记录告警日志，避免静默丢数据。
3. **维度归一化与归因回填**：
   - `device` / `country` / `browser` 复用平台既有归一化口径，确保与点击报表 `groupBy` 键一致。
   - **归因优先级**：
     1. 若 `request_path` 命中 `/c/:id` 或 `/c/:slug`（本地直出落地页场景），解析并反查 `campaigns` 得到 `campaign_id`（及关联 `landing_id`）。
     2. 否则用 `(request_host, request_path)` 匹配 D1 中的 `domains` / `landings`（含 `landing_domain_aliases` 与 `landing_routing_rules`）回填 `landing_id`；若该落地页唯一绑定或主关联至某 `campaign_id`（或通过路径规则唯一识别），回填 `campaign_id`。
     3. 未匹配到任何实体的流量仍保留 `(request_host, request_path)` 入库，保证在 `Trends` / `Create Report`（按 Host/Path）及 `Dashboard` 全局视图中可见。

### 4.3 后端统一查询与合并层：`src/lib/rum-vitals-query.ts`

抽出单一公共查询模块，避免 4 套 UI 各自写 SQL：
- **加权聚合口径**：跨行/跨小时合并时，对每个非 `null` 分位数按 `samples` 加权平均：
  $$\text{Metric}_{\text{agg}} = \frac{\sum (\text{metric}_i \times \text{samples}_i)}{\sum \text{samples}_i \text{ (where } \text{metric}_i \text{ is not null)}}$$
  （`clsP75` 保留 3 位小数，其余毫秒指标取整 `Math.round`；若分母为 0 则返回 `undefined` / `null`）。
- **默认来源优先级**：当同时存在 `source_kind` 时，Phase 1 默认读 `'cf_rum'`（预留 `sourceKind?: 'cf_rum' | 'lp_beacon' | 'auto'` 参数，Phase 2 启用 `'auto'` 优先全量 `lp_beacon`）。
- **各后端入口接入**：
  1. **Trends & Create Report**（`src/lib/report.ts`、`src/lib/report-over.ts`、`src/lib/report-object.ts`、`src/routes/report.ts`）：
     - 时间趋势（`month` / `weekday` / `day` / `hour`）与维度趋势（`report-dimension`）：合并 `ttfbP75`、`lcpP75`、`clsP75`、`inpP75`、`fcpP75`、`rumSamples` 以及既有 `ttbAvg`。
     - **绕过 AE 90 天截断**：`rum_vitals_hourly` 查询使用未截断的完整 `requestedSince`（不随 `AE_RETENTION_DAYS` 截断），时间序列与分组报表在时间桶上采用**全外连接（Full Outer Join）**，使超过 90 天的历史性能趋势仍可完整展示（90 天前的点击/转化指标展示为空/`—`）。
     - **分组报表（`Create Report`）与 `Host / Path` 维度规则**：支持按 `campaign`、`landing`、`country`、`device`、`browser` 与点击数据左连接合并；由于 `CLICK_AE` 无 `request_host` / `request_path` 列，当用户在 `Create Report` 中选择 `Host`（`rumHost`）或 `Path`（`rumPath`）分组时，查询自动切为 **RUM 专属模式**——通过 `shared/report-capabilities.ts` 将点击/转化/成本指标标为不可用（`—`）并禁用 AE 专属维度（`offerId`、`sourceId`、`subId1~5` 等），同时允许自由组合 `campaign`、`landing`、`country`、`device`、`browser` 与时间分组。
  2. **实体列表页**（`src/routes/stats.ts` / 实体统计接口）：
     - 按 `campaign_id` 与 `landing_id` 批量查询区间内加权 `ttfbP75`、`lcpP75`、`clsP75`、`inpP75`、`fcpP75`，并入实体 stats 返回对象。
  3. **Dashboard**（`src/routes/dashboard.ts` / `dashboard-bootstrap`）：
     - 返回区间汇总性能指标（`ttfbP75`、`lcpP75`、`clsP75`、`inpP75`、`fcpP75`、`ttbAvg`）以及按小时/天时间序列点，供首页指标卡与趋势图切换消费。

### 4.4 前端全平台整合

1. **共享指标目录与阈值契约**：
   - 在 `shared/report-capabilities.ts`（或 `shared/custom-metrics.ts`）与 `web/src/lib/report-catalog.ts` 注册新指标：
     - `ttfbP75`（TTFB P75, ms — 绿 `≤800` / 黄 `≤1800` / 红 `>1800`）
     - `lcpP75`（LCP P75, ms — 绿 `≤2500` / 黄 `≤4000` / 红 `>4000`）
     - `clsP75`（CLS P75 — 绿 `≤0.1` / 黄 `≤0.25` / 红 `>0.25`）
     - `inpP75`（INP P75, ms — 绿 `≤200` / 黄 `≤500` / 红 `>500`）
     - `fcpP75`（FCP P75, ms — 绿 `≤1800` / 黄 `≤3000` / 红 `>3000`）
     - `rumSamples`（RUM 样本数，整数）
   - `web/src/lib/entity-metrics.ts`：以上 5 个分位数指标在**汇总行（Totals）返回 `null`**（与 `ttbAvg` 一致，禁止对分位数求和）。
   - `web/src/lib/column-auto-width.ts` & i18n（`zh-CN.json` / `en-US.json`）补齐列宽与双语文案。
2. **四大页面落地**：
   - **`Trends.tsx`**：时间序列图表指标选择器与明细表列目录新增 `TTFB P75`、`LCP P75`、`CLS P75`、`INP P75`、`FCP P75`、`TTB Avg`；维度趋势同步开放；CSV 导出自动包含已选性能列。
   - **`CreateReport.tsx`**：`ColumnPicker` 与 `custom-metrics` 公式引擎开放上述字段；支持 `Campaign`、`Landing`、`Country`、`Device`、`Browser` 及 `Host / Path` 下钻。
   - **实体列表页（`entity-ui.ts`）**：`Campaigns` 与 `Landings` 列表新增性能列（`ttfbP75`、`lcpP75`、`clsP75`、`inpP75`、`fcpP75`，`defaultVisible: false` 避免拥挤，用户可在列选择器开启并持久化偏好；`ttbAvg` 保持现有配置）。
   - **`Dashboard.tsx`**：新增「Web 性能摘要」紧凑指标组（展示 `TTB Avg`、`TTFB P75`、`LCP P75`、`CLS P75` 及阈值状态色），并在主趋势图指标下拉中开放性能曲线切换。

---

## 5. Phase 2 架构与接口预留（暂不实现）

Phase 2 将在着陆页部署轻量 JS 探针（`< 2KB`），覆盖两类托管形态：**本机 `landing-site`** 与 **独立 Cloudflare Worker 上的 `EMDASH`**。Phase 1 通过以下预留确保无缝衔接：

### 5.1 统一上报契约：`shared/rum-contract.ts`（Phase 1 先落类型定义）
定义 `LpRumPayloadV1`（版本字段 `v: 1`，对应未来 `RUM_AE` 的 `blob1 = "lp_behavior_v1"`）：
- **关联上下文**：`clickId?`、`campaignId?`、`landingId?`、`host`、`path`、`subId1?` ~ `subId3?`、`sourceKind: "lp_beacon"`。
- **行为快照**：`dwellMs`（前台有效停留）、`maxScrollPct`、`isHardBounce`（`dwellMs < 2000 && !ctaClicked && maxScrollPct < 10`）、`isEngaged`、`ctaClicked`、`touchCount`、`scrollCount`、`clickCount`。
- **同页 Web 性能（一次上报合并带回）**：`ttfbMs?`、`lcpMs?`、`cls?`、`inpMs?`、`fcpMs?`（通过 browser `PerformanceObserver` 采集，与行为同包发送）。

### 5.2 双宿主（`landing-site` vs `EMDASH`）接入模式预留
| 维度 | 宿主 A：本机 `landing-site` | 宿主 B：外部 Worker `EMDASH` |
| :--- | :--- | :--- |
| **探针注入方式** | 服务端渲染链路（`src/lib/landing-delivery-runtime.ts`）自动内联 `<script>` 并传入 `clickId`/`campaignId`/`landingId` | `EMDASH` Worker 模板或中间件引入轻量 SDK / 内联片段，从 URL/Cookie 读取 `clickId` 与落地页标识 |
| **上报端点与 CORS** | 同源 `navigator.sendBeacon("/api/rum", ...)` | 跨站 `navigator.sendBeacon("https://p.isuyee.com/api/rum", ...)`（需预留 `Access-Control-Allow-Origin` 白名单校验，允许已登记的 `domains`/`landings` Origin） |
| **防刷与归因校验** | 同源 + `RUM_RATE_LIMITER` + `clickId` 签名/格式校验 | 预留**站点 Key（`siteKey`）或短期 HMAC Token** 校验 + `RUM_RATE_LIMITER`，拒绝未授权第三方域名伪造写入 |
| **D1 落点** | 经 `RUM_AE`（`keitaro_rum_events`）写入后由 Cron 聚合进 `rum_vitals_hourly`（`source_kind = 'lp_beacon'`）+ Phase 3 `lp_behavior_hourly` | 与宿主 A 完全一致，报表层零感知差异 |

---

## 6. 留给实施计划（Builder）确认的细节

以下实现细节可在制定实施计划时直接依据代码与 Cloudflare 实时 schema 确定：
1. **CF GraphQL 精确字段名核验**：实施 `cf-rum-sync.ts` 前，通过 CF GraphQL introspection 核实 `AccountRumWebVitalsEventsAdaptiveGroupsDimensions` 与 `Quantiles` 的准确字段名（如 `datetimeHour`、`requestHost`、`requestPath`/`pagePath`、`interactionToNextPaintP75` 等）。
2. **`Create Report` 的 Host/Path 维度键命名**：复用现有 `domain` 维度还是新增 `rumHost` / `rumPath` 维度（需检查 `shared/option-registry.ts` 与 `report.ts` 现有维度枚举）。
3. **测试策略**：`cf-rum-sync.ts` 使用 mock GraphQL 响应覆盖微秒→毫秒换算、负值转 `null`、3h 幂等 UPSERT 与归因逻辑；前端覆盖 `entity-metrics.test.ts` 汇总行 `null` 契约与 `Trends`/`CreateReport`/`Dashboard` 定向测试。
