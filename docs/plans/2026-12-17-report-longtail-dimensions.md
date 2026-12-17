# 报表长尾维度（#931 / D7）容量测算与 expand-only 方案 —— 待产品决策，尚未实施

> 状态：**设计草案，等待 owner 决策**（不阻塞已交付项）。基线：`origin/main` `04fdf49f`（2026-12-17 核对）。
> 目标：#931 要求补 ISP / 城市 / 连接类型 / 语言 / 关键词 + `subId6–10` + 历史段。本文给出**现状缺口、容量测算、可选架构、推荐路径与回滚**；在 owner 确认维度优先级与保留期前不改 schema / AE 写入。

## 1. 现状（源码核验）

- **AE 点击行（唯一明细源）**：schema v8 写 20 blobs / 16 doubles / 1 index（AE 上限：20/20/1，blobs 合计 ≤16 KB，index ≤96 B）。
  - `b14–b18` = `subId1–5`（索引级，可按 blob 过滤/分组）；`b13` = 旧单值 subId；`b19` = network 投影；`b20` = 上下文 JSON（`subId6–10` + 其它 extra，受 `CLICK_CONTEXT_MAX_BYTES` 限制）。
  - 证据：`src/lib/ae.ts:1-20, 98-135`；`docs/ae-json-capacity-assessment.md`。
- **报表可用维度**：`Dim` 共 15 个实体维度：campaign/offer/flow/landing/source/subId + `subId1–5`（AE `blob14–18`）+ country/device/os/browser；**没有** ISP/city/connection/language/keyword，也没有 `subId6–10`。
  - 证据：`src/lib/report.ts:352-419`（`DIMS` / `DIM_COL`）。
- **D1 小时汇总**：`click_stats_hourly` 由 `src/lib/rollup.ts` 每小时从 AE 按 10 维 GROUP BY 原子替换写入（`ROLLUP_DIMS`，`src/lib/rollup.ts:17-49, 107`）；`click_stats_hourly` 主键 = `(hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser)`（`migrations/0005_click_stats.sql:6-22`）。
  - D1 历史段仅覆盖这 10 维；`DIM_D1_COL` 明确 `subId1–5` **无 D1 列**（历史段不参与，待迁移）——`src/lib/report.ts:530-543`。
- **保留期**：`click_stats_hourly` 365 天（`src/lib/retention.ts:15`）；`conversion_click_context` 用于转化快照（`migrations/0046_conversion_click_context.sql:3`）。
- **容量基线（FinOps 证据）**：2026-11-29→12-06 共 2,130 点击、月化约 9.1k 点击（`docs/finops-cost-curves.md`）；当前为测试模拟数据，不能代表真实投放量级。D1 硬顶 10 GB（`src/lib/retention.ts` / D5 目标）。

## 2. 容量测算（关键）

长尾维度的成本由**分组基数（cardinality）**而不是点击量决定：

| 维度 | 典型基数 | 备注 |
|---|---|---|
| ISP / ASN | 10²–10³ | 可用 `request.cf.asn` + 自建/ip-index 映射 |
| 城市 | 10³–10⁴ | `request.cf.city`；IP 库城市级精度有限 |
| 连接类型 | ~3–5 | 需自建映射（AE 无原生连接类型） |
| 语言 | 10² | `Accept-Language` 主语言 |
| 关键词 | 10⁴–10⁶+ | 广告平台 keyword（Taboola/Outbrain 等）；高基数 |
| `subId6–10` | 由投放方决定，可接近点击量 | 每条点击都可能唯一（如 click_id） |

若把上述全部并入 `click_stats_hourly` 主键（11 列 → 20+ 列），最坏情况主键组合数 = 各维基数乘积（如 10³×10³×10⁴×10⁶×10⁵），**行数从「点击量级」爆炸到「点击×维度组合」**；D1 10 GB 会在高量级下被击穿，且 `WITHOUT ROWID` 主键宽度与写入放大显著。

**粗算（示例假设，待真实分布校准）**：当前 `click_stats_hourly` 行数 ≈ 点击量 / 每 (10 维组合) 平均点击（假设 3–5）≈ 2k–3k 行/月（测试量级）。加入 `keyword`（假设 20% 点击有值且 500 唯一值）与 `subId6–10`（假设 10% 点击填满且几乎唯一）后，仅 `subId6–10` 就可把行数推近点击量；10 万点击/月 → 10 万行/月；按每行 ~300 B 估 ≈ 30 MB/月 → 365 天 ≈ 360 MB（单维）；若同时按 keyword×subId 交叉分组则再乘数倍。**结论：不能简单往现有汇总表加列，必须按查询形态拆表/分层。**

## 3. 可选方案

| 方案 | 做法 | 优点 | 缺点 |
|---|---|---|---|
| **A. 直接扩 `click_stats_hourly` 主键** | 加 `isp/city/connection/language/keyword/sub_id_6..10` 到 PK 与 GROUP BY | 查询最简 | 行数爆炸 + 写入放大 + D1 10GB 风险；rollup 每 10 分钟重算成本高；不推荐 |
| **B. 分维度汇总表（推荐 Phase 1）** | 新增若干窄表：`click_stats_geo_hourly`(country/region/city/isp/connection)、`click_stats_tech_hourly`(language/device/os/browser)、`click_stats_subid_hourly`(sub_id_1..10)、`click_stats_keyword_hourly`(keyword)；保留现有 10 维表不动；各自有合理保留期（如 geo 180d、keyword 90d、subid 90d） | expand-only；每条查询只扫对应窄表；可按维裁剪基数；回滚容易 | 写入需在 rollup 中多跑 3–4 条 AE GROUP BY；查询层需按维度选表；跨表交叉维度（如 keyword×city）不支持 |
| **C. 明细留 AE，D1 只做核心汇总（推荐长期）** | 历史长尾直接查 AE（3 个月保留期；`b14–b20` 已带 subId1–10/network/context）；D1 只保留高价值低基数汇总（country/device/os/browser + subId1–5 + keyword 低基数名次） | 无需把高基数写 D1；AE 已保存 3 个月明细；成本最低 | 受 AE 3 个月保留期限制；b20 JSON 查询需 SQL JSON 函数、不能走 index；>90 天历史长尾仍需 D1 或 R2 归档 |
| **D. 高基数子集采样** | `subId6–10`/keyword 仅对部分点击采样入库/入 AE 投影 | 成本可控 | 报表口径变为估计；需要采样率字段与误差说明；不满足「精确查找」诉求 |

## 4. 推荐路径（需 owner 选择维度优先级与保留期后实施）

**Phase 1（1–2 个 PR，expand-only）**
1. 先补**确定性最强、基数可控**的维度到 `report.ts`：`language`、`connectionType`、`isp`（ASN）、`city`，通过 AE 新增 blob（需检查 20 blob 上限；b20 context JSON 已可放 `extra`，可直接从 `ctx` 读而不新增 blob）或从现有 `b20` JSON 取；D1 侧仅把 4 个低基数维度加入 `click_stats_geo_hourly`（新表）或按需扩展到 `click_stats_hourly`（若 owner 接受行数增长）。
2. `subId6–10`：AE 已有（`b20` JSON，`src/lib/ae.ts:111-132`），先开放 **AE 实时/3 个月历史查询**（`report.ts` `Dim` 增加 `subId6–10`，`DIM_COL` 映射为 JSON 提取表达式或新增独立 blob）；D1 历史段暂不承诺（或建 `click_stats_subid_hourly` 窄表）。
3. `keyword`：先确认来源（广告平台 keyword 是否在 `source_id/sub_id` 中已有约定）；若无可靠来源，不新增字段，先以 `sub_id_*` 承载并在报表说明。
4. 保留期：新增表按 90–180 天（`retention.ts` 白名单 + `env-tuning`），不改变现有 365 天；`retention_runs` 审计复用 T1.1 机制。
5. 容量护栏：在 rollup 前检查各新表行数/字节预算（或 `rollup_runs` 记录行数），超阈值降级为仅 AE；`docs/` 记录实测行数。

**Phase 2（若要 >90 天精确历史）**：D1 窄表或 R2 冷归档 + 按需回填；成本随保留期线性。

## 5. 需 owner 回答

1. #931 的 MUST 维度清单与优先级（ISP/城市/连接类型/语言/关键词/subId6–10）？是否接受「AE 3 个月 + D1 有限保留」而非永久历史？
2. `keyword` 数据来源：平台报表回填、`sub_id` 约定、还是用户手填？当前无统一来源（源码未发现 keyword 入点击链路的字段）。
3. 可接受的 D1 增量预算（10 GB 中给长尾多少）与保留期（90/180/365 天）？
4. 是否接受交叉维度（如 keyword × city）暂不支持（方案 B 限制），或坚持任意交叉（则只能走 AE 明细/采样）？
5. `subId6–10` 是否包含高基数 click_id 用途（若是，D1 汇总几乎必然行数爆炸，必须走 AE 或采样）？

## 6. 证据与未核验

- 已核验：`src/lib/ae.ts:1-20,98-135`；`src/lib/report.ts:352-419,530-543`；`src/lib/rollup.ts:17-49,107`；`migrations/0005_click_stats.sql:6-22`；`migrations/0046_conversion_click_context.sql`；`docs/ae-json-capacity-assessment.md`；`docs/finops-cost-curves.md`。
- 未核验（需 owner/真实流量）：真实 keyword 来源与基数、AE 3 个月保留期内的实际行数、生产 `rollup_runs` 最新行数、D1 10 GB 当前用量（本机无 CF token）。
- 本文件不构成实施批准；在 owner 回答 §5 前不写迁移/代码。
