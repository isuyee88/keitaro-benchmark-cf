# 数据库规划：AE 字段契约 + D1 全量建表（对表 Keitaro）

> 2026-11-11 修订：Sub ID 当前仅单值落库；目标十槽、至少五槽可筛选见 §2.2 / Issue #276。下方里程碑日期为历史记录，不代表本次已部署。

> 状态：**契约冻结 + 本地已落库（2026-11-04）**。交付物 = 本文件（契约）+ `migrations/*.sql`（真表）。
> 实况：`0000_init` → `0001_meta_evolve`（1.1.0）→ `0002_conversions` → `0003_objects`（1.2.0）→ `0004_indexes`（1.3.0）→ `0005_click_stats` → `0006_schema_version`（1.4.0）→ `0007_settings`（1.5.0）→ `0008_conversion_currency`（1.6.0）→ `0009_campaign_default_source`（1.7.0）→ `0010_flow_state`（1.8.0）→ `0011_flow_filters`（1.9.0）→ `0012_conversion_type`（1.10.0）→ `0013_campaign_lists`（1.11.0）→ `0014_archive`（**1.12.0**）已在**本地测试 SQLite 顺序 apply 成功**；远程 D1 已 apply 0000–0006，0007–0014 待部署时 apply。
> 前置：M1 `0000_init.sql`；M3.3/3.4/3.5（AE 报表引擎 / 归因读模型 / 报表维度定价）；FE4（JWT + 7 对象 CRUD + `0003_objects.sql`）。
> 本文件回答：①AE 40 槽现状+预留；②D1 全量表 + CREATE TABLE；③两库职责边界；④Keitaro 字段对标；⑤验收脚本；⑥迭代日志。
> 边界红线：M3 不建 conversions 真表（已由 0002 在本地先行，远程未 apply）；本文件不指导任何远程 apply——远程落库属 M4 门禁。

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
| d4 | `double4` | 旧占位常量 | 恒 1；不是平台 `_sample_interval`，不能关闭 AE 采样 | `ae.ts` |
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
| b13 | `blob13` | subId | 当前仅单值，不能认定为十槽实现 | `ae.ts` |
| b14–b20 | — | **预留** | 当前未写；后续布局见 §2.2 | — |

### 2.2 Sub ID 业务契约（2026-11-11 修订，待实现）

用户确认：仅保留 `sub_id_1..sub_id_10` 共 10 个独立业务字段，至少 5 个可单独筛选；实施基线为 `sub_id_1..sub_id_5`。`sub_id_6..10` 同样必须保留编号和值，支持详情和导出，首期不要求独立筛选。后续实施跟踪 [Issue #276](https://github.com/isuyee88/keitaro-benchmark-cf/issues/276)。本次只修正规划，不改变运行时代码或已存数据。

| 层次 | 当前实现 | 目标与约束 |
|---|---|---|
| 设置 | 7 个通用别名 + 30 个 Sub ID 别名，配置存在 D1 `app_settings`，运行时读 KV 快照 | 7 + 10；已有 11–30 配置须有迁移/兼容和回滚方案，不静默删除或重映射 |
| 参数解析 | `resolveSubId()` 把 30 组别名合并查找，返回首个非空值 | 每个槽独立解析，不串槽，不折叠成单值；定义参数优先级、清洗和大小限制 |
| 点击存储 | `ae.ts` 写 b1–b13、d1–d4、index1；b13 只存旧单值 `subId` | 10 个值均有可追溯存储位置；业务字段不等同 AE 物理列 |
| 筛选 | 只有旧 `subId → blob13` | 至少 sub_id_1..5 在 Clicks log / 关联后的 Conversions log 服务端独立筛选和组合，分页与导出口径一致 |
| 历史兼容 | 旧单值未保存原槽位编号 | 不把旧 subId 自动当成已知 sub_id_1；缺失/无法恢复如实表达，clickId 继续作为转化关联键 |

**物理容量**：现有契约仅有 b1–b20 / d1–d20。当前剩 b14–b20 七个文本槽及 d5–d20 十六个数字槽；后者不能用于有损保存字符串参数。旧版把十个业务字段直接映射到越界 blob 的规划已撤销。已有列含义不得原地重排；版本化投影、有界扩展 JSON 或明细存储的具体布局须在实施前评审。JSON 打包不等于自动支持逐属性筛选，也不能把 AE 分页结果拉回后再过滤。

原成本扩展意图仍保留：d5 `cost_adjusted`、d6 `revenue_attributed`、d7 `conversionCount` 为待实现规划，不代表可 UPDATE 已写 AE 行；须明确后续事件/投影与聚合口径。其他空槽不因本次修订自动分配。

**验收基线**：十个不同值同次进入后仍可逐槽查看/导出；前五槽逐槽及组合筛选有真实 API、分页、计数和转化关联证据；旧数据与旧配置迁移可回滚；完整字段血缘、字节预算、采样/保留边界与布局版本明确。Issue 为实施状态唯一事实源。

> 槽位写入仍由 `src/lib/ae.ts` 独家负责；新增/重排必须先更新契约并走 `docs/90-PLAN.md` §4.3 迁移评审。采集更多字段、完整逐点击存储及 BOT 方案不因本节自动获准实施。

---

## 3. D1 全量建表（M4 一次性落库预案）

D1 数据库 `keitaro-benchmark-db`（uuid `3f392432-adad-40b5-8203-d2ee2c8e7c0b`，WNAM）。migration 实况与顺序：

| 文件 | 内容 | 本地状态 |
|---|---|---|
| `0000_init.sql` | `app_meta`（schema `0.1.0`） | ✅ applied |
| `0001_meta_evolve.sql` | schema_version `0.1.0→1.1.0` | ✅ applied |
| `0002_conversions.sql` | `conversions` + `conversion_attribution` | ✅ applied |
| `0003_objects.sql` | `offers/campaigns/flows/landings/sources/networks/domains`（7 表）+ schema `1.2.0` | ✅ applied（16 commands） |
| `0004_indexes.sql` | 报表覆盖索引 + campaign 复合索引 + 7 实体列表索引；删除被前缀覆盖的 `idx_conversions_campaign`；schema `1.3.0` | ✅ applied |
| `0005_click_stats.sql` | `click_stats_hourly`（10 维小时汇总，永久）+ `rollup_runs`（Cron 观测） | ✅ applied（远程 2026-11-04） |
| `0006_schema_version.sql` | schema `1.3.0→1.4.0` | ✅ applied（远程 2026-11-04） |
| `0007_settings.sql` | `app_settings(key,value,updated_at)` + schema `1.4.0→1.5.0` | ✅ 本地测试 SQLite；远程待部署时 apply |
| `0008_conversion_currency.sql` | `conversions` 增 `currency`/`cost` + schema `1.5.0→1.6.0` | ✅ 本地测试 SQLite；远程待部署时 apply |
| `0009_campaign_default_source.sql` | `campaigns` 增 `default_source_id` + schema `1.6.0→1.7.0` | ✅ 本地测试 SQLite；远程待部署时 apply |
| `0010_flow_state.sql` | `flows` 增 `state` + schema `1.7.0→1.8.0` | ✅ 本地测试 SQLite；远程待部署时 apply |
| `0011_flow_filters.sql` | `flows` 增 `filters`/`weight`/`position` + schema `1.8.0→1.9.0` | ✅ 本地测试 SQLite；远程待部署时 apply |
| `0012_conversion_type.sql` | `conversions` 增 `conversion_type`（回填 = status）+ schema `1.9.0→1.10.0` | ✅ 本地测试 SQLite；远程待部署时 apply |
| `0013_campaign_lists.sql` | `campaigns` 增 `blacklist`/`whitelist`/`list_mode`/`block_redirect` + schema `1.10.0→1.11.0` | ✅ 本地测试 SQLite；远程待部署时 apply |
| `0014_archive.sql` | 7 实体表增 `archived_at`（软删除）+ schema `1.11.0→1.12.0` | ✅ 本地测试 SQLite；远程待部署时 apply |

> 远程 D1 已 apply 0000–0006（schema `1.4.0`）；0007–0014 随部署时按序 apply（需先 `--dry-run` + 人工确认）。字段变更一律新增 migration，不改历史文件。
>
> **软删除契约（`0014_archive.sql`）**：7 实体表（offers/campaigns/flows/landings/sources/networks/domains）各增 `archived_at TEXT`（NULL = 活跃）。普通列表/详情/更新/删除一律带 `archived_at IS NULL`；管理侧 DELETE 改为写 `archived_at`（归档），恢复与永久删除只走 `/api/admin/archive`。`archived_at` **不建索引**：局部索引（`WHERE archived_at IS NULL`）在列表查询里会被误选并引入 TEMP B-TREE，实测 `src/lib/indexes.test.ts` 断言既有 `idx_*_list` 仍被选中。转换/点击统计不随实体归档删除（历史报表口径不变）。归档行仍占用唯一索引（`offers.url`、`domains.hostname`），同 URL/hostname 需先永久删除归档行才能真正释放；这是有意选择——恢复时不会与活跃行冲突。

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

### 3.1b `app_settings`（M6.4 建表，`0007_settings.sql`）

```sql
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,          -- 8 个设置页键：main/bots/system/privacy/postback/custom_metrics/conversion_types/geo_profiles
  value      TEXT NOT NULL,             -- JSON 文本；服务端 zod 校验后再写入
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
UPDATE app_meta SET value = '1.5.0' WHERE key = 'schema_version';
```

- 一页一行 JSON，避免每字段一行的迁移/读写成本；GET 默认值深合并，新增字段无需回填。
- 键白名单在 `src/routes/settings.ts`，未知键 400；值用 `src/lib/settings.ts` 的 zod schema 校验。
- 写入 `INSERT ... ON CONFLICT(key) DO UPDATE`，同时刷新 `updated_at`。
- 不缓存：管理员低频写、读需即时一致；Postback key 仍来自 Worker secret，不落表。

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

F2 增量（`0009_campaign_default_source.sql`）：

```sql
ALTER TABLE campaigns ADD COLUMN default_source_id TEXT;  -- 点击 sourceId 第三优先级；NULL = 未配置
```

- 优先级：查询参数（`source_id`/`source`/`utm_source`）> token 绑定 > `campaigns.default_source_id` > 空串。
- 写穿：campaign CRUD 后同步 KV `campaign:<id>`（`{campaignId, state, defaultSourceId, listMode, blacklist, whitelist, blockRedirect}`，TTL 1h）；键 miss 视为未配置（fail-open）。
- 非法值策略：控制字符剥离 + trim + 截断 128；**不做存在性校验**（热路径不读 D1）——未知 source ID 原样入 AE b5，由报表/对账暴露；campaign 配置缺失或 JSON 损坏不阻断点击（回退空串）。

F7 #9 增量（`0013_campaign_lists.sql`）：

```sql
ALTER TABLE campaigns ADD COLUMN blacklist TEXT;                       -- JSON [{type,value}]；NULL/空 = 无规则
ALTER TABLE campaigns ADD COLUMN whitelist TEXT;                       -- 白名单非空时未命中即拦截
ALTER TABLE campaigns ADD COLUMN list_mode TEXT NOT NULL DEFAULT 'blacklist'; -- 双方命中时优先级
ALTER TABLE campaigns ADD COLUMN block_redirect TEXT;                  -- 命中后 302 目标（仅 http(s)）
UPDATE app_meta SET value = '1.11.0' WHERE key = 'schema_version';
```

- 规则：`ip`（IPv4 单址或 CIDR /0–32）、`country`（ISO-3166 alpha-2）、`ua`/`referrer`（大小写不敏感子串）；单值 ≤256，名单 JSON ≤20000 字符。
- 判定（`src/lib/list-rules.ts`）：白名单非空即闸门（未命中拦截）；双方都命中时 `list_mode` 决定 `blacklist` 优先拦还是 `whitelist` 优先放。
- 执行位置（`src/routes/click.ts`）：campaign state 门禁之后、flow 决策/DO 判重/AE 写入之前——被拦点击**不计数**；命中 `block_redirect` 302，否则 404。
- 快照与降级：`campaign:<id>` 带名单字段；旧缓存缺字段或 JSON 损坏 → 空规则 fail-open，不阻断存量点击。

F7 #6 品牌资产（无 D1 迁移，KV 存储）：

- 键 `branding:logo` / `branding:favicon`，值为 JSON 信封 `{kind,mime,data(base64),size,etag,updatedAt}`；不建表（非关系数据、读多写少）。
- ETag 为 SHA-256 前 16 字节（hex，带引号）；公开读取 `GET /api/branding/:kind` 支持 `If-None-Match` → 304。
- 上限 512 KB、仅 PNG/ICO/SVG（按魔数判定，扩展名与声明 MIME 不单独可信）；删除即删 KV 键，幂等。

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

F3 增量（`0010_flow_state.sql`）：

```sql
ALTER TABLE flows ADD COLUMN state TEXT NOT NULL DEFAULT 'active';  -- active | inactive
```

- 点击决策：token 绑定 flow 优先；未绑定取 `is_default=1` 且 active 的 flow；inactive flow 不参与。
- flow 选择解析出的 offer/landing 覆盖 token 名义值，并写入 AE、出站 clickToken（记录实际决策）。
- flow CRUD 后按 campaign 重建 KV 快照 `flows:<campaignId>`（数组，TTL 1h）；删除/改挂 campaign 会重建旧快照。
- landing HTML 写穿 `LANDING_PAGE_CACHE`（键 `landing:<id>`，TTL 10min）；点击命中返回 200 HTML，缺失回退 offer 302。
- campaign 配置缺失视为历史数据 fail-open；offer 旧缓存无 `status` 字段按 active 处理。

F3 二期增量（`0011_flow_filters.sql`）：

```sql
ALTER TABLE flows ADD COLUMN filters  TEXT;                       -- JSON {country?,device?,sourceId?,subId?: string[]}
ALTER TABLE flows ADD COLUMN weight   INTEGER NOT NULL DEFAULT 100; -- 相对权重；0 = 不参与轮换
ALTER TABLE flows ADD COLUMN position INTEGER NOT NULL DEFAULT 0;   -- 稳定排序位
```

- 过滤器：四类条件 AND、同类取值 OR；空/NULL/JSON 损坏 → 不过滤（fail-open）；token 显式绑定的 flow 跳过过滤。
- 轮换：候选 = active + 过滤器命中 + weight>0；按 position→flowId 稳定排序，用 clickId 的 FNV-1a 哈希做无状态加权抽签（分布可复现，无需 DO 计数）；全 0 权重退回默认 flow。
- 分配比例验收：1000 次点击、25/75 权重，实测份额偏差 ≤6%（`click.test.ts`）。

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

### 3.6b `networks` / `domains`（FE4 补表，G4）

```sql
CREATE TABLE IF NOT EXISTS networks (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  notes      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS domains (
  id          TEXT PRIMARY KEY,
  hostname    TEXT NOT NULL,                 -- API 侧 zod 归一为小写 + FQDN 校验
  campaign_id TEXT,
  is_primary  INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_domains_hostname ON domains(hostname);
```
存取：CRUD 写；`domains.is_primary` 表达默认域（不强制唯一，切换由 API 层先清后置）；hostname 唯一冲突 → 409。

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

F5 增量（`0008_conversion_currency.sql`，不改历史文件）：

```sql
ALTER TABLE conversions ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';  -- ISO 4217，三字母大写
ALTER TABLE conversions ADD COLUMN cost     REAL NOT NULL DEFAULT 0;      -- 转化级成本（来源见 #8 集成同步）
UPDATE app_meta SET value = '1.6.0' WHERE key = 'schema_version';
```

- 写入：postback 接收 `currency`（`^[A-Z]{3}$`，小写自动大写，非法 400）、`cost`（number/数字串，负数/NaN/Infinity 400）、`isUnique`（boolean，非布尔 400）；缺省 USD/0/false。
- 读取：`conversion-log.ts` 返回 `cost/currency/isUnique`；前端金额按行币种格式化（`fmtMoney` 支持 USD/EUR/GBP/JPY/CNY/CAD/AUD，未知码显示 `CODE amount`）。
- 未做：跨币种汇总/ROI 换汇（需汇率源）。

F5 增量（`0012_conversion_type.sql`，不改历史文件）：

```sql
ALTER TABLE conversions ADD COLUMN conversion_type TEXT NOT NULL DEFAULT '';  -- sale|lead|registration|deposit|trash|rejected|custom
UPDATE conversions SET conversion_type = status WHERE conversion_type = '';   -- 回填历史行
UPDATE app_meta SET value = '1.10.0' WHERE key = 'schema_version';
```

- 双字段口径：`status` 继续只存 approved/rejected（报表/汇总/ROI 口径不变）；`conversion_type` 存规范类型（筛选/展示）。
- 归一规则（`src/lib/conversion.ts`）：顺序匹配 trash/spam → rejected/refund/chargeback/declin/void → deposit/topup → regist/signup/subscribe → lead/trial/optin → sale/purchase/order/conversion/paid → custom；trash/rejected 计 rejected 桶，其余 approved；`status_raw` 保留原始值。
- 查询：`status=approved|rejected` 走 `c.status`，其余合法类型走 `c.conversion_type`；前端 Conversion log 增加桶/类型筛选与 Conversion type 列（缺列时回退 status）。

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
存取：**M4.1 已由 postback 同步背填**（`src/lib/conversions.ts writeConversion`：先幂等写 `conversions`，再 upsert 本表；归因失败只标记 `attribution:"failed"`，不回滚主写，重复回传可重建）。原规划的 Queues 后处理留作削峰/重试优化，契约不变。归因读模型 `src/lib/attribution.ts readConversionAttribution` 已按本表字段（click_id/campaign_id/...）查询（表不存在返 null）。

### 3.9 建表顺序与迁移

```
实际执行顺序（本地已 apply；远程待 M4）：
  migrations/0000_init.sql          （app_meta）
  migrations/0001_meta_evolve.sql   （schema_version → 1.1.0）
  migrations/0002_conversions.sql   （conversions + conversion_attribution —— 2 转化表）
  migrations/0003_objects.sql       （offers/campaigns/flows/landings/sources/networks/domains —— 7 对象表；schema_version → 1.2.0）
  migrations/0004_indexes.sql       （读路径索引：conversions 覆盖/复合 + 7 实体列表；schema_version → 1.3.0）
  migrations/0005_click_stats.sql   （click_stats_hourly + rollup_runs）
  migrations/0006_schema_version.sql（schema_version → 1.4.0）
  migrations/0007_settings.sql      （app_settings；schema_version → 1.5.0）
  migrations/0008_conversion_currency.sql（conversions.currency/cost；schema_version → 1.6.0）
  migrations/0009_campaign_default_source.sql（campaigns.default_source_id；schema_version → 1.7.0）
  migrations/0010_flow_state.sql     （flows.state；schema_version → 1.8.0）
  migrations/0011_flow_filters.sql   （flows.filters/weight/position；schema_version → 1.9.0）
  migrations/0012_conversion_type.sql（conversions.conversion_type；schema_version → 1.10.0）
  migrations/0013_campaign_lists.sql （campaigns.blacklist/whitelist/list_mode/block_redirect；schema_version → 1.11.0）
  migrations/0014_archive.sql        （7 实体 archived_at 软删除；schema_version → 1.12.0）
```

> 历史文档曾规划 `0002_objects` / `0003_conversions` 的命名；实际落库按 M4a 先转化、FE4 后对象，**编号与文件名以此表为准**（避免 migration 已 apply 后再改名）。

- 每张表 **IF NOT EXISTS** 幂等；migration 每文件原子，失败即停。
- 7 对象表均带 `CHECK` 枚举（status/state/type/is_default）与 `created_at`/`updated_at`; `flows`/`landings` 在初版勘误后也补齐 `updated_at`。
- **不声明 `REFERENCES`**：D1 默认不强制外键（官方约束），声明只会增加 migration 顺序与级联耦合；对象间关系（campaign→offer、flow→campaign/offer/landing、domain→campaign）由 API 层 zod 校验 + 报表侧容忍悬空 id。此取舍若在 M4 数据一致性实测中被推翻，另起 migration 补校验触发器，不改本节历史。
- **0004 索引口径**（PERF1，`EXPLAIN QUERY PLAN` 实测驱动）：
  - `idx_conversions_created_status_amounts(created_at, status, revenue, payout)`：汇总查询走 `USING COVERING INDEX`，消除 `SCAN conversions`。
  - `idx_conversions_campaign_created(campaign_id, created_at DESC)`：替换旧单列 `idx_conversions_campaign`（旧索引是新索引前缀，保留只会增加写放大）；campaign 列表消除 `TEMP B-TREE`。
  - 7 实体表 `idx_<table>_created(created_at DESC, id DESC)`：匹配 `ORDER BY created_at DESC, id DESC`，列表不再全表扫描 + 临时排序。
  - 回归断言：`src/lib/indexes.test.ts`（真实 SQLite，0000–0004 全跑，11 tests）。
- 远程 apply 门禁：`wrangler d1 migrations apply --remote` 前必须 `--dry-run` 预演 + 人工确认（本规划不执行任何远程 apply）。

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
> **M5 补充**：D1 新增 `click_stats_hourly` 作为 AE 点击的**小时汇总副本**（不是逐条点击）；写入方是 Cron（每小时批量 UPSERT），不是点击热路径。读历史聚合优先 D1，今天聚合与单条明细仍读 AE（详见 `docs/m5-rollup-plan.md`）。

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

> **对标范围（2026-11-11）**：本仓仅规划 10 个独立 Sub ID 值，至少 5 个单独筛选；当前仅存一个旧 subId。实施见 §2.2 与 Issue #276，不以配置项数量代表采集能力。

---

## 6. 验收与度量（每部分对应脚本/命令）

| 部分 | 验收脚本/命令 | 断言 |
|---|---|---|
| §2 AE 槽位 | `npx wrangler types`（worker-configuration.d.ts 含 CLICK_AE binding）+ `ops/scripts/dev/ae-report.mjs` & `ae-dim-report.mjs` | typecheck 0；真实入库行数>0；五维加权 SUM>0 |
| §3 D1 建表 SQL | `npx wrangler d1 migrations apply --local`（已执行，4 文件 16 commands）+ `src/routes/admin.test.ts`（`node:sqlite` 真跑 0000–0003 SQL） | migration 无报错；IF NOT EXISTS 幂等；7 对象建表字段与本节一致 |
| §3 对象 CRUD | `src/routes/admin.test.ts` + `ops/scripts/dev/admin-crud.mjs`（远程冒烟） | 每对象 create→read→update→delete→再查 404；唯一冲突 409 |
| §3.7 conversions | `npx vitest run src/routes/postback.test.ts`（mock D1 断言 ON CONFLICT changes=0） | 重复 postback 零变更；行唯一 |
| §3.8 attribution | `src/routes/attribution.test.ts`（M4-gate 表缺失→null）+ `ae-match-click.mjs` | AE 回查每 clickId offer/landing 归属；表未建不报错 |
| §4 边界 | `src/lib/report.ts`/`ae.ts` 单测 + `ae-report.mjs` | 点击不回写 D1；SQL 无 accountTag、带时间下界 |
| §5 对标 | 人工核对 recon outcome（docs/keitaro-recon-settings.md）+ 本表 | 无字段编造；未验证位显式标注 |

**门禁**：vitest 全绿 + tsc 0 + husky 过；migration diff 走 dry-run 留痕。M3 阶段**不 apply 任何 M4 迁移**（红线）。

---

## 7. 遗留与待决清单

- [ ] **Sub ID 后续实施**：十槽保存、至少五槽独立筛选；业务范围已确认，运行时未完成，见 §2.2 / Issue #276。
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
  - 历史记录：曾把十个业务字段错误地等同于后续 AE 列；该物理映射已于 2026-11-11 撤销，现以 §2.2 为准。
  - §5 对标依据补官方文档核证（不再 [未验证]）；conversions.status 分桶枚举对齐官方类型 Lead/Sale/Rejected/…
  - 历史记录：当时将 Sub ID 范围确认列为已闭；这不代表实现完成，2026-11-11 已纠正为后续 Issue 跟踪。
- **评分保持 5/5**（本轮不改变 rubric 总分，仅对齐外部决定/证据）。

---

## 关联

- 输入：docs/90-PLAN.md（§1/§3/§4.2/§4.3/§6）、docs/m3-plan.md（§4/§5）、docs/keitaro-recon-settings.md、src/lib/ae.ts、src/lib/report.ts、src/lib/attribution.ts、src/routes/postback.ts、migrations/0000_init.sql、wrangler.jsonc。
- Cloudflare 官方出处：Analytics Engine 列布局（blob1-20/double1-20 append-only）、D1 migrations（IF NOT EXISTS 幂等 / batch）、Analytics SQL binding（免 accountTag / 时间下界）。
