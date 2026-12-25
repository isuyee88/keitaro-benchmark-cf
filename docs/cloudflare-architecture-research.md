# Cloudflare 架构研究报告：Keitaro 级自托管流量跟踪器

> [!NOTE]
> **部分结论已由新架构取代（2026-12-25）**：本文撰写于 2026-11-03，其中「单 Worker 全量部署」「`ct3` token」「旧单体 KV 缓存」已被 Issue #1899 的**双 Worker 物理拆分（Worker A 数据面 + Worker B 控制面）、`livecfg:v3` 单轨共享块、`ipdb:flat:v4` 二进制快照与 `ClickEventSink` 异步落盘**取代。当前生产架构、参数归属与防错配规则请以 [**`docs/dual-worker-hot-path-architecture.md`**](dual-worker-hot-path-architecture.md) 为准。

日期：2026-11-03。研究对象：Cloudflare Workers 平台上的 Click/Conversion/Reporting 三层架构。所有平台行为均已对照官方文档（developers.cloudflare.com，以 `/index.md` 版本核对），不确定处显式标注。

**结论先行（ONE recommended stack）**：

| 层 | 选型 |
|---|---|
| 点击热路径 | Worker (Hono) + **Analytics Engine writeDataPoint**（无阻塞点击持久化）+ **签名 click token（ct3）无状态归属** + DO 做唯一性去重（campaign 分片）+ 302 |
| 转化热路径 | Worker + **D1 事务物化**（conversions + 回填 click 归档行）+ `INSERT ... ON CONFLICT DO NOTHING` 幂等 + HMAC 验签 |
| 报表层 | 查询期 = **AE SQL API**（近 3 个月）+ **D1 rollup 汇总表**（长期/精确数）+ 按小时 cron AE→D1 rollup |
| 配置/实体 | D1（campaigns/flows/offers/sources/domains/users…）+ KV 缓存读密集配置 |
| SPA 托管 | **Workers Static Assets**（单 Worker，不用 Pages） |
| 部署 | 单 modular Worker + D1 migrations + DO migration classes；staging env 隔离资源 |

这个栈与现有 `D:\suyee\cloudflare\cftracking` 的实现方向**一致**（CLICK_AE_ONLY、ct2/ct3 token、UNIQUE_DO、每小时 AE→D1 rollup 均已在线上运行），本文主要为该模式补齐官方依据、边界条件与 scale-out 判据，并明确建议砍掉/合并的部分。

---

## 1. 推荐原语映射（按层）

### 1.1 为什么点击不进 D1（数据层核心决策）

D1 的官方吞吐模型是硬约束：每个 D1 数据库本质上是**单线程、逐条处理查询**的（底层就是一个 Durable Object）——"If your average query takes 1 ms, you can run at most 1,000 queries per second"（https://developers.cloudflare.com/d1/platform/limits/ ）。写入还需跨多位置持久化，"INSERT or UPDATE can take several milliseconds"。Keitaro 级点击流（10M/天 ≈ 116/s 峰值 500+/s）把每次点击都 INSERT 进 D1 会：(a) 打满单库吞吐队列直至返回 "overloaded" 错误；(b) 在 Workers Free 计划下直接撞日配额——2026-09-01 起 D1 免费档日读 500 万行/日写 10 万行**硬失败**（https://developers.cloudflare.com/d1/platform/pricing/ ；https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/ ）。付费档写也不便宜：$1.00/百万行（点击+回填行双倍计数）。

所以推荐与 cftracking 现行 `CLICK_AE_ONLY=true` 相同的判定：**点击事件只写 AE，转化才在 D1 物化点击行 + 转化行**。

**AE 官方行为**（https://developers.cloudflare.com/analytics/analytics-engine/limits/ ）：
- 每次 `writeDataPoint`：≤20 blobs、≤20 doubles、1 index（≤96 字节）；blob 总量 ≤16 KB；单次 Worker invocation ≤250 个 data point。
- **保留期固定 3 个月**，无法延长（文档原文 "Data written to Workers Analytics Engine is stored for three months"，仅建议去 Discord 表达需求）。
- **写路径是 fire-and-forget**：`writeDataPoint()` 是同步本地缓冲，不阻塞请求——这是它成为点击热路径首选的根本原因。
- 价格（目前未实际计费，官方"priced in advance"）：Paid 档 1000 万 data points/月 + $0.25/百万；免费档 10 万/天。10M 点击/天 = 3 亿/月 ≈ **$72.5/月**（若开始计费）；100k/天落在免费档内（https://developers.cloudflare.com/analytics/analytics-engine/pricing/ ）。

**AE 硬限制对数据模型的影响**：40 个固定列（blob1-20/double1-20）意味着列布局是**合约**——cftracking 的 click-ae.service.ts 已采用 append-only blob 布局（blob1=事件族、blob9=域名、blob8=动作类型，只追加不重排，读者容忍短行），这是正确做法，继续沿用。查重大字段（UA 全文）不要进 AE 单列，16 KB blob 上限够用但查询代价高。

**KV / R2 / DO 在数据层的分工**：
- **D1**：实体表（campaigns/flows/landingPages/offers/trafficSources/affiliateNetworks/domains/users/blacklist/whitelist/abTests — cftracking 001-032 号迁移已建全）+ conversions 物化 + `click_rollups` 汇总 + `id_counters`。利用 `batch()` 合并语句减少 per-request 开销（官方明确建议：https://developers.cloudflare.com/d1/worker-api/d1-database/#batch ）。
- **KV**：读密集、写稀少的配置缓存（landing page HTML、域名→campaign 映射、geo 数据快照）。**不可**用于强一致去重（见 §2）。
- **R2**：不在热路径。仅作冷归档导出（可选）：AE 3 个月后数据即消失，若运营需要 >3 个月点击明细，唯一途径是 cron 把明细行导出到 R2（免费出口带宽，$0.015/GB-月：https://developers.cloudflare.com/r2/pricing/ ）。默认不建——rollup 已覆盖报表需求。
- **DO**：唯一性去重 + 少量强一致计数（见 §2）。**不**作为点击写协调器——DO request 计费 $0.15/百万，每次点击加一跳 DO RPC 反而增加延迟与成本，AE 的写入路径本身已是零协调。

### 1.2 Queues vs DO alarms vs waitUntil

| 机制 | 官方行为 | 判定 |
|---|---|---|
| **ctx.waitUntil()** | Worker 返回后继续执行 promise，不阻塞响应；随 Worker 存活，进程崩溃即丢 | ✅ 点击路径首选：AE 写入本身同步完成，waitUntil 只用于 cookie 设置等辅助任务 |
| **Cloudflare Queues** | 至少一次投递；128 KB/消息、consumer batch ≤100、**5000 msg/s/queue**、保留 ≤14 天（https://developers.cloudflare.com/queues/platform/limits/ ） | ❌ 点击不进队列：AE 写入已零成本落盘，多一跳队列纯增加延迟且 5000/s 上限会成为新瓶颈。**保留给转化后处理**（成本同步、webhook 转发、规则引擎触发）——cftracking 已建 `cache-refresh-queue` producer，建议补 consumer 并扩展用途 |
| **DO alarms** | DO 内定时唤醒，适合每对象自调度 | ❌ 全局 rollup 用 cron 更简单；alarms 仅在 DO 内做 TTL 清扫时可选 |
| **Cron Triggers** | scheduled() 触发，cftracking 注释已确认其为唯一可靠触发源（曾因 crons 空段导致 rollup 停摆一个月） | ✅ 每小时 AE→D1 rollup + ROI 监控 + 成本同步 |

---

## 2. 唯一性/去重 + 有状态热计数

### 2.1 KV 为什么不行

KV 官方一致性模型：`get()` "may return stale values… writes or updates to the key made in other locations may take up to 60 seconds (or the duration of the cacheTtl) to display"（https://developers.cloudflare.com/kv/api/read-key-value-pairs/ ）；并发写同一 key "the last write will take precedence"（https://developers.cloudflare.com/kv/api/write-key-value-pairs/ ）。且 `expirationTtl` 最小 60 秒。

对去重这意味着：同一访客跨 PoP 的两次点击都会读到"未见过"→ **假阴性**（重复点击被计为 unique）。对广告报表这是**成本/收益失真**而非安全漏洞，量级取决于跨 PoP 重复率。cftracking 的注释也记录了免费档 KV 1000 writes/day 上限导致去重被迫改走 DO——这是真实约束。

**判定：KV 只做降级 fallback，不做主去重。**

### 2.2 推荐方案：DO（campaign 分片）+ 内存 LRU + SQLite 持久化

沿用 cftracking `UniquenessDurableObject` 模式，明确设计参数：

- **分片键** = `campaignId`（或 `campaignId:hourBucket`），天然把负载摊到每 campaign 一个 DO 实例；避免全局单点热 DO。
- **内存层**：constructor 内 `Map`（LRU 上限 ~5 万键，可调），命中即返回——DO 官方支持 in-memory state 且请求间保留（https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/ ）。
- **持久层**：SQLite-backed DO（免费档**只支持** SQLite 后端：https://developers.cloudflare.com/durable-objects/platform/pricing/ ）内存 miss 时查表 + 写表；重启后从 SQLite 重建 LRU。过期行靠 alarm 或懒删除清扫。
- **假阳性/假阴性容忍**：DO 是强一致单写者，**无跨地域竞态**——这正是选 DO 而非 KV 的理由。唯一残留竞态是同 visitor 并发双击（两个请求排队到同一 DO，第二个天然后到，仍判重）。唯一性方法沿用现有枚举（ip / ip_ua / cookie / fingerprint / parameter / none）。
- **成本**：Paid 档 DO request $0.15/百万。10M 点击/天 = 3 亿 DO 请求/月 ≈ **$45/月**（若开始计费）；100k/天 = 300 万/月，免费档 10 万/天请求内放不下（免费档 DO 上限 100,000 req/日）——注意免费档此场景会在 1k-10k 点击/天区间就触顶，**付费计划是该设计的前提**。

**备选否决记录**：Cloudflare Analytics Engine 不提供 unique 计数（`_sample_interval` 采样下 COUNT(DISTINCT) 不可靠，官方建议用 `SUM(_sample_interval)` 系加权聚合，见 https://developers.cloudflare.com/analytics/analytics-engine/sql-api/#sampling ）→ UC（unique clicks）必须由 DO/状态层在写入时判定，不能查询时算。

---

## 3. 聚合/rollup 与时序：AE vs D1 决策

### 3.1 AE 是什么、不是什么

AE SQL API 是**单数据集、单语句、必须带时间下界**的 ClickHouse 风格接口（https://developers.cloudflare.com/analytics/sql-api/limits/ ：1 语句/请求、10 KiB 语句长度、必须 timestamp 下界）。高流量时**写入侧和读取侧都可能采样**，采样率暴露在 `_sample_interval` 列，正确聚合要写 `SUM(_sample_interval * double1)`（https://developers.cloudflare.com/analytics/analytics-engine/sql-api/#sampling ）。

**AE 适合**（本产品内）：Clicks、UC 预判、CR、Cost/Revenue/Profit/ROI/EPC/CPC 的**近 3 个月**时序报表、Trends、Dashboard KPI 卡——全部是"按维度分组 + 加权聚合"查询，采样可接受（广告优化决策不需要逐点击精确）。
**AE 不适合**：① >3 个月历史（保留期硬顶）；② 需要逐点击精确审计/对账（采样 + 3 个月消失）；③ 与 conversions 的 JOIN 归因（单数据集限制，SQL API 明确 "Datasets per statement: 1"）。

### 3.2 推荐：双查询面 + cron rollup（= cftracking 现行架构的正式化）

```
                 ┌── 近实时报表（0-3个月）──→ AE SQL API（加权聚合）
点击 → AE ───────┤
                 └── 每小时 cron ──→ D1 click_rollups（日/hour × campaign/source/geo/device 汇总，精确、永久）
转化 → D1 conversions ──────────────→ 与 rollups JOIN 出 Confirmed/Profit/ROI 变体
长期明细（可选）→ cron 导出 → R2 Parquet/CSV（审计用，默认关闭）
```

D1 rollup 表按 cftracking 现有 `click_rollups` / `trafficSummary` 模式：预聚合行数 = 天数 × 维度组合，100M 点击/天也只产生 ~百万级 rollup 行/年，D1 完全扛得住（读走索引，rows read 可控）。**报表构建器查询路由**：时间窗 ≤3 个月且维度在 AE blob 布局内 → AE；>3 个月或需要与 conversions 精确 JOIN → D1 rollups。cftracking 已有 `report-ae-only` / `ae-query` / `click-rollup` / `subid-rollup` 服务，此判定应做成 `panel-data.provider.ts` 的统一路由层（已存在，保持）。

**否决 Timescale/ClickHouse on R2**：Cloudflare 上没有托管 ClickHouse；自建（容器/外部 VPS）违背"operator 全托管 + 最低成本"前提，且 rollup 方案已覆盖 95% 报表查询。仅在需要 ad-hoc 任意维度 OLAP >3 个月时重开此议题。

---

## 4. 去重/幂等设计（完整）

### 4.1 点击侧（uniqueness）
1. 请求进入 → 解析 alias → D1/KV 缓存取 campaign+flow 配置（KV LANDING_PAGE_CACHE，TTL 30-300s，配置允许短暂陈旧）。
2. **签名 token**：cftracking `click-token.ts` 的 ct3 方案是被低估的最优解——clickId/campaignId/offerId/landingId/variant/issuedAt 全部装进 HMAC-SHA256 签名的 base64url token（128-bit 截断签名、双密钥轮换、7 天有效期、常量时间比较）。**转化归属因此零存储**：postback 带回 token → 无状态验签即得归属，消灭了"每次点击写 KV clickctx"的成本。强烈建议作为正式设计而非开关。已知限制（token 不可撤销、payload 可读不可放敏感字段、平台截断 clickid 即 422）已在源码注释中如实记录，接受。
3. **唯一性**：按 campaign 配置的方法调 UNIQUE_DO（§2.2）；结果 `isUnique` 编进 AE double 列（UC 在 rollup 时 SUM）。
4. AE writeDataPoint（同步、不阻塞）→ 302 到 flow 目的地。总路径 = 1 次配置读（KV 热缓存）+ 1 次 DO RPC + AE 本地写 → **<50ms p95 可达**（cftracking 线上同构路径已运行；[未验证] 本报告未实测延迟，建议以 `wrangler tail` + req-audit 建基线）。
5. Cookie（visitorId）在 waitUntil 中 Set-Cookie，不阻塞 302。

### 4.2 转化侧（idempotency）
- Postback URL 携带 sub_id（= ct3 token 或 clickId）+ txid/event_id。
- **验签**：HMAC（cftracking 已有 `middleware/postback-security.ts`）；网络方密钥按 offer/network 配置存 Worker Secrets。
- **幂等**：D1 `conversions.conversionId UNIQUE` + `clickId UNIQUE`（010/011 迁移已建）→ `INSERT ... ON CONFLICT(conversionId) DO NOTHING`，返回 `meta.changes` 判断是否重复。**不需要 DO/队列**：D1 单写者模型天然串行化同 key 冲突。状态更新（pending→approved）用 `UPDATE ... WHERE status != 'approved'` 守护。
- 转化成功后：D1 物化 click 归档行（若 AE-only 模式下该点击尚无 D1 行）+ 更新 rollup 缓冲 + waitUntil 投递 Queues（成本同步、webhook、规则引擎）。

---

## 5. 静态资源 + 边缘缓存

- **Workers Static Assets**（`[assets]` 绑定，单 Worker 同时服务 SPA 与 API）：官方推荐取代 Pages 的新路径，单部署单元、免额外服务、与 Hono 同 Worker 共享 bindings。**不用 Pages**（Pages Functions 是旧范式，Cloudflare 自家迁移指南亦指向 Workers）。
- **Cache API / cacheTtl**：只对**读密集、容忍陈旧**的响应使用——LP HTML 预渲染（cftracking 已有 LANDING_PAGE_CACHE + LP 预渲染 cron）、geo 数据、报表聚合结果（ae-stats-cache 已做）。**不对**点击 302、postback 响应、任何鉴权 API 使用。
- KV for config：域名→campaign 热映射、bot 名单快照——命中边缘缓存后 <10ms 冷区 miss 也只回源一次。

## 6. 安全清单

| 项 | 方案 | 官方依据/说明 |
|---|---|---|
| SPA 认证 | JWT（现有 auth.service）+ Workers Static Assets 同源部署消除 CORS 面；API keys 走 `Authorization: Bearer` | — |
| 速率限制 | **Workers Rate Limiting binding**（per-path、per-customer；"approximate and apply separately in each Cloudflare location"，需严格全局限流用 WAF rate limiting rules）https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ | postback/click 端点分别设限 |
| Bot 治理 | blacklist/whitelist 表（已建）+ WAF managed rules + click 侧 UA/IP 启发（antiFraud 服务已有）；不开付费 Bot Management，用免费 WAF + 自建名单 | — |
| Postback 完整性 | HMAC-SHA256 签名（现有 postback-security 中间件）+ ct3 token 验签 + txid 幂等 | §4.2 |
| **开放重定向**（本产品核心风险：302 到任意 offer URL） | ① 只允许跳转到 `offers` 表登记的 URL（**禁止**从 query param 读目的地）；② alias→offerId 的映射只来自 DB；③ token 内不携带目的地 URL，只带 offerId；④ 对外域跳转可加 `Referer` 策略与 CSP `navigate-to`（浏览器支持有限，主要靠①③） | 架构性约束，非平台特性 |
| Secret 管理 | `wrangler secret put`（CLICK_TOKEN_SECRET、CLICK_TOKEN_SECRET_PREVIOUS、JWT_SECRET、CACHE_UPDATE_TOKEN 已按此办理）；vars 中 CF_ACCOUNT_ID 非敏感可留 | cftracking 已遵守 "never commit it" 约定 |
| DDoS | Cloudflare 免费档自带 L3/L4 + WAF；click 端点配合 rate limit binding + blacklist | — |
| D1 安全 | 参数化查询（防注入）；migrations 目录托管 schema 变更 | — |

## 7. 部署/构建

- **单 modular Worker**（Hono 路由 + `[assets]` 托管 SPA）——维持 cftracking 现有形态。迁移方向：把 5 个 DO 收敛为 2 个（UNIQUE_DO 必留；SESSION_DO/COUNTER_DO/QUEUE_DO/USER_PREFERENCE_DO 审计实际读路径后合并或删除，其中 QUEUE_DO 若无消费者应删——wrangler.toml 注释已确认 Queues 无 consumer）。DO 类变更走 `[[migrations]]`（new_classes / deleted_classes）。
- **D1 migrations**：`schema/migrations` 目录 + `wrangler d1 migrations apply`（现有 001-032 已是此模式）。
- **Staging/Prod**：`[env.staging]` 独立资源 ID（现有 toml 已写但 ID 未填——落地前须先 `wrangler d1 create` + `kv:namespace create` 填入，否则 staging 部署会落在孤儿资源上）。
- 版本发布：`wrangler versions upload` + 渐进 deploy（可选）；DO 代码更新默认 `deferred` 策略 5 分钟延迟（https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/ ），ct2/ct3 双验签重叠期设计已覆盖此窗口。

## 8. 成本 + 延迟估算（3 规模）

假设：Workers Paid 计划（免费档 DO/D1 日限会先爆）；AE 目前未实际计费，按公布价估算；DO 价格未计费同上。

| 项 | 1k 点击/天 | 100k/天 | 10M/天 |
|---|---|---|---|
| Workers 请求 | 免费（10万/天内） | 免费 | $5/月起（1000万/月 included，300M/月 → ~$145/月 extra @ $0.30/百万——Workers 请求价 $0.30/百万） |
| AE data points | 免费（10万/天内） | 免费（100k=10万/天，贴线） | 300M/月 → **$72.5/月** |
| AE 读查询 | 免费 | 免费（1万/天内勉强，报表密集则需付费档） | ~$10-50/月（取决于报表刷新频率） |
| DO（去重） | 免费（10万/天内） | 300万/月 > 免费 10万/天 → **$0.45/月** | 3亿/月 → **$45/月** |
| D1（conversions+rollups，转化率 ~2%） | 免费 | 免费-低 | rollup 读主导：~$10-30/月 |
| KV/R2 | 免费 | 免费 | 免费-低 |
| **合计** | **$0** | **~$0-5/月**（若 AE/DO 开始计费则 ~$5-10） | **~$140-290/月**（其中 Workers 请求占大头） |

| 延迟 | 估算 | 依据 |
|---|---|---|
| 点击 302 | **<50ms p95**（目标达成）| KV 热缓存配置读 + 1 DO RPC + AE 同步本地写；AE 写不阻塞 |
| Postback | <80ms p95 | 1 次 D1 事务写（几 ms SQL + 持久化）+ waitUntil 异步后处理 |
| 报表（AE） | 亚秒-数秒 | 单语句聚合，采样加速 |
| 报表（D1 rollup） | <500ms | 索引命中预聚合行 |

## 9. 开放问题与风险

1. **AE 3 个月保留期是最大数据风险**。点击明细 3 个月后永久消失；`click_rollups` 是唯一幸存事实。若运营需要 >3 个月明细对账，必须启用 R2 导出（当前未建）。**判据**：出现第一次跨季度对账需求前落地导出 cron。
2. **AE 计费"即将开始"**（官方 pricing 页声明 "coming months"，至今未收账）。$0.25/百万 datapoint 在 10M/天档 = $72.5/月，需纳入毛利模型；若不可接受，后备方案是把低价值点击降采样为聚合 data point（每 N 次点击 1 行 × _sample_interval 权重）。
3. **免费档不可行**：DO 10 万请求/天、D1 10 万写/天、KV 1000 写/天（免费）在 1k 点击/天以上即逐步触顶。本架构以 Workers Paid（$5/月）为前提，无免费路径——与"最低成本"目标在 1k 档冲突时，Paid 的 $5 是唯一出路。
4. **DO 唯一性延迟**：跨区请求到 DO 单点会引入 RTT（亚太区用户访问美区 DO ~200ms 最坏情况）。缓解：DO 分片键用 campaignId 让每 campaign 流量集中；[未验证] cftracking 线上 p95 未实测，需建立 req-audit 基线。
5. **cftracking 线上遗留债务**：5 个 DO 中部分疑似无读者；staging env 资源 ID 未填；Queues 只有 producer 无 consumer。建议先做一次 binding 审计再谈扩展，否则成本与认知负担持续累积。
6. **UA/IP 归因的脆弱性**：iOS ITP/浏览器隐私特性使 cookie 法去重率下降，fingerprint 方法需持续维护——与 Keitaro 同题，无平台级银药。
7. **ClickHouse/Timescale 缺位**：若未来需要 >3 个月任意维度 OLAP（当前 rollup 维度之外），Cloudflare 无托管方案，届时引入外部 DB 是唯一路径，成本模型需重算。

---

### 主要官方引用
- AE limits/pricing/SQL+sampling: developers.cloudflare.com/analytics/analytics-engine/limits/ · /pricing/ · /sql-api/
- D1 limits/pricing/free-tier enforcement/50MB result: developers.cloudflare.com/d1/platform/limits/ · /d1/platform/pricing/ · changelog/post/2026-09-01-d1-free-tier-limit-enforcement/ · changelog/post/2026-10-30-query-result-size-limit/
- KV consistency/TTL: developers.cloudflare.com/kv/api/read-key-value-pairs/ · /kv/api/write-key-value-pairs/ · changelog/post/2026-01-30-kv-reduced-minimum-cachettl/
- Queues limits: developers.cloudflare.com/queues/platform/limits/
- DO pricing/storage: developers.cloudflare.com/durable-objects/platform/pricing/ · /durable-objects/best-practices/access-durable-objects-storage/
- Rate limiting binding: developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
