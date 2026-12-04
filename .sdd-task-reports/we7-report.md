# W-E7 任务报告：Sources 流量来源模块补运营常用列（#491 P2）

- 分支：`module/w-e7-sources`（基于最新 origin/main）
- 工作树：`D:\suyee\affiliate\track-we7`
- 目标：为 Sources 列表补 3 类运营常用列：**bots / bot_share**、**三层 unique clicks（campaign/stream/global）**、**per-status revenue（lead/sale/rejected/trash）**，全部**复用既有聚合**（AE/click/report 口径），未新增任何写集合/迁移。保留既有优势列（TTB avg、Report payout）与既有 17 列。

---

## 一、新列清单与数据来源/口径

| 前端列 key | 列名 | metric | 数据来源 | 口径（复用 or 新增） |
|---|---|---|---|---|
| `bots` | Bots | bots | AE `blob10=is_bot`（`SUM(CASE WHEN blob10='1' THEN 1 ELSE 0 END)`） | **复用** #105/#347 机器人判定（CF 原生 `request.cf` → AE is_bot） |
| `botShare` | Bot share | botShare | 前端派生 = `bots / clicks` | 派生列（同 AE is_bot/blob10 口径），不进 D1/AE 额外交互 |
| `streamUniques` | UC (stream) | streamUniques | AE `double5`（`SUM(double5)`） | **复用** #347 stream 层唯一判定 |
| `globalUniques` | UC (global) | globalUniques | AE `double6`（`SUM(double6)`） | **复用** #347 global 层唯一判定 |
| `revenueSale` | Revenue (sale) | revenueSale | D1 conversions：`SUM(CASE WHEN status='approved' AND conversion_type='sale' THEN revenue END)` | **复用** 既有 `sales` 计数同一 status×conversion_type CASE 口径，仅新增其 revenue 投影 |
| `revenueLead` | Revenue (lead) | revenueLead | D1 conversions：`status='approved' AND conversion_type='lead'` | 同上（复用 `leads` 计数口径） |
| `revenueRejected` | Revenue (rejected) | revenueRejected | D1 conversions：`status='rejected' AND conversion_type='rejected'` | 同上（复用 rejected 计数口径之一） |
| `revenueTrash` | Revenue (trash) | revenueTrash | D1 conversions：`status='rejected' AND conversion_type='trash'` | 同上（复用 rejected 计数口径之一） |

- **无新增写集合 / 无新增 DB 轮询**：bots/UC 三层从 AE 维度聚合同查询内追加两列投影（d5/d6/b10）；per-status 收入在既有 `conversionDimensionQuery` 的同一 D1 conversions 读内追加 4 个 `SUM(CASE…)` 投影，并沿用 `mergeDimensionMetrics → withDerivedMetrics` 合并链路透传。
- **三层 UC campaign 层**即既有 `uniques`（`SUM(double1)`，列 `UC (campaign)` 已在列配置中，`defaultVisible:false`）。
- 口径边界：`streamUniques`/`globalUniques` 缺省（该层未判定/不可用）输出字段缺省，不伪造 0；前端对这些列不显示误导性合计。

## 二、后端改动

- `src/lib/report.ts`
  - `ReportRow` 增加 `bots?`、`streamUniques?`、`globalUniques?` 及 per-status 收入字段。
  - `dimensionReportQuery` / `dimensionRangeQuery` 的 SELECT 追加 `SUM(double5) AS streamUniques`、`SUM(double6) AS globalUniques`、`SUM(CASE WHEN blob10='1' ...) AS bots`（与 TTB `AVG(CASE WHEN double7>0 …)` 同查询，纯加列，不改既有列）。
  - `mapRows`/`mapDimensionRows` 归一化新增可选数值字段。
- `src/lib/report-metrics.ts`
  - `ConversionMetricRow` 增加 `revenueSale/Lead/Rejected/Trash` 可选字段。
  - `conversionDimensionQuery` SELECT 追加 4 个 per-status revenue 投影别名 `revenue_sale/_lead/_rejected/_trash`。
  - `queryConversionDimension` 把新列映射为数字字段。
  - `mergeDimensionMetrics`（Sources 列表 / workbench 数据链路）把 per-status 收入并入行（`?? 0`）。
- `src/lib/entity-metric-sort.ts`：`metricColumns` 追加 `bots/streamUniques/globalUniques/revenueSale/…/revenueTrash`，支持服务端排序。

## 三、前端改动

- `web/src/lib/entity-ui.ts`
  - `MetricKey` 追加 `bots/streamUniques/globalUniques/revenueSale/revenueLead/revenueRejected/revenueTrash/botShare`。
  - `ENTITY_UI.sources.columns` 追加 8 列，全部 `defaultVisible:false`（避免横溢；用户经列配置开启），保留原 17 列含 `ttbAvg`/`reportPayout`。
- `web/src/lib/entity-metrics.ts`：`metricText` / `totalsText` 增补新列分支（计数用整数、收入用金额、botShare 按 bots/clicks 派生比例）。
- `web/src/lib/report.ts`：`ReportRow` + `normalizeReportRow` 增补 `bots/streamUniques/globalUniques/revenueSale/…/revenueTrash`（missing 归一为 0，口径与既有字段一致）。
- `web/src/components/MantineEntityList.tsx`：`METRIC_SORT_COLUMNS` 追加新列（`botShare` 为派生比例不入服务端排序白名单，避免前端 offer 排序而后端 400）。
- i18n：`en-US.json` / `zh-CN.json` 增补 `ui.*` 键（Bots / Bot share / UC (stream) / UC (global) / Revenue (sale|lead|rejected|trash)）。

## 四、排序/筛选

- 已接入：bots、UC stream、UC global、per-status 收入 4 项均可服务端排序（前端 `METRIC_SORT_COLUMNS` + 后端 `entity-metric-sort` `metricColumns` 已对齐）。
- 明确不做：`botShare`（派生比例）服务端排序，避免排序值与白名单/数值源不一致；不强求项按简要「不强求」处理。

## 五、保留优势列

- `ttbAvg`（TTB avg, ms）与 `reportPayout`（Payout）均保留，未见缩减。

## 六、测试 / lint / tsc

- 新增测试
  - `src/lib/report-metrics.test.ts`：per-status revenue 的 SQL 投影、`queryConversionDimension` 映射、`mergeDimensionMetrics` 并入（含 only-conversion 行补 0）。
  - `src/lib/report.test.ts`：#491 维度查询投影 bots / UC stream·global。
  - `web/src/lib/entity-metrics.test.ts`（在既有文件追加 `#491` block）：新列 metricText/totalsText 格式与 botShare 派生合计。
- 命令与结果
  - `npx vitest run`（sources 相关 + 新增，10 文件 231 用例）→ **全部通过**（report/object/integration/scope/admin/trends 前后端）。
  - `npx eslint .` → **0 error**（302 条为既有仓库级 warning，含 `entity-metrics.ts` 既有 complexity warning，本改动未新增 error）。
  - `npx tsc --noEmit` → **0 错误**。
  - `npx prettier --write` 已格式化全部改动文件。

## 七、验收逐条核对

1. ✅ 后端 sources 列表/详情补充 bots、bot_share、三层 unique_clicks、per-status revenue——已通过 `queryAllDimensionClicks`（AE d5/d6/b10）+ `queryConversionDimension`（D1 per-status）+ `mergeDimensionMetrics` 链路注入 Sources workbench `/over?dim=sourceId&entity_scope=sources&metrics=1` 行。
2. ✅ 复用既有聚合（AE/click/report 口径）：bots/UC 走 AE 既有列；per-status 走既有 conversions 读；`botShare` 为前端派生——未新增写集合/DB 轮询。
3. ✅ 前端 `ENTITY_UI.sources.columns` 增加 8 列，均 `defaultVisible:false`，用户可列配置开启；i18n 中英双语已补。
4. ✅ 排序：新数值列（bots/UC/per-status 收入）接入服务端排序白名单；botShare 不强求。
5. ✅ 保留 TTB avg / Report payout 及原 17 列。
6. ✅ eslint 0 error、tsc 0 错误、prettier 已写、vitest 全绿。

## 八、commit

- 见 git commit hash（本次 commit 产物，见下方返回摘要）。