## 背景

Issue #1195（D9）· F3：F2 已做 RUM 采集（`POST /api/rum` 写 AE 独立数据集 `RUM_AE`，`indexes=[命名空间, metric, path]`、`doubles=[at, value]`、`blobs=[delta, path]`），但**数据无消费面**——管理端看不到 CWV。本 PR 补齐「只读消费端点 + 管理端概览面板」，让 RUM 数据可用。

## 改动

### Worker 侧（只读消费端点）
- **新增 `GET /api/admin/rum/summary`**（`src/routes/admin/rum.ts`，注册于 `src/app.ts`，位于 `/api/admin/*` 全局 `requireAdmin` 守卫之后）：
  - 按窗口聚合 `RUM_AE`：每 metric（LCP/INP/CLS/FCP/TTFB）的 `n/mean/p75/p90/p95` + **粗略健康达标**（LCP<2500ms、INP<200ms、CLS<0.1 的达标比例）。
  - **AE SQL 不支持 QUANTILE**：分位在本地对原始行做 nearest-rank（复用 `click-latency-report.mjs` 口径，`src/lib/rum-summary.ts::nearestRankQuantile`）。
  - 窗口默认 `env RUM_SUMMARY_WINDOW_HOURS`（缺省 24h，允许 1..720）；支持 `?hours=` 逐次覆盖。
  - 按 path 分组 top（默认 LCP）附于响应（匿名恒归 `__anon` 哨兵，不取敏感 URL）。
  - **只读**：仅 SELECT；绑定缺失/失败/超时降级 `503 {ok:false}`，绝不伪造空数据；不改 `src/routes/rum.ts` 采集、不新增写路径。
- `src/lib/rum-summary.ts`：纯聚合函数（`summarizeRumMetrics` / `summarizeRumPaths`）+ 查询封装，可独立单测。
- `src/types.ts` 新增 `RUM_SUMMARY_WINDOW_HOURS?: string`；`wrangler.jsonc` main + previews vars 声明默认 `24`。

### 前端（`web/src`）
- **新增 RUM 概览面板** `web/src/pages/settings/Monitoring.tsx`：读上述端点，展示各 metric 的 p75/p90/p95/mean/达标率卡片 + LCP by path 列表；24h/7d 窗口切换（纯展示、无写）。
- 路由 `settings/monitoring`（静态段优先级高于 `settings/:section`，独立于 SettingsShell）；入口挂 `Settings` 导航组「RUM / CWV」。

### 测试
- `src/lib/rum-summary.test.ts`（13 用例）：分位 nearest-rank 口径、达标率（LCP/INP/CLS 有阈值、FCP/TTFB 为 null）、未知/非法值丢弃、path 归组、`queryRumSummary` 绑定缺失/失败降级/preview 数据集。
- `src/routes/admin/rum.test.ts`（5 用例）：匿名 401（requireAdmin）、授权 200 形状、`?hours=` 覆盖、env 窗口可调、AE 失败 503。

## 验证
- `npm run typecheck`：exit 0（双 tsc + qa receiver）
- `npx vitest run src/lib/rum-summary.test.ts src/routes/admin/rum.test.ts`：18/18 绿
- `npm run lint`：exit 0（eslint + prettier + design-gates + ux-gates + backend-gates）
- `npm run build`：exit 0

## 范围与纪律
- 只读消费面：不改 `/api/rum` 采集、不新增写路径、不新增 `.tc-*`/`fixed inset-0`（design-gates 拦）、不改 src 热路径。
- `RUM_SUMMARY_WINDOW_HOURS` 走 env 可调（呼应目标）。

## 关联
- 为 #1148（CWV/Lighthouse）提供管理端可见的真实用户 CWV 证据消费面（D9 F3）。