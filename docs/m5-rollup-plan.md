# M5：点击多维汇总（AE → D1 永久化）与分层读

> 2026-11-11 后续范围：本文件描述的单 subId 汇总仍是当前实现；十槽保存/至少五槽筛选尚未实现，见 `docs/db-plan.md` §2.2 / Issue #276。后续须明确旧单维汇总兼容与新查询口径，不能把旧值推断为已知 sub_id_1。

> 状态：**prod 已交付并实测通过（2026-11-04）**。migration 0005/0006 已 apply，Worker 版本 `3a1a5b7f-3ea4-448e-9956-774f1bec8a36`，cron `7 * * * *` 已注册；云端回填 + 历史读 + 对账均 PASS（见 §9）。本地单测 151 / E2E 52 全绿。
> 用户决策（2026-11-04）：点击写 AE（90 天）、汇总写 D1（永久）、转化回写 D1；AE 读取 5 分钟缓存；每小时多维汇总；历史用缓存/D1、今天用 AE 实时。

---

## 0. 先回答三个问题

**Q1：每小时汇总在「D 这边」做，还是「a1 做完同步到 D」？**
两者在实现上是同一件事，且只有一种可行落点：**在同一个 Worker 里跑 Cron**。原因：
- D1 本身不能查询 AE；能同时持有 `ANALYTICS_SQL`（AE 查询）与 `DB`（D1 写）binding 的只有 Worker。
- 本项目没有独立的「a1 服务」——a1（AE）是账号级分析存储，不是计算服务；它不会主动「同步」到 D1。
- 因此正确形态 = `Cron Trigger → Worker → ANALYTICS_SQL 聚合 → D1 UPSERT`。既不是 D1 侧算，也不是两套系统对拷。

**Q2：今天 AE + 历史 D1 拼接，还是有更简单直接的办法？**
保留拼接，但**只拼一刀**：以「报表今天 00:00（UTC+8）」为界，左段 D1、右段 AE。理由：
- 全量读 AE：省掉汇总，但 90 天后数据消失，且每次报表都打 AE（查询成本/延迟更高），不满足「永久保存」。
- 每 5/15 分钟把当天数据写 D1：读侧最简单，但同一批维度行每天被重写 96–288 次，写放大严重，违背「减少写」的目标。
- 每小时批量重算：写放大仅 2–3 倍（重算最近 3 小时吸收迟到数据），是成本/新鲜度的平衡点；代价是今天的数据读 AE（正好符合你提的 5 分钟缓存）。
- 若以后要求「所有读都只打 D1」，把 Cron 改成每 10–15 分钟并接受写放大即可，读侧代码不用变（见 §6 开关）。

**Q3：能否做到「写都在 AE、读都在 D1」？**
不能严格做到，也没有必要：
- 点击：只写 AE（热路径无 D1 写）✅
- 汇总：D1 必须被写，否则没有永久层；频率降到 1 次/小时、批量 UPSERT ✅
- 转化：postback 直接写 D1（比「先写 AE 再回写 D1」少一次往返、且转化是低频事件）。你描述的「触发转化后回写 D1」在语义上已满足，只是回写源是 postback 请求而不是 AE ✅
- 读：历史聚合 + 转化 + 明细列表的 D1 部分走 D1；只有「今天的聚合」和「单条点击明细」必须读 AE（AE 是点击唯一真源）✅

---

## 1. 需求澄清（结合子）

| 问题 | 结论 |
|---|---|
| 为什么现在提？ | prod 已上线；AE 只有 90 天，超过 90 天的报表会归零；当前 `click_stats` 无持久化层，且点击的 country/device/source/sub_id 维度此前根本没采集（写入空串）。 |
| 显性目标 | 每小时按国家/设备/sub ID/campaign/offer/flow/landing/source/os/browser 汇总，永久存 D1；历史读 D1、今天读 AE。 |
| 隐含目标 | ① 降低 AE 查询次数与 D1 写次数；② 报表在 90 天后仍可查；③ 汇总可重跑、可回填、可观测；④ 不给点击热路径加 D1 写。 |
| 命中职能面 | 技术轴=后端（AE SQL/汇总/索引/读模型）+ 平台基建（Cron/D1/缓存）；业务轴=投流归因（campaign/offer/sub ID 维度）、内容（landing/flow 维度）。 |
| 不做什么 | 不做 SSR；不做 Queues（留 M6）；不做转化按国家/设备拆分（转化表无这些字段，需 clickId 回查 AE，成本高）；不改前端报表 UI（先用 API 验收）。 |

---

## 2. 数据模型（三层）

| 层 | 存储 | 保留 | 写入方 | 内容 |
|---|---|---|---|---|
| 点击明细 | AE `keitaro_click_events` | 90 天 | `/c/:token` | 每击 1 行；b1=clickId、b2..b13 维度、d1=isUnique |
| 点击小时汇总 | D1 `click_stats_hourly` | 永久 | 每小时 Cron | 10 维 + clicks/uniques；键 = 小时 + 全部维度 |
| 转化 | D1 `conversions` + `conversion_attribution` | 永久 | postback | 每转化 1 行；归因背填 |

**重叠区**：最近 90 天同时存在 AE 明细与 D1 汇总（正常，不是重复计费）；读取按 §3 规则只取一层。

### 2.1 `click_stats_hourly`（migration 0005）

```sql
CREATE TABLE click_stats_hourly (
  hour_utc TEXT NOT NULL,              -- '2026-11-04T05:00:00.000Z'
  campaign_id, offer_id, flow_id, landing_id, source_id, sub_id,
  country, device, os, browser TEXT NOT NULL DEFAULT '',
  clicks INTEGER, uniques INTEGER,
  updated_at TEXT,
  PRIMARY KEY (hour_utc, campaign_id, offer_id, flow_id, landing_id,
               source_id, sub_id, country, device, os, browser)
) WITHOUT ROWID;
```

- 维度顺序固定，空值在 Worker 侧归一为 `''`（Analytics SQL 方言**不支持 COALESCE**，云端实测报 `function coalesce is not supported`）。
- 另有 `rollup_runs(hour_utc, rows, ok, error, updated_at)`：每小时 1 行，供 Cron 观测与覆盖率查询。
- 不加二级索引：所有读都是 `hour_utc` 前缀范围 + 单维 GROUP BY，主键前缀已覆盖。

### 2.2 AE 槽位变更

- `b13 = subId`（此前预留空槽）。来源：`?sub_id=` / `?subid=` / `?s1=` / `?sub_id_1=`，去控制字符、限长 128。
- country/device/os/browser 改为从 `request.cf.country` + UA 提取（此前写空串）。
- b14+ 仍未使用；槽位只追加，不改写既有列。

---

## 3. 写路径

```
GET /c/:token ──► AE 点击（唯一写；不写 D1）
POST /api/postback ──► D1 conversions + conversion_attribution（幂等）
Cron :07 ──► ANALYTICS_SQL 聚合最近 3 个完整小时 ──► D1 click_stats_hourly UPSERT
```

- **为什么重算 3 小时**：AE 入库有秒级到分钟级延迟；只算「上一小时」会漏掉迟到数据。UPSERT 幂等，重算只覆盖计数，不会重复累计。
- **失败语义**：某小时失败 → `rollup_runs.ok=0` + 错误文本，继续处理下个小时；下次 Cron 自动重试（同一小时重跑）。
- **回填**：`POST /api/admin/rollup?hours=N&from_iso=`（N≤24，需 admin JWT）。本地脚本可分页循环回填；90 天全量回填 = 2160 次小时查询，按需分批执行。

---

## 4. 读路径与缓存

| 查询范围 | 数据源 | KV TTL | 说明 |
|---|---|---|---|
| 完全在今天之前（UTC+8 日界） | D1 `click_stats_hourly` | 3600s | 永久历史，可 >90 天；`coverage` 暴露未汇总小时 |
| 完全在今天之内 | AE（`dimensionRangeQuery`） | 300s | 实时；5 分钟缓存按用户要求 |
| 跨今天 | D1 `[from, 今天00:00)` + AE `[今天00:00, until)` | 300s | 按维度键合并求和，只拼一刀 |
| 单条点击明细 | AE | 不缓存（no-store） | 明细必须实时/唯一真源 |
| 转化/收入 | D1 | 不缓存或短缓存 | 已在 `conversions` |

- 浏览器/边缘：`public, max-age=30, s-maxage=60, stale-while-revalidate=30`（沿用报表口径）。
- 今天边界固定为 **Asia/Shanghai 00:00**（UTC+8，无夏令时）；不是 UTC 00:00（否则北京时间早上 8 点才「换天」）。
- 旧接口 `/api/report/over` 保持不变（纯 AE，兼容现有前端）；新接口 `/api/report/range` 走上述分层。前端迁移是在 M5 之后的小改动，避免一次改读模型 + UI 两个变量。

### 4.1 接口

```http
GET /api/report/range?dim=country&since_iso=2026-10-01T00:00:00Z&until_iso=2026-11-04T00:00:00Z
→ { ok, dim, since, until, source: "d1"|"ae"|"d1+ae",
    coverage: { hours, rolled, complete },
    rows: [{ value, clicks, uniques }] }

POST /api/admin/rollup?hours=3[&from_iso=<整点>]   （admin JWT）
GET  /api/admin/rollup/status                       （admin JWT）
```

`dim` 白名单：campaignId / offerId / flowId / landingId / sourceId / subId / country / device / os / browser。

---

## 5. 备选方案对比（为何不选）

| 方案 | 读侧 | 写放大 | >90 天 | 判断 |
|---|---|---|---|---|
| A. 每小时汇总 + 今天读 AE（本方案） | 历史 D1 / 今天 AE | 2–3× | ✅ | **选** |
| B. 每 5 分钟汇总，全部读 D1 | 只读 D1 | 24× 起 | ✅ | 读最简单，写成本最高；留作「读必须只有 D1」时的开关 |
| C. 不汇总，全部读 AE | 只读 AE | 1× | ❌ | 90 天后丢历史；每次报表都打 AE；否 |
| D. 每次 postback 顺带聚合 | D1 | 低 | ✅ | 只有转化维度的计数，无法覆盖点击维度；否 |
| E. Queues 异步汇总 | 同 A | 同 A | ✅ | 更抗突发/可重试，但引入新资源与延迟；M6 再评估 |

---

## 6. 成本与限额（需实测校准）

- **AE 查询**：Cron 每小时 3 次（可降到 2 次）；回填按小时 1 次。查询只扫 1 小时窗口，成本与流量线性。
- **D1 写**：每小时写入行数 = 该小时出现的不同维度组合数。高基数（os×browser×sub_id×country）会放大；观测 `rollup_runs.rows`，若持续 > 5000/小时，考虑：
  1. 把 os/browser 从粒度中移除（改为可选的第二张表）；
  2. 只保留 top-N 维度值，其余归 `__other__`；
  3. 降为每 2 小时一次（牺牲今天的新鲜度，读侧仍可从 AE 补）。
- **D1 存储**：每行约 100–200 B；10 万行/月量级可忽略。
- **单小时行数上限**：SQL `LIMIT 10000`；若命中上限会截断（当前无告警，后续在 `rollup_runs` 增加 `truncated` 标记）。
- 精确计费数字以 Cloudflare 控制台账单为准，本文件不写未核实的单价。

---

## 7. 验收与度量

| # | 指标 | 命令/脚本 | 阈值 |
|---|---|---|---|
| M5-1 | 维度采集 | `npx vitest run src/lib/dimensions.test.ts src/routes/click.test.ts` | UA→device/os/browser、sub_id、country 全分支 |
| M5-2 | 汇总幂等 | `npx vitest run src/lib/rollup.test.ts` | 同小时重跑行数不增、计数覆盖 |
| M5-3 | 分层读 | `npx vitest run src/lib/stats-range.test.ts src/routes/report-range.test.ts` | D1/AE/跨天三分支 + 缓存头 |
| M5-4 | 运维端点 | `npx vitest run src/routes/admin-rollup.test.ts` | 401/400/200、no-store |
| M5-5 | 全量回归 | `npm test` / `npm run typecheck` / `npm run build` | 全绿；entry gzip ≤120 kB |
| M5-6 | 云端汇总 | 部署后 `POST /api/admin/rollup?hours=3` | 返回 ok=true，rows>0；`GET status` 有 3 条 ok=1 |
| M5-7 | 历史读 | `GET /api/report/range?dim=country&since_iso=<昨天>` | source=d1，rows 非空；coverage 与实际小时一致 |
| M5-8 | 今天读 | `GET /api/report/range?dim=country` | source=ae；5 分钟内重复请求命中 KV（响应时间下降） |
| M5-9 | 对账 | 对同一完整小时，`/api/report/range`（d1）与 `/api/report/over`（ae）的 clicks 相等 | 误差 ≤1（采样/迟到） |

云端执行顺序：`d1 migrations apply --remote` → `node ops/run.mjs deploy prod` → 触发回填 → 对账。

---

## 8. 里程碑与风险

| 子里程碑 | 交付物 | 判据 |
|---|---|---|
| M5.1 维度采集 | `dimensions.ts` + click 写 b13 + clicks 明细含 subId | 单测全绿；线上新点击 country/device 非空 |
| M5.2 汇总任务 | migration 0005 + rollup.ts + cron.ts + wrangler triggers | 单测全绿；Cron 日志 event=rollup；rollup_runs ok=1 |
| M5.3 分层读 | stats-range.ts + `/api/report/range` + 缓存 TTL | 三分支单测 + 云端对账 |
| M5.4 云端回填 | 运维端点 + 脚本 | 覆盖最近 7 天；coverage.complete=true |

**风险**
- 回填前历史区间为空：`coverage.complete=false` 会如实暴露，不用假数据填充。
- 时区边界：固定 UTC+8；未来多账户/多时区需把 `REPORT_TZ_OFFSET_MS` 变成配置。
- 维度基数为空值：country 在本地/无 `request.cf` 时为空；生产边缘有值。
- 采样：counts 为 Analytics SQL 加权值，可能与「逐条明细数」有少量偏差；以加权口径为准（与现有报表一致）。
- AE 迟到：重算 3 小时覆盖大部分；极端迟到（>3h）需手工回填该小时。
- 汇总行被删除的维度组合：UPSERT 不会删除旧行；若 AE 因采样修正使某组合消失，D1 会保留旧计数（低概率，后续可改为「先删该小时再插」）。

---

## 9. 云端实测证据（2026-11-04）

| # | 动作 | 真实结果 |
|---|---|---|
| 1 | `npm run typecheck` / `npm test` / `npm run build` / `npm run e2e` | 依次 exit 0；151 tests passed；build exit 0；entry gzip 门槛 PASS；E2E 52 passed |
| 2 | `npx wrangler d1 migrations apply --remote` | 0005、0006 apply ✅；`/api/health` db=`1.4.0` |
| 3 | `printf 'prod-ok\n' \| node ops/run.mjs deploy prod` | exit 0；Version `3a1a5b7f-3ea4-448e-9956-774f1bec8a36`；cron `schedule: 7 * * * *` 已注册 |
| 4 | `node ops/scripts/dev/rollup-verify.mjs` | **PASS 4/4**：backfill-yesterday rows=0；rollup-6h rows=1；status runs=30 ok=30；range-d1-yesterday `source=d1` `coverage={hours:24,rolled:24,complete:true}` |
| 5 | D1 抽查 `click_stats_hourly` | `2026-11-04T04:00:00.000Z` → 1 个维度组合，clicks=205、uniques=1 |
| 6 | M5-9 对账：同一完整小时 AE vs D1 | `/api/report/over?dim=country\|device\|subId&since=04:00Z&until=05:00Z` 均 clicks=205、uniques=1 → 与 D1 完全一致，误差 0 |

**云端踩坑与修正**
- Analytics SQL 方言**不支持 `COALESCE`**：首版汇总 SQL 用了 `COALESCE(blob2,'')`，云端全部小时失败，报 `Input was invalid: function coalesce is not supported`。修正为 SQL 不做空值处理、在 `mapRollupRows` 归一 `null → ''`；`rollup.test.ts` 增加 `not.toContain("COALESCE")` 断言防回归。
- **陈旧 KV 缓存会掩盖 D1 回填**：失败那次验收已把 `stats:range:country:<昨天>` 以 `source=d1, rolled=0` 写入 KV（历史 TTL 3600s）；修正 SQL 并回填后，读接口仍返回旧缓存，导致 coverage 假阴性。处理：`wrangler kv key delete --namespace-id 159092ab1d164db2862f776ddf1ee2ab --remote "stats:range:..."` 后重跑即 PASS。运维含义：**回填完成后如需立即生效，要按 `stats:range:*` 前缀清缓存**（或等 TTL 自然过期）；不能只看一次读结果判断回填是否成功，应同时查 `rollup_runs`。

