# W-H 报表口径剩余验收报告（#662 + #546）

- 分支：`module/w-h-report`（工作树 `D:\suyee\affiliate\track-wh`，基线 `eb9d0524`）
- 本批补码/测试/报告 commit：**`66b8df2c`**（见文末 git id）
- 时间：2026-12-05

## 结论

六类口径均已落地；本批核验发现并补齐 2 处 API/对账披露缺口（/range 的 90 天 AE 保留截断披露、
对账 I3 的 AE 采样+14 KiB 口径披露），补了 /range Top200 默认上限的路由级测试。其余为「已交付/已一致的证据」，
无大面积改码。

---

## 六类口径逐项核对表

| # | 口径 | 状态 | 已交付证据 | 本批补齐 |
|---|---|---|---|---|
| 1 | **I1 口径**（不重复/不漏计） | ✅ 已交付一致 | `src/lib/reconciliation.ts` `evaluateConversionLedger`/`i1ReportSql` 以转换账本分桶 vs 报表引擎 CASE 口径逐日比对；test `src/lib/reconciliation.test.ts`（count/revenue drift、缺日/多日、负值扣回冲、多币种混算不误报、conversionTypes 配置漂移）；commit `24cd541b`(#738 R1) | —（无缺口） |
| 2 | **90 天截断**（窗口截断 + 明确披露） | ✅ 主面已交付；/range 本批补齐披露 | `/over`/`/group`/`/` 用 `aeCoverage()`（`src/routes/report.ts:99`）返回 `coverage{truncated,retentionDays,effectiveSince}`；web `web/src/lib/report.ts reportCoverage` + `report-coverage.test.ts`；CreateReport/Trends 渲染 `retention-truncated` + i18n `report.retention.truncated`；commit `6eb3a20b`(#662 R2 server)、`1d950e48`(#662 R2 web) | `/range` 对无 D1 列的 `sub_id_N` 维度窗口早于 AE 90 天保留时，此前仅返回模糊的 `coverage.complete=false`；现同步返回 `retention{truncated:true,retentionDays:90}`（`stats-range.ts dimensionRange`），与 /over//group 同披露语义，rewritten tests |
| 3 | **range Top200**（分页与上限） | ✅ 已交付；本批补路由级默认上限测试 | `/range` 路由 `limit` 缺省 200（`src/routes/report.ts:737`），`stats-range.ts normalizePagination` 缺省 200 / 上限 2000；`stats-range.test.ts` 覆盖 Top200 边界、offset/limit 夹紧、超越 Top200 尾部合并、hasMore；commit `6eb3a20b`(#662 R3) | `report-range.test.ts` 新增：无 limit 请求 → AE SQL `LIMIT 201`（默认 Top200、+1 探测 hasMore），锁定「Top200 上限为默认」口径 |
| 4 | **时区 / 时间口径** | ✅ 已交付一致 | `reportTimezone`（#737 R4，commit `30fa5771`）：`/range` 按 IANA 计算今日边界（`time.ts startOfReportDay` + `stats-range.ts`，含 New_York 单测）；「点击时间 vs 转化时间」`timeBasis`（#750 `cea9a3e9` / #751 `2808efb8`）：`report-metrics.ts conversionTimeExpr`（created_at vs click_datetime）在 /over、/group 落地，web `report-url-state.ts` time_basis + Trends/CreateReport 切换 | —（无缺口，见 concern C2 设计级提示） |
| 5 | **多币种 / 金额位数** | ✅ 已交付一致 | `/group`、`/over` 时间序列与 dim 模式返回 `currencies`（`report-metrics.ts conversionCurrencyQuery`）；web CreateReport/Trends/KpiCards 显示「多币种混算…未换汇」提示；**金额位数一致**：对账 I1 `round2`（2 位）与 web 显示 `fmtMoney(v, digits=2)`（`web/src/lib/report.ts:672`）同取 2 位；commit `cea9a3e9`/`2808efb8`(#750/#751 R6) | —（无缺口） |
| 6 | **#546 AE 采样披露**（报表 + 对账） | ✅ 报表已交付；对账本批补齐披露 | 报表侧：CreateReport/Trends `sampling-disclosure` + i18n `report.sampling.notice`（采样加权 + 14 KiB 丢弃）；`report-coverage.test.ts` 锁定中英文案关键词；commit `1d950e48`(#546)；对账 I3 已有 AE `COUNT()` 自动加权 vs D1 rollup 差异有界（`reconciliation.ts` I3，`AE_RETENTION_DAYS=90`，超保留标记 skipped） | 对账侧 H2：I3 结果新增 `weightedDisclosure`（`AE_SAMPLING_DISCLOSURE` 常量，采样加权+14 KiB 丢弃注解），并写入 `reconciliationToLogs` 的 i3 metadata；`reconciliation.test.ts` 新增披露关键词锁定 + 落痕断言 |

---

## 单测 / 类型检查

验证命令（worktree `D:\suyee\affiliate\track-wh`，node_modules junction）：

- `npx vitest run src/lib/stats-range.ts src/lib/reconciliation.test.ts src/routes/report-range.test.ts` → **3 files / 38 tests passed**
- `npx vitest run src/lib/report-metrics.test.ts src/lib/report.test.ts src/routes/report.test.ts src/routes/report-scope.test.ts src/routes/report-groups-time.test.ts src/routes/report-filters.test.ts src/routes/report-dimension-trends.test.ts src/routes/object-report.integration.test.ts web/src/lib/report-coverage.test.ts web/src/lib/report-catalog.test.ts web/src/lib/report-metrics.test.ts web/src/lib/report-range.test.ts` → **12 files / 160 tests passed**
- `npx vitest run src/routes/report-access.test.ts src/routes/report-progression.test.ts web/src/lib/report-pagination.test.ts web/src/lib/report-filters.test.ts web/src/lib/report-url-state.test.ts web/src/lib/report-ranges.test.ts web/src/lib/report-signal.test.ts web/src/lib/report-render.test.ts` → **8 files / 169 tests passed**
- `npx tsc --noEmit` → exit 0（干净）

本批新增/改动测试：
- `src/lib/stats-range.test.ts`：`retention` 披露 + 保留内缺省
- `src/routes/report-range.test.ts`：默认 Top200（LIMIT 201）+ sub_id 超保留 retention 透传
- `src/lib/reconciliation.test.ts`：I3 `weightedDisclosure` 关键词 + `reconciliationToLogs` 落痕带披露
- 改动文件：`src/lib/stats-range.ts`、`src/lib/reconciliation.ts`（只读常量+字段+log metadata）、两个测试文件

## 缺口 → 转 lead 评估（需 migration / 设计裁决，本批不落地）

- **C1 /range sub_id_N 永久历史（需 migration）**：`subId1..5` 未在 `click_stats_hourly` 物化（`report.ts DIM_D1_COL` 无 sub_id_N），`/range` 历史只能读 AE、受 90 天保留钳制。全量永久历史需在 `click_stats_hourly` 加 sub_id_N 列 + rollup 回填（migration，lead 收口）。
- **C2 reportTimezone 只作用于 /range 今日边界**：`/over`/`/group` 日桶分组（AE `toStartOfInterval` day 为 UTC）与 web 日期预设（固定 UTC+8）不消费可配置 `reportTimezone`；若运营把 `reportTimezone` 设为非 +8，各报表面「日」边界会不一致。属设计裁决（统一走 `reportTimezone` / 或文档明示 /range 独用），非纯实现缺口，建议 lead 定夺。
- **C3 >90d 窗口点击/转化不同窗**：`/over`、`/group` 对超 AE 保留窗口，clicks 截到 90 天、conversions(D1 永久)仍按全窗计数（`conversionDimensionQuery/…(since)` 用原始 since，AE 侧用 `querySince` 截断）。已通过 `retention-truncated` 披露点击截断，但 CR/EPC/现金比率混合了不匹配窗口；披露文案未明示「转化仍含全窗」。功能口径 ok、属语义提示增强，建议 lead 定是否在披露文案补一句。

## Concerns

1. `/range` 新增 `retention` 字段为纯追加、不影响既有 `coverage{hours,rolled,complete}` 语义，KV 缓存体向后兼容。
2. `/api/report/range` 目前无 web 页面消费（仅单测/e2e），披露为 API 级；若后续接入报表页需在 UI 透传 `retention.truncated`。
3. web 多币种/保留截断提示部分为硬编码中文（非 i18n），属既有外观项，不在本批范围。
4. 对账 I3 `weightedDisclosure` 为说明性字符串常量，不改变差异判定逻辑（pass 判据不变）。

## commit

- **`66b8df2c`** `feat(reports): #662/#546 reconcile report-scope —— /range AE-retention truncation disclosure + I3 sampling/14KiB disclosure + Top200 default tests`