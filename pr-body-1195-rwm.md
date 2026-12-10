## 背景

Issue #1195（D9）· F2-P1：CWV/Lighthouse 证据链缺失——`perf-telemetry` 只测匿名 `/login`、perf-gate 仍 `--skip-lighthouse`、全仓无 RUM（`web-vitals` 0 引用、无 `/api/rum` 端点）。本 PR 新增**真实用户测量（RUM）采集与上报**，为 CWV/Lighthouse>90（#1148）建立增量、低侵入的证据链。

## 改动

### Worker 侧（只读采集端点）
- **新增 `POST /api/rum`**（`src/routes/rum.ts`，注册于 `src/app.ts`，独立于 `/api/admin/*`，登录前首屏也可上报）：
  - 接收前端 web-vitals 上报的 `{ name, value, id, delta, path }`（支持单条或批量数组，上限 50 条吞掉打爆）。
  - 鉴权语义：持有有效登录 JWT → 记完整 `metric + pathname`；未登录 → 仍接受 LCP/INP/CLS/FCP/TTFB 记 metric，但 **path 记空（不记敏感）**——符合「登录前允许 LCP 上报，但只记 metric」。
  - 探活/校验健全：metric 白名单、value/delta 有限且 0..120s、id 限长、path 仅纯 pathname（剔除 query/hash/空白）。
  - 非阻塞写 AE 独立数据集 `RUM_AE`（`indexes=[命名空间, metric, path]`；`doubles=[at, value]`；`blobs=[delta, path]`），写失败静默丢弃，绝不影响主流程。
- **低流量限流**：新增 `RUM_RATE_LIMITER`（600/min 宽松阈值）；客户端另有节流+批量合并，双层防打爆。
- **绑定**：`wrangler.jsonc` 新增 `RUM_AE`（`keitaro_rum_events`，preview 为 `keitaro_rum_events_preview`）与 `RUM_RATE_LIMITER`；`src/types.ts` Env 同步声明（`src/lib/rum.ts` 提供解析/编码/写入）。

### 前端（`web/src`）
- **新增 `web/src/lib/rum.ts`**：引入 `web-vitals`，注册 `onCLS/onINP/onLCP/onFCP/onTTFB`，路由级（含首屏）上报。
  - 只上报 `metric/value/id/delta/pathname`（`location.pathname`，无 query/token/完整 URL）；token 仅放 `Authorization` 头，绝不上报进 body。
  - 客户端节流（≥2s 间隔）+ 批量合并 + `fetch(keepalive)` 页面隐藏/关闭兜底；全部 best-effort。
- **`web/src/main.tsx`**：bootstrap 首帧前调用 `reportWebVitals()`，尽早捕获 TTFB/LCP/FCP。
- `web-vitals@^6.2.3` 已在依赖中（未新增安装）。

### 测试
- 新增 `src/routes/rum.test.ts`（6 用例，先红后绿）：匿名丢弃 path、带 token 保留 pathname（剔除 query）、坏 metric/value → 400 不写、批量跳过无效项、限流 → 429 不写。

## 验证
- `npx tsc -p tsconfig.json --noEmit`：exit 0
- `npx tsc -p tsconfig.web.json --noEmit`：exit 0
- `npx vitest run src/routes/rum.test.ts`：6/6 绿
- `npm run build`：exit 0
- eslint + prettier：exit 0

## 范围与纪律
- 未改 `migrations/`、`.github/workflows`、`e2e/`；未引入同步 I/O 到热路径；未上报敏感信息。
- RUM 采集为证据链增量，不改 perf-gate/`--skip-lighthouse` 现有行为（属另一模块，见 #1195 其余 F 项）。

## 关联
- 支撑 #1148（Lighthouse>90）的 CWV 真实用户证据底座；patch D9 F2 P1。