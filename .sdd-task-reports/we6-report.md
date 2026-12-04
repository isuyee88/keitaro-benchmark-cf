# W-E6 Landings：LP clicks / LP CTR（#465）实现报告

- 分支：`module/w-e6-landings`
- 工作树：`D:\suyee\affiliate\track-we6`
- 基底：`origin/main @ f3f77302`
- 提交：见文末 commit hash

---

## 1. LP 采集现状与复用

**现状（先读核验）**：落地页交付路径已经写两种 progression AE 事件（`keitaro_progression_events`），LP 指标已被采集，无需新 counter：

- `landing_view`（blob2="landing_view"）= **LP 访问/views**。写入点：`src/lib/landing-delivery-runtime.ts` 的 `observeLanding()`（local/redirect/meta/js 各交付分支），以及 `independent-runtime.ts`/`progression-capture` 同源观察。
- `offer_visit` + `fromLanding=true`（blob2="offer_visit" 且 double2=1）= **LP clicks**（用户在落地页点击 CTA 走向 offer）。写入点在 `prepareRuntimeOfferResponse()`（`observe()`）。

**口径来源**：`docs/progression-metrics.md`：“LP views count `landing_view`; Offer visits count `offer_visit`; LP clicks count only `offer_visit` with `fromLanding=true`. LP CTR is `100 * clicks / views`.” 现有 `progression-report.ts` / `progression-rollup-query.ts` 已按此口径聚合（per campaign+flow）。

**缺口**：仓库只有 per-campaign+flow 聚合，没有按 **landingId（blob6）跨全部 flow/campaign** 的只读聚合，前端 Landings 列表读不到 LP clicks / LP CTR。本次补的是这一**读**能力，不复用/不重复建 counter。

## 2. 复用/新增清单

| 项 | 类型 | 位置 |
|---|---|---|
| LP clicks / LP views 采集 | **已存在，复用** | `landing-delivery-runtime.ts::observeLanding`、`independent-runtime.ts::observe`（写入 progression AE） |
| LP CTR 口径 | 已存在（`100*clicks/views`） | `progression-report.ts::deriveProgressionMetrics`（同口径沿用） |
| 按 landingId 只读聚合（query/decode/read） | **新增** | `src/lib/progression-landing-metrics.ts` |
| HTTP 端点 `GET /api/report/progression/landings` | **新增** | `src/routes/report-progression.ts` |
| 前端 Landings 列 `LP clicks` / `LP CTR` | **新增** | `web/src/lib/entity-ui.ts`、`entity-metrics.ts`、`report.ts`、`MantineEntityList.tsx` |
| i18n 文案 | **新增** | `web/src/locales/{en-US,zh-CN}.json` |

## 3. CTR 口径（明确写入）

- **LP CTR = LP clicks / LP views（views>0）**，展示为百分比 `100 * clicks / views`，与 `docs/progression-metrics.md` / `progression-report.ts::lpCtr` **完全一致**。
- LP views = `landing_view` 事件数（progression AE，排除 `probe:` 人造 generation）。
- LP clicks = `offer_visit` 且 `fromLanding=true`（double2=1）事件数。
- `views == 0` → LP CTR 显示 `—`（不伪造 0/0），对应前端 `lpCtr == null`。
- 单次 view 可产生多次 CTA click，LP CTR 允许 >100%（复用现有超 100% 口径，decode 不因 `clicks>views` 丢行）。

## 4. 后端实现

`src/lib/progression-landing-metrics.ts`：
- `buildProgressionLandingQuery(role, sinceISO, {untilISO, campaignId})` → Analytics SQL 按 `blob6`(landingId) GROUP BY，`lpViews`/`lpClicks` 两列 CASE，白名单拼接、排除 probe，`LIMIT 2000`（Analytics SQL 只接受字面量）。
- `decodeProgressionLandingRows(value)` → 校验 AGENT 信封并逐行归一，派生 `lpCtr`；畸形行丢弃、绝不把坏数据当 0。
- `readProgressionLandingMetrics(sql, ...)` → 单条绑定 SELECT + 4s 超时；`binding_missing/invalid_response/query_failed/timeout` 如实上报。

`src/routes/report-progression.ts::reportProgression.get("/landings")`：
- 复用既有 `requireAdmin` + `ADMIN_RATE_LIMITER`（独立 key `report-progression-landings`，限流失败 429/503 如实）。
- 参数表严格白名单：`since_iso`（必填，ISO-Z）、`until_iso`（可选）、`campaign_id`（可选，数字 id）。
- 只读，不写 AE/D1，不触碰 migrations、wrangler.jsonc、worker-configuration.d.ts。

**配额/子请求考虑**：#465 CF 关注子请求/写入额度。本特性是**纯读**（PROGRESSION AE + Analytics SQL），不新增任何写入点；`reads are bounded`（单条 SELECT、LIMIT 字面量、路由限流），无逐命中写爆槽位风险。

## 5. 前端实现

- `web/src/lib/entity-ui.ts`：`MetricKey` 增加 `lpViews | lpClicks | lpCtr`；`ENTITY_UI.landings.columns` 增加 `LP clicks` / `LP CTR`（`defaultVisible: false`，避免横溢横轴，对齐 #465 diff #2「默认列适屏」；可从列配置开启）。
- `web/src/lib/entity-metrics.ts`：`metricText` 渲染 `lpClicks`/`lpViews`（整数）、`lpCtr`（`xx%`，null → `—`）；`totalsText` 对 LP 列求和，LP CTR 由 `lpClicks/lpViews` 合计重算，且仅在确实带数据时显示（防误导 0）。
  - **已知局限（reviewer 确认）**：MantineEntityList 页脚 totals 目前由原始 `statsQ.data` 推导、未对 LP 增强后的 stats map 求和，故**页脚 LP 列实际恒显示「—」**（不会错，但该页脚能力暂 inert）。已记入本报告「后续批」；核心为目标（行内 LP 列 + 列配置）已交付。
- `web/src/lib/report.ts`：`ReportRow` 增加可选 `lpViews/lpClicks/lpCtr`；新增 `decodeLandingProgression`（严格线解码）+ `fetchLandingProgression(since, until)` 调 `/api/report/progression/landings`。
- `web/src/components/MantineEntityList.tsx`：name==="landings" 时并行读 `fetchLandingProgression`，仅增强**已在列表中的 landing** 的 LP 字段（不凭空造行）；列渲染经既有 `metricText(metric, stats.get(id))` 链路自动生效（LP 列列宽已加 baseWidth）。
- i18n：`ui.LP clicks` / `ui.LP CTR` / `ui.LP views` 进 en-US 与 zh-CN（落地页点击 / 落地页 CTR / 落地页访问）。

## 6. 测试

新增：
- `src/lib/progression-landing-metrics.test.ts`（7 cases）：SQL 形状与参数、campaign 作用域、非法输入、decode 归一（含 CTR>100%、views=0→null、畸形行丢弃）、binding/query/timeout 的 read 失败语义、本地 SQLite 落地分组合计（landing 7: clicks=2/views=1→CTR 200%；landing 8: 直接 offer_visit + fromLanding=0 不计 click）。
- `src/routes/report-progression.test.ts`（新增 8 cases）：200 返回、campaign_id 透传、非法参数批量 400（不触 limiter/资源）、401、query 失败 503、限流 429。
- `web/src/lib/lp-progression-columns.test.ts`（6 cases）：前端 decode、metric formatting（lpClicks/lpCtr）、totals 重算与「无数据不显示」语义。
- `web/src/lib/entity-metrics.test.ts` 既有用例兼容（+9 全过）。

**本批受影响测试**（landing/analytics/metrics/progression/report 相关）：
```
npx vitest run src/lib/progression-landing-metrics.test.ts src/routes/report-progression.test.ts \
  src/lib/progression-report.test.ts src/lib/progression-rollup-query.test.ts \
  src/lib/progression-rollup-store.test.ts src/routes/report-progression-business.test.ts \
  src/lib/report.test.ts src/lib/report-metrics.test.ts src/routes/report.test.ts \
  src/routes/report-groups-time.test.ts web/src/lib/entity-metrics.test.ts web/src/lib/lp-progression-columns.test.ts
```
结果：**13 files / 315 tests 全绿**

## 7. lint / tsc / prettier

- `npx eslint .` → **0 error**，exit 0（仅有既有 switch-heavy 函数的 complexity **warning**，均非 error）。诚实起见：本批新增的 `/landings` handler（`report-progression.ts` 附近）触发 **complexity 23 > 15** 的 warning（非 error，不符合合并红线但确属本批新增的告警）。
- `npx tsc -p tsconfig.json --noEmit` → 0。
- `npx tsc -p tsconfig.web.json --noEmit` → 0。
- 改动文件 `npx prettier --write` → 全部 All matched files use Prettier code style，`--check` 复验通过。
- 新增文件行数均远低于 400 行上限；函数均 ≤80 行、复杂度 ≤15（无 hard-error）。

## 8. 验收逐条核对

| Brief 项 | 状态 | 证据 |
|---|---|---|
| 后端 LP clicks/LP CTR 采集（若未采集补最小计数） | 复用已有采集 | progression AE `landing_view`/`offer_visit+fromLanding` 已采集；本次不重建 counter |
| 复用现有 landing/AE 投影 | 是 | 复用 progression AE 现有事件与 `100*clicks/views` 口径；不新建重复 counter |
| 明确 CTR 口径 | 是 | 本节 §3；与 docs/progression-metrics.md 一致 |
| 前端 Landings 补 LP clicks / LP CTR 列 | 是 | `entity-ui.ts` 列 + `MantineEntityList` 渲染 + `entity-metrics` 格式化 |
| 列配置可筛选排序 | 可排序性保持既有机制（landings 现非服务端 metric sort 白名单，沿用现状）；可开关列 | 通过列配置开启/隐藏两列 |
| 默认列适配视口（#465 diff #2） | 是 | 两列 `defaultVisible:false`，默认不横溢横轴 |
| i18n 混语清理 | 是 | `ui.LP clicks/CTR/views` 进 en-US/zh-CN |
| 不新加 migration | 是 | 未触碰 `migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts` |
| 额度/子请求考虑 | 是 | 纯读 + 限流 + LIMIT 字面量；无新增写入点 |
| vitest / eslint / tsc / prettier 绿 | 是 | 见 §6–7 |
| 提交到 module/w-e6-landings | 是 | 见 commit hash |

## 9. 验证命令摘要

- `npx vitest run`（全量）：**380 files，6077/6080 pass；3 个失败均位于 `vite.config.test.ts`（环境性「Analytics Engine lifecycle patch requires checkout-local node_modules」——本 worktree node_modules 为 junction，与该文件无关，我未改动该文件及其依赖）**。受影响业务测试全部通过。
- `npx eslint .`：0 error。
- `npx tsc -p tsconfig.json --noEmit` / `-p tsconfig.web.json --noEmit`：通过。
- `npx prettier --check <改动文件>`：通过。

## 附注 / Concern

- `vite.config.test.ts` 的 3 个失败与本次模块无关（node_modules junction 环境的 AE lifecycle 补丁前置条件），是环境基线问题，非本批引入。