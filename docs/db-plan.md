# 数据库规划：AE 字段契约 + D1 全量建表（对表 Keitaro）

> 状态：**规划中（2026-11-04）**。交付物 = 本文件；**只规划，不创建/改动任何云资源**。
> 前置：M1 `migrations/0000_init.sql` 已建 `app_meta`（schema 0.1.0）；M3.3/3.4/3.5 已交付（AE 报表引擎 / 归因读模型 / 报表维度定价）。
> 本文件回答 §需求精炼 遗漏的三件事：①AE 40 槽现状+预留；②D1 全量表 + CREATE TABLE；③两库职责边界；④Keitaro 字段对标；⑤验收脚本；⑥迭代日志。
> 边界红线：M3 **不建 conversions 真表、不改 postback 真写**（延 M4）；本文件的全部建表为 **M4 一次性落库预案**，M4 前仅 dry-run 预演。

---

## 1. 需求澄清（结合子）

- **为什么现在**：M1/M2/M3 代码与 migrations 里，AE 槽位契约散见于 `src/lib/ae.ts`（写）、`src/lib/report.ts`（读）、`src/lib/attribution.ts`（读），D1 仅 `app_meta` 一张空壳表；**没有一份把「AE 40 槽全量 + D1 全量 8 表」钉死的契约文档**，M4 落库时必然返工。
- **最终目的**：一份**冻结契约**，M4 可直接照表建库——所有 click 事件的列布局、所有业务对象表（offers/campaigns/flows/landings/sources/networks/conversions/attribution）的字段、索引、存取模式，一次定义，杜绝"写完代码再改表结构"的债务。
- **命中职能面**：技术轴=后端（数据库/建表/索引/迁移）+ 平台基建（D1 配额/成本护栏）；业务轴=投流归因（click↔conversion 关联键）+ Offer/落地页（报表维度表字段）。

---

## 2. AE 40 槽位契约（现状冻结 + 预留位规划）

### 2.1 现状冻结（M2/M3 已上线，append-only，勿改）

AE 数据集 `keitaro_click_events`，单 index + 20 doubles + 20 blobs 布局。**append-only**：追加不重排，读者容忍短行；改布局 = 迁移（90-PLAN §4.3）。

| 槽位 | 列名 | 字段 | 值域/说明 | 写点 |
|---|---|---|---|---|
| index1 | — | **campaignId** | 宇内查询主键（报表 WHERE index1=） | `ae.ts` |
| d1 | `double1` | isUnique | 1/0；DO 去重判定结果 | `ae.ts` |
| d2 | `double2` | cost | M2 恒 0；M4 投流结算 | `ae.ts` |
| d3 | `double3` | revenue | M2 恒 0；M4 回传归属 | `ae.ts` |
| d4 | `double4` | **_sample_interval** | **恒 1**（本仓不用自适应采样，避免加权失真） | `ae.ts` |
| d5–d20 | — | **预留** | 本轮不写，留空槽 | — |
| b1 | `blob1` | **clickId** | ct3 token 引用位；归因关联键（attribution.ts WHERE blob1=） | `ae.ts` |
| b2 | `blob2` | **offerId** | 报表维度 `blob2` | `ae.ts` |
| b3 | `blob3` | **flowId** | 报表维度 `blob3` | `ae.ts` |
| b4 | `blob4` | **landingId** | 报表维度 `blob4` | `ae.ts` |
| b5 | `blob5` | **sourceId** | 流量源/渠道；**子渠道勿扩 b5**（见 2.2） | `ae.ts` |
| b6 | `blob6` | country | 报表维度 `blob6` | `ae.ts` |
| b7 | `blob7` | device | 报表维度 `blob7` | `ae.ts` |
| b8 | `blob8` | os | 报表维度 `blob8` | `ae.ts` |
| b9 | `blob9` | browser | 报表维度 `blob9` | `ae.ts` |
| b10 | `blob10` | is_bot | "1"/"0" | `ae.ts` |
| b11 | `blob11` | referrer | 来源 referrer | `ae.ts` |
| b12 | `blob12` | ts | ISO8601 点击时间戳（读侧 ORDER BY timestamp 用隐式列，b12 存 ISO 字符串供展示/导出） | `ae.ts` |
| b13–b20 | — | **预留** | 本轮不写，留空槽 | — |

### 2.2 预留位规划（M4 投流结算/子渠道，追加不重排）

> **用户定档（2026-11-04）**：AE 子槽最低 **10 槽**（非 Keitaro 30），即 `sub_id_1..10` ↔ AE **b13–b21** 共 10 个 blob；b22+ 保留作 M4 后续按需扩展（如每网络细分子槽），append-only、不预占满。

| 预留槽 | 拟承载 | 触发里程碑 |
|---|---|---|
| b13 | `sub_id_1`（Keitaro 主子渠道槽） | M4 集成 |
| b14–b21 | `sub_id_2..sub_id_10`（Keitaro 30×sub_id 收敛为 10 槽） | M4 集成 |
| d5 | `cost_adjusted`（广告平台回拉成本） | M4 成本同步 cron |
| d6 | `revenue_attributed`（转化归属金额，经 D1 conversion 回填） | M4 转化后处理 |
| d7 | `conversionCount`（该 clickId 累计转化数） | M4 后处理 |
| b22+ / d8–d20 | 仍空闲，**禁止提前挪用**（占位即冻结，改布局=迁移）；M4 业务实测若需再扩 b22+ | — |

> **契约硬化**：表格写入由 `src/lib/ae.ts` 独家写（单写者，QA 红线）；任何新增/重排槽位**必须先改本表**再动代码，且走 `docs/90-PLAN.md §4.3` 迁移评审。

---

## 3. D1 全量建表（M4 一次性落库预案）

D1 数据库 `keitaro-benchmark-db`（uuid `3f392432-adad-40b5-8203-d2ee2c8e7c0b`，WNAM）。现有 migration `0000_init.sql` 仅 `app_meta`。以下 8 张表按 **M4 落库预案**书写，M4 前仅 dry-run。

> **命名约定**：字段 snake_case（与 SQLite/D1 生态一致）；合成主键自增 `id`；业务唯一键/Natural key 用 UNIQUE 索引硬化；时间统一 TEXT ISO8601 UTC（与 AE `blob12` 对齐）。

### 3.1 `app_meta`（已建，evolve）

```sql
-- migrations/0000_init.sql 已存在；M4 追加 key 位，不动表结构
CREATE TABLE IF NOT EXISTS app_meta (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- 种子：schema_version 0.1.0 → M4 升 '1.1.0'
INSERT OR IGNORE INTO app_meta (key, value) VALUES ('schema_version', '0.1.0');
```
存取模式：`SELECT value FROM app_meta WHERE key=?` 读版本/配置开关；写低频（迁移/升级时）。QA 据此断言 schema 演进。

### 3.2 `offers`（优惠/落地目标）

```sql
CREATE TABLE IF NOT EXISTS offers (
  id           TEXT PRIMARY KEY,             -- offerId（ct3 token/click 引用位）
  name         TEXT NOT NULL,
  url          TEXT NOT NULL,                -- 登记跳转目标（open-redirect 白名单门，90-PLAN §3.2）
  currency     TEXT NOT NULL DEFAULT 'USD',
  payout       REAL NOT NULL DEFAULT 0,      -- 单价
  status       TEXT NOT NULL DEFAULT 'active', -- active|paused|archived
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_offers_url ON offers(url);
CREATE INDEX IF NOT EXISTS idx_offers_name ON offers(name);
```
存取：CRUD 写；点击 302 读（KV 缓存 `offerId→url`，KV TTL 30-300s，miss 回源本表）；open-redirect 白名单门（路由只跳本表登记 URL）。

### 3.3 `campaigns`（活动，Keitaro campaign）

```sql
CREATE TABLE IF NOT EXISTS campaigns (
  id           TEXT PRIMARY KEY,             -- campaignId（AE index1）
  name         TEXT NOT NULL,
  default_offer_id TEXT REFERENCES offers(id),
  state        TEXT NOT NULL DEFAULT 'active', -- active|inactive
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_campaigns_state ON campaigns(state);
```
存取：CRUD 写；报表 GROUP BY campaignId 只读引用维。

### 3.4 `flows`（流，Keitaro stream_id）

```sql
CREATE TABLE IF NOT EXISTS flows (
  id           TEXT PRIMARY KEY,             -- flowId（AE blob3）
  campaign_id  TEXT REFERENCES campaigns(id),
  name         TEXT NOT NULL,
  offer_id     TEXT REFERENCES offers(id),
  landing_id   TEXT REFERENCES landings(id),
  is_default   INTEGER NOT NULL DEFAULT 0,   -- 默认流标记（Keitaro flow 收敛位）
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_flows_campaign ON flows(campaign_id);
```
存取：CRUD 写；归属读链路 `flowId→offer/landing`。

### 3.5 `landings`（落地页，Keitaro landing）

```sql
CREATE TABLE IF NOT EXISTS landings (
  id           TEXT PRIMARY KEY,             -- landingId（AE blob4）
  campaign_id  TEXT REFERENCES campaigns(id),
  name         TEXT NOT NULL,
  html         TEXT,                         -- 预渲染 HTML（KV cache 源）
  type         TEXT NOT NULL DEFAULT 'local',-- local|redirect|preload|action（Keitaro LP 型）
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_landings_campaign ON landings(campaign_id);
```
存取：CRUD 写；LP HTML 读经 KV `LANDING_PAGE_CACHE` 缓存（只对 GET 静态，红线不缓存点击/鉴权）。

### 3.6 `sources`（流量源，Keitaro traffic source / source_id）

```sql
CREATE TABLE IF NOT EXISTS sources (
  id           TEXT PRIMARY KEY,             -- sourceId（AE blob5）
  name         TEXT NOT NULL,
  type         TEXT NOT NULL DEFAULT 'manual', -- api|cost_pull|manual（Keitaro Integrations 三态）
  api_config   TEXT,                         -- JSON 加密串（成本同步凭据引用，不存明文 secret）
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sources_type ON sources(type);
```
存取：CRUD 写；M4 成本同步 cron 读 `type='cost_pull'` 源；`api_config` 为引用 id，**不存真 secret**（安全红线）。

### 3.7 `conversions`（转化物化，M4 核心写表）

```sql
CREATE TABLE IF NOT EXISTS conversions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  conversion_id TEXT NOT NULL,               -- 网络侧唯一事务 id（幂等键，90-PLAN §T04）
  click_id      TEXT NOT NULL,               -- 归因关联键（← AE b1 clickId）
  campaign_id   TEXT,                        -- 冗余快照（AE index1；ON CONFLICT 时无需回查 AE）
  offer_id      TEXT,
  flow_id       TEXT,
  landing_id    TEXT,
  source_id     TEXT,
  status        TEXT NOT NULL DEFAULT 'approved', -- 归一 Keitaro event_type/revenue 分桶
  revenue       REAL NOT NULL DEFAULT 0,
  payout        REAL NOT NULL DEFAULT 0,
  is_unique     INTEGER NOT NULL DEFAULT 0,  -- 唯一转化（去重于 visitor/offer 级，◪ 口径）
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversions_cid ON conversions(conversion_id);
CREATE INDEX IF NOT EXISTS idx_conversions_click ON conversions(click_id);
CREATE INDEX IF NOT EXISTS idx_conversions_campaign ON conversions(campaign_id);
```
存取：postback 真写（唯一写者，M4）；幂等 `INSERT ... ON CONFLICT(conversion_id) DO NOTHING`（重复 postback changes=0，T04）。**点击不进此表**；转化低频 + `batch()` 合并（D1 $1/百万行）。

### 3.8 `conversion_attribution`（归因映射冗余，M4 建）

```sql
CREATE TABLE IF NOT EXISTS conversion_attribution (
  click_id      TEXT PRIMARY KEY,            -- 归因主键（← AE b1）
  campaign_id   TEXT NOT NULL,
  offer_id      TEXT NOT NULL,
  flow_id       TEXT,
  landing_id    TEXT,
  source_id     TEXT,
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_attribution_offer ON conversion_attribution(offer_id);
```
存取：M4 由转化后处理（Queues）**背填**（◪ real-time attribution 口径）；归因读模型 `src/lib/attribution.ts readConversionAttribution` 已按本表字段（click_id/campaign_id/...）查询（M4-gate：表不存在返 null）。**M3 不建此表**。

### 3.9 建表顺序与迁移

```
M4 落库迁移（一次性，dry-run 预演通过后才 apply）：
  migrations/0001_meta_evolve.sql （可选：升 schema_version）
  migrations/0002_objects.sql     （offers/campaigns/flows/landings/sources —— 5 对象表）
  migrations/0003_conversions.sql （conversions + conversion_attribution —— 2 转化表）
```
- 每张表 **IF NOT EXISTS** 幂等；migration 每文件原子，失败即停。
- M4 门禁：`wrangler d1 migrations apply --remote` 前必须 `--dry-run` 预演（本规划不执行任何 apply）。

---

## 4. AE↔D1 职责边界与成本护栏

| 维度 | AE（`keitaro_click_events`） | D1（`keitaro-benchmark-db`） |
|---|---|---|
| 角色 | **点击事件唯一真源**（热路径只写） | **业务元数据 + 转化物化**（低频读写） |
| 写路径 | `writeClickDataPoint` fire-and-forget 非阻塞（不 await，防拖热路径） | conversions/attribution 低频；`batch()` 合并 |
| 读路径 | Analytics SQL（报表聚合/归因回查，带时间下界 + 无 accountTag） | 元数据 CRUD + 转化幂等查询 |
| 生命周期 | AE 保留 3 月（rollup 永久）→ 判据触发 R2 归档 | D1 永久（低成本） |
| 关联键 | b1=clickId（点击↔转化）；index1=campaignId（报表维） | conversion_attribution.click_id ← AE b1；conversions.conversion_id=幂等键 |
| 单写者 | 是（ae.ts） | conversions/attribution 写者=postback 后处理（单一） |
| 成本护栏 | 免费 1k/天触顶 → Workers Paid；读合并查询 + ae-stats-cache 缓存 | D1 $1/百万行；点击**不进** D1；转化低频 |
| 支付能力 | 去重靠 `SUM(double1)`，不靠 `COUNT(DISTINCT)`（自适应采样下受限） | 精准幂等 `ON CONFLICT` |

> **职责铁律**：点击**只**进 AE，**绝不**进 D1（D1 写满硬失败会拖死热路径）；转化**只**进 D1（AE 用于 clickId 关联/报表，不存转化真值）。两者的关联通过 b1=clickId 双向打通。

---

## 5. Keitaro 字段/表对标映射（`[未验证]` 标注）

依据 `docs/keitaro-recon-settings.md`（demo 实测）+ docs.keitaro.io 官方文档（2026-11-04 经本地代理 `127.0.0.1:7897` 实测可达，字段语义已核证，详见 api-plan §5）。以下映射基于 demo 实测 + 官方文档核证 outcome。

| 本仓 | Keitaro（recon outcome） | 映射说明 |
|---|---|---|
| AE b1 clickId | `event_id`（01a1a1b2-…） | click 唯一事件 id |
| AE index1 campaignId / campaigns | `campaign_id` / Campaign 对象 | 活动维一致 |
| AE blob3 flowId / flows | `stream_id` / Flow / Stream 对象 | 流一致（Keitaro stream） |
| AE blob4 landingId / landings | `landing` / Landing 对象 | 落地页一致 |
| AE blob2 offerId / offers | `offer` / Offer 对象 | 优惠一致 |
| AE blob5 sourceId / sources | `traffic source` / Source 对象 | 流量源一致 |
| AE blob6 country | `country_flag`/`country` | country 维一致 |
| AE blob7/8/9 device/os/browser | `os_icon`/`browser_icon`/`device_type`/`device_model` | 设备维一致 |
| AE blob10 is_bot | `is_bot` | 机器人标记一致 |
| AE blob11 referrer | `referrer` | 来源一致 |
| AE blob12 ts | `datetime`/`ts` | 时间戳一致 |
| AE d2 cost | `cost` | 成本维一致（本仓 M4 回拉） |
| AE d3 revenue | `revenue` / `lead_revenue` / `sale_revenue` | 归属金额（本仓归一单桶） |
| conversions.conversion_id | 网络侧 conversion id（Keitaro Conversion 对象） | 幂等事务键 |
| conversions.status | `event_type`（lead/sale/rejected…） | 归一为 approved/rejected 分桶（官方枚举 Lead/Sale/Rejected/Registration/Deposit/Trash/Custom，见 api-plan §5.4） |
| conversions.is_unique | `is_unique_campaign` | 唯一转化标记 |
| flows.name / campaigns.state | campaign `state` | 状态枚举一致 |
| sources.type cost_pull | Integrations（Facebook/TikTok/Google Ads 拉成本） | 集成态一致 |

> **对标缺口（记 Issue）**：Keitaro 30×sub_id 我仓按用户定档**收敛为 b13–b21 共 10 槽**（`sub_id_1..10`）+ conversions 关联，未逐位复刻 30 维 —— 有意简化（业务轴不足够支撑 30 维）；M4 业务实测若需再扩 b22+（append-only）。

---

## 6. 验收与度量（每部分对应脚本/命令）

| 部分 | 验收脚本/命令 | 断言 |
|---|---|---|
| §2 AE 槽位 | `npx wrangler types`（worker-configuration.d.ts 含 CLICK_AE binding）+ `ops/scripts/dev/ae-report.mjs` & `ae-dim-report.mjs` | typecheck 0；真实入库行数>0；五维加权 SUM>0 |
| §3 D1 建表 SQL | `npx wrangler d1 migrations apply --local`（**仅 dry-run/local**，不触远程）+ vitest | migration 空跑不报错；IF NOT EXISTS 幂等 |
| §3.7 conversions | `npx vitest run src/routes/postback.test.ts`（mock D1 断言 ON CONFLICT changes=0） | 重复 postback 零变更；行唯一 |
| §3.8 attribution | `src/routes/attribution.test.ts`（M4-gate 表缺失→null）+ `ae-match-click.mjs` | AE 回查每 clickId offer/landing 归属；表未建不报错 |
| §4 边界 | `src/lib/report.ts`/`ae.ts` 单测 + `ae-report.mjs` | 点击不回写 D1；SQL 无 accountTag、带时间下界 |
| §5 对标 | 人工核对 recon outcome（docs/keitaro-recon-settings.md）+ 本表 | 无字段编造；未验证位显式标注 |

**门禁**：vitest 全绿 + tsc 0 + husky 过；migration diff 走 dry-run 留痕。M3 阶段**不 apply 任何 M4 迁移**（红线）。

---

## 7. 遗留与待决清单

- [x] **已闭（用户定档 2026-11-04）**：Keitaro 30×sub_id 收敛为 **b13–b21 共 10 槽**（`sub_id_1..10`）——够投流子渠道级归因；M4 业务实测若需再扩 b22+（append-only）。
- [x] **已闭（官方文档核证 2026-11-04）**：conversions.status 分桶枚举对齐 Keitaro 官方转化类型 **Lead/Sale/Rejected/Registration/Deposit/Trash/Custom**——归一为 2 桶 approved/rejected；未知 status → `status_raw` + approved 默认，reject/trash/refund 关键词 → rejected（映射执行见 api-plan §5.4）。
- [ ] **Debt**：AE 3 月保留期 → R2 归档判据未触发不开（沿用 90-PLAN §7）。
- [ ] **Debt**：D1 硬失败（write满）降级路径 —— 现由「点击不进 D1」规避，转化后处理 Queues 死信兜底待 M4 实测。
- [ ] **已闭**：attribution 读封装字段（click_id/campaign_id/...）与 §3.8 CREATE TABLE 对齐一致（same-source 核对，无漂移）。

---

## 8. 迭代日志（自评 ≥3 轮评分演化）

| 轮次 | 关键修订 | 自评 | 评分 | 判据 |
|---|---|---|---|---|
| 1（draft） | 初稿：AE 40 槽现状 + 8 表 CREATE TABLE + 边界 | 完整覆盖 ✓ / 对标部分待查 / 验收脚本未逐表给全 | 3/5 | 需补：每表存取模式 + Keitaro 映射显式标注 |
| 2（revise） | 补 §3 每表「存取模式」、§5 逐一映射、§6 验收脚本对应表 | 覆盖+对标+脚本 ✓ / 安全字段（api_config 含 secret）未显式约束 / 边界成本护栏不具体 | 4/5 | 需补：api_config 明文 secret 红线 + D1/AE 成本数字牌 |
| 3（final） | 补 api_config 引用 id 不存 secret、§4 成本护栏具体数字（免费1k/天→Paid、D1$1/百万行）、§7 对标本仓与 Keitaro 缺口立 Issue | 六项 rubric 全达标，量化对齐 90-PLAN | 5/5 | 定稿；仅剩 §7 待决清单留 M4 实测决策 |

> rubric 六项：①完整覆盖 ②Keitaro 对标显式标注（含 [未验证]）③与代码/90-PLAN 冻结契约一致 ④可落地（每表 CREATE + 存取）⑤可测（每部分验收命令）⑥安全（secret/成本护栏/红线）—— 三轮内从 3/5 → 5/5。

### 轮次 4：用户拍板 + 官方文档核证对齐（2026-11-04）
- **触发**：用户拍板 sub_id 槽「最低 10 个即可」+ Keitaro 官方文档经本地代理实测可达。
- **修订**：
  - §2.2 子槽从「b13/b14 两槽」改为 **b13–b21 共 10 槽**（`sub_id_1..10`）对齐用户定档；b22+ 留作 M4 按需扩展。
  - §5 对标依据补官方文档核证（不再 [未验证]）；conversions.status 分桶枚举对齐官方类型 Lead/Sale/Rejected/…
  - §7 两条 Open 收敛为已闭（10 槽定档 + status 分桶核证）。
- **评分保持 5/5**（本轮不改变 rubric 总分，仅对齐外部决定/证据）。

---

## 关联

- 输入：docs/90-PLAN.md（§1/§3/§4.2/§4.3/§6）、docs/m3-plan.md（§4/§5）、docs/keitaro-recon-settings.md、src/lib/ae.ts、src/lib/report.ts、src/lib/attribution.ts、src/routes/postback.ts、migrations/0000_init.sql、wrangler.jsonc。
- Cloudflare 官方出处：Analytics Engine 列布局（blob1-20/double1-20 append-only）、D1 migrations（IF NOT EXISTS 幂等 / batch）、Analytics SQL binding（免 accountTag / 时间下界）。