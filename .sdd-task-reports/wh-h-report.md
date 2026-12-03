# W-H 报表口径与对账（#662 + #546）实现报告

- **工作树**：`D:\suyee\affiliate\track-wh`（分支 `module/w-h-report`，上游 `origin/main @ eb9d0524`）
- **BRIEF**：`.superpowers/sdd/8mod/wh-h-brief.md`
- **范围**：核验 #662 剩余口径并补齐实现+测试；禁触 `migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts`。
- **验证结论**：相关报表单测全绿 + `npx tsc --noEmit` PASS。

---

## 六类口径逐项核对表

### 1. I1 口径（#662 / #738 R1） — 已交付，证据：`src/lib/reconciliation.ts` + `src/lib/reconciliation.test.ts`
- 实现：`evaluateConversionLedger`（报表引擎 CASE 口径 vs 原始账本分桶），#738 起 I1 报表侧改用 `conversionMetricConditions(types)`（读 runtime `conversionTypes`），与生产报表引擎逐字同构，防配置漂移，缺失 `DOMAIN_CONFIG_CACHE` 回落 `types=undefined`（status='approved'）。
- 测试：`reconciliation.test.ts` — `describe("I1 evaluateConversionLedger")`（映射一致通过 / status 漂移归因 / revenue 独立告警 / 负值扣回+多币种不误报）+ `describe("I1 runDailyReconciliation conversionTypes alignment")`（conversionTypes 漂移抓取：`sale includeInRevenue:false` → i1.pass=false，回落通过）。
- 无重复计入风险的报表侧并进一步印证：`click-filters.test.ts`「permanent history + automatic Analytics SQL sampling weights」，`rollup.test.ts`/`flow-click-counts.test.ts`/`flow-click-ledger.test.ts` 均断言 `_sample_interval` 不被手写二次加权（Analytics SQL binding 方言 `COUNT()`/`SUM(double1)`/`SUM(double2)` 自动加权做一次）。

### 2. 90 天截断（#662 R2 / #740） — 已交付（服务端）+ **本次补齐 web 披露**
- 服务端：`src/routes/report.ts:99-104` `aeCoverage()` 生成 `{retentionDays:90, truncated, requestedSince, effectiveSince}`；`/report`(L162)、`/over`（时序 L324 / 分组趋势 L266）、`/group`(L634)、`/range` 均返回 coverage，`AE_RETENTION_DAYS=90`（`src/lib/reconciliation.ts:41`）。D1 永久历史（>90d 通过 M5 /range D1 侧提供）与无 D1 列的 sub_id_N 维度按 AE 保留夹紧并标记 `coverage.complete=false`（`stats-range.ts:160-182`）。
- 测试证据（既有）：`src/routes/report.test.ts`「#662 R2 AE >90-day retention coverage disclosure」；`stats-range.test.ts`「sub_id_N 区间超出 AE 90 天保留 → 从保留起点读并标记 coverage 不完整」「完全在今天之前 → 只读 D1 永久历史」。
- **本次补齐（web 缺口）**：前端此前忽略服务端 coverage，当用户选「all time / last_year / 自定义 >90 天」时 CreateReport/Trends 静默只显示最近 90 天。新增：
  - `reportCoverage()` 透传助手 + `coverageTruncated`/`coverageRetentionDays` 字段贯通 `fetchTimeSeriesReportPage`、`fetchGroupedReport(Pages)`、`fetchTrendDimensionReport`（`web/src/lib/report.ts`、`web/src/lib/report-dimension.ts`）。
  - `CreateReport.tsx`、`Trends.tsx` 在 coverageTruncated 时渲染 `data-testid="retention-truncated"` 提示（读取服务端 retentionDays，缺省 90）。
  - 文案键 `report.retention.truncated`（`zh-CN.json` / `en-US.json`）。

### 3. range Top200（#662 R3 / #740） — 已交付，证据：`src/lib/stats-range.ts` + `src/lib/stats-range.test.ts`
- 实现：`dimensionRange` 分页 `normalizePagination`（limit 默认 200、上限 2000、offset≥0），`+1` 探测 `has_more`；跨今天合并每段 `fetchLimit=min(2000, offset+limit+1)` 防尾部交错被截断；`/range` 路由限 `limit∈[1,2000]、offset≥0`。
- 测试证据：`stats-range.test.ts`「d1+ae 跨天分页尾部合并准确且 hasMore 中间/末页正确」「d1+ae 支持超越 Top 200 分页（limit=200,offset=200）」等；`report.test.ts`「/api/report/range（catch 559）」与 R2 页内 90d 断言。
- 未发现边界缺口。

### 4. 时区 / 时间口径（#737 R4 + #750 R5） — 已交付，证据：`src/lib/time.ts`、`src/routes/report.ts`、`src/lib/stats-range.ts`、`src/lib/report-metrics.ts`
- reportTimezone（R4）：`routes/report.ts:726` `loadRuntimeSettings().main.reportTimezone ?? "Asia/Shanghai"`，D1/AE「今天」切界走 `startOfReportDay(now, reportTz)`（IANA，`time.ts`）；cache key 含 `reportTz`。证据：`time.test.ts`（Asia/Shanghai/Tokyo/UTC 日界）、`stats-range.test.ts`「reportTimezone = America/New_York 时按纽约午夜切分」、`runtime.test.ts`（reportTimezone round-trip）。
- 点击 vs 转化时间（R5 timeBasis）：`report-metrics.ts` `conversionTimeExpr` — click = `COALESCE(click_datetime, created_at)`，conversion = `created_at`，贯通维度/时间桶/分组/货币 4 个查询；`/over`、`/group` 接受 `?time_basis=`。证据：`report-metrics.test.ts`「#662 R5 conversion timeBasis」、`report.test.ts`「#662 R5/R6: supports ?time_basis=click|conversion, rejects invalid」。
- 未发现矛盾：点击侧恒按点击时间（AE timestamp），转化侧按所选 timeBasis 分桶，符合设计口径。

### 5. 多币种 / 金额位数（#750 R6） — 已交付，证据：`src/lib/report-metrics.ts` + `web` 多币种披露 + `web/src/lib/report.ts fmtMoney`
- 币种披露：`conversionCurrencyQuery` 按 currency 分桶（`report-metrics.ts:426-461`），`/over`、`/group` 返回 `currencies`（DISTINCT，`routes/report.ts readReportCurrencies`）；web `KpiCards.tsx`/`CreateReport.tsx`/`Trends.tsx` 在 `currencies.length>1` 时渲染「多币种混算（未换汇，按原币相加）」。
- 测试证据：`report.test.ts`「#662 R5/R6 … exposes currencies」（EUR+USD）；`report-metrics.test.ts`「conversionCurrencyQuery 按 currency 分桶」；web `report-coverage.test.ts` 不涉币种；`report.ts` 前端 `currencies` 透传。
- 金额位数：`fmtMoney(v, digits=2)`（`web/src/lib/report.ts:631`）对 revenue/profit/payout 用 2 位；voluntary **cost 用 4 位**（`REPORT_COST_PRECISION=4`，`chart-tooltip.ts:7`，KpiCards `fmtMoney(cost,4)`、Trends/dashboard 统一）——per-click 成本小数位有意义，属按指标有意的精度设定而非不一致（`chart-tooltip.test.ts` 断言 `REPORT_COST_PRECISION===4`）。收入/利润/支出提供一致 2 位舍入（`toFixed`）。

### 6. #546 AE 采样加权与 14 KiB 超限丢弃披露 — 已交付（页面）+ 本次补文案/透传测试
- 页面披露：`CreateReport.tsx`、`Trends.tsx` 渲染 `data-testid="sampling-disclosure"`，文案键 `report.sampling.notice`（A)采样加权估算；14 KiB 超限事件入库前整体丢弃；按估算值看待）。
- 对账可信度：`reconciliation.ts` I3 对 AE 采样聚合 vs D1 rollup 差异有界（阈值默认 5%，超保留期 `skipped`），文档头注释 + `reconciliation.test.ts` I3 用例。
- **本次补齐**：新增 `web/src/lib/report-coverage.test.ts`「locks the sampling / 14KiB … copy in both languages」锁住 zh/en 披露必须同时含「采样」与「14 KiB/丢弃」；并新增 coverage 透传单测把 90 天截断与采样披露同页打通。

---

## 本次改动清单（git diff 摘要）
- `web/src/lib/report.ts`：新增 `reportCoverage()`/`ReportCoverageResult`；`coverage` 并入 `RawReport`；`TimeSeriesReportPage`/`GroupedReportPage`/`fetchGroupedReportPage(s)` 透传 `coverageTruncated`/`coverageRetentionDays`。
- `web/src/lib/report-dimension.ts`：`TrendDimensionPage` 透传 coverage。
- `web/src/pages/CreateReport.tsx`、`web/src/pages/Trends.tsx`：`coverageTruncated` 时渲染 `data-testid="retention-truncated"` 提示。
- `web/src/locales/zh-CN.json`、`en-US.json`：新增 `report.retention.truncated`。
- `web/src/lib/report-coverage.test.ts`：新增 6 用例（三个取数函数的 coverage 透传 + `reportCoverage` 边界 + 披露文案锁定）。
- `web/src/lib/report-filters.test.ts`：既有 toEqual 断言适应新返回字段（`currencies/coverageTruncated/coverageRetentionDays`）。

## 验证
- `npx tsc --noEmit` → EXIT=0（PASS）
- 报表相关 `npx vitest run`（`src/lib/report*`、`src/routes/report*`、`stats-range`、`reconciliation`、全部 `web/src/lib/report*.test.ts`）→ 全绿
- 全量 web lib 单测（`web/src/lib/*.test.ts`）→ 98 files / 1096 tests PASS

## Concern
1. **web 90 天披露为本次补齐项**：#740 已在服务端 deliver coverage 字段，但前端此前忽略，本次补上 UI 提示与测试。展示行为（CreateReport/Trends）后续可在 e2e 补一条视觉断言（repo 单测环境为 node-only，无 jsdom/组件渲染）。
2. **金额位数按指标分化**：cost=4 位、revenue/profit/payout=2 位是既有、有意的 per-click 精度设计（`REPORT_COST_PRECISION` 有测试锁定），未改动；若产品要求所有金额统一位数需另决策。
3. **时区 R4 为「默认 Asia/Shanghai」口径**：路由在无 `DOMAIN_CONFIG_CACHE` 时回落默认；`/range` 是否正确按用户设置切界只见于 lib 级（America/New_York）与 runtime 配置 round-trip 测试，无端到端路由断言——属证据覆盖充分但可再补一端的低风险观察（未改动，避免无谓码）。
4. 未发现与既有 I1/I2/I3 对账、D1 永久历史、sub_id_N AE 夹紧相关的新缺口；无新增 DB 迁移需求（migration 缺口：无）。

## Commit
见 git log（本报告所涉改动已提交到 `module/w-h-report`）。