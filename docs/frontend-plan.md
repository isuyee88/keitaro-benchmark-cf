# 前端架构方案与实施任务清单（keitaro-benchmark-cf）

> 状态：**FE0–FE4 已完成；FE5 部分完成（2026-11-04）**。FE4（JWT 登录 + 7 对象 CRUD 面板 + 路由守卫）已交付并回归通过。输入：`docs/90-PLAN.md`（M3 交付物）、`docs/api-plan.md`（端点契约）、`docs/db-plan.md`（对象表）、`docs/keitaro-recon-settings.md`（Keitaro 后台走查）。
> 结论先行：**React 19 + TypeScript + Vite（`@cloudflare/vite-plugin`）+ Tailwind v4**，单 Worker 同源托管；只读报表面先交付，**写侧 CRUD 与鉴权一起最后交付**（遵守用户「鉴权相关任务留在最后」——已于 FE4 完成）。

---

## 1. 需求澄清（结合子）

**① 为什么现在提。** 后端 M1–M4 的数据面已基本闭环（点击→AE、转化→D1、报表读 API 已上线），但 90-PLAN 的 M3 交付物里 CRUD 面板 + Dashboard/Trends/Click log/Create report 仍是空白；没有 UI，平台只有 API 没有产品。此刻提，是要把「能查数」变成「能看数、能配对象」。

**② 最终目的。** 不是复刻 Keitaro 的每一像素，而是复刻它被验证过的**交互骨架**（列表→编辑器、可配置列、明细 vs 聚合两套对象），用 Cloudflare 单 Worker 同源部署，做到：打开即用、无 CORS、首屏轻、报表查询不烧钱。隐含需求（未明说但必须有）：
- 报表口径必须与后端 AE 采样加权一致（`SUM(_sample_interval*double)`），UI 不能自己再算一遍。
- 所有管理写操作最终要过 JWT；但鉴权已拍板延后 → 前端必须先留好鉴权缝，不能把「无鉴权 CRUD」做成既成事实。
- 列很多（Keitaro 68 列）→ 表格必须支持列显隐/排序/持久化，否则日报表不可用。

**③ 命中职能面。**
- 技术轴 = **前端**（框架/路由/表格/构建）+ **平台基建**（Vite 插件与 Workers Static Assets 的路由/部署契约）。
- 业务轴 = **投流/归因**（报表维度、Click log 字段）+ **内容/LP**（落地页与 Offer 的编辑/预览）。
- 两体系均落具体任务（见 §7）；不派单边。

**未决假设（需在 FE0 实测后回填，不靠猜）：**
- `@cloudflare/vite-plugin` 构建产物路径与 `ops/run.mjs` 的 `--var ENVIRONMENT` 兼容性 —— FE0 验证。
- Keitaro 前端框架版本已实测（见 §2），但其**状态管理细节**（Redux store 结构）不可见，按行为等价设计，不逆向。

---

## 2. Keitaro 前端架构研究（实测证据）

### 2.1 第一手证据

| 证据 | 方法 | 结论 |
|---|---|---|
| 后台为 React 应用 | `curl -x 127.0.0.1:7897 https://demo.keitaro.io/admin/assets/login.js`（1,077,816 B）grep：`react`×125、`React`×26 | **是 React**，非 Vue/Angular/jQuery 多页 |
| React 版本 | bundle 内 `version:"17.0.2"` | React **17.0.2**（非 18/19） |
| 状态/表单/请求 | `redux`×9、`formik`×14、`axios`×15、`moment`×54、`emotion`×7、`lodash`×6 | Redux + Formik + Axios + Moment + Emotion 的经典中后台栈 |
| 构建 | bundle 头 `!function(){var e={270:function...}` + `login.js.LICENSE.txt` | **webpack** 打包 |
| 路由/状态载体 | recon：`#!/dashboard`、`?s=~(campaign~null~range~(...))`、`limit~25~offset~0` | Hash 路由 + **服务端序列化状态放 URL**（retained-state SPA） |
| 列表→编辑器 | recon：所有对象行点击进 `#!xxx/{id}`；Settings 弹窗 | 统一「列表 → 详情编辑器」模式 |
| 明细 vs 聚合 | recon：`#!/clicks/log` 是逐事件明细 grid；Create report 是维度聚合，两者不同对象 | 报表层必须拆成**两套页面/两套查询** |
| 列系统 | recon：68 列可开关 + 默认开 20 列 + 可排序，状态进 hash | **可配置列网格**是硬需求 |

### 2.2 可借鉴 / 明确不照抄

| Keitaro 做法 | 我们的取舍 | 理由 |
|---|---|---|
| React 17 + Redux + Formik + Axios + Moment | **采纳 React，其余换现代等价物**：TanStack Query（服务端缓存）、react-hook-form（表单）、原生 fetch、Intl/dayjs | Redux 管服务端缓存冗余；Moment 已停止维护；Formik 重渲染性能差 |
| 状态序列化进 `?s=~(...)` | **改为可读的 URL search params**（`?from=&to=&dim=&page=`） | 可分享/可调试/可被 Playwright 断言；`?s=` 是其实现细节，不是产品需求 |
| 68 列网格 | **采纳**，用 TanStack Table 做列显隐/排序/宽度持久化 | 报表可用性的核心 |
| 列表→编辑器 + 弹窗 | **采纳** | ERP 式信息架构，用户心智成熟 |
| 明细 log 与聚合报表分离 | **采纳**：Click log（明细）与 Create report（聚合）两个路由 | 对应后端 AE 明细查询 vs `/api/report/over` 聚合 |
| React 17 / webpack / Moment | **不照抄** | 版本老、包体大；新项目无历史包袱 |

### 2.3 官方依据（Cloudflare，已核）

- Workers React 指南：SPA 必须 `assets.not_found_handling = "single-page-application"`，并配 `run_worker_first = ["/api/*"]`。来源：`developers.cloudflare.com/workers/framework-guides/web-apps/react/`。
- `@cloudflare/vite-plugin`：`vite build` 产出 `dist/`（`client/` 子目录 + Worker 代码 + 生成的 `wrangler.json`）；`assets.directory` **无需手写**，由插件指向 client 构建产物；部署直接用生成配置。来源：`workers/vite-plugin/reference/static-assets/`、`workers/vite-plugin/tutorial/`。
- 高级路由 `run_worker_first` 数组需 Wrangler ≥4.20（本仓 4.157 ✓，minor 157 > 20）且 Vite 插件 ≥1.7（新装取最新）。来源：`workers/static-assets/routing/single-page-application/`。
- 本仓现状 `wrangler.jsonc` 的 `assets` **缺 `not_found_handling`**，且 `run_worker_first` 只含 `/c/*`、`/api/*` —— FE0 必改。

---

## 3. 技术选型（决策 + 备选 + 依据）

| 维度 | 选定 | 备选 | 依据 |
|---|---|---|---|
| 框架 | **React 19 + TypeScript** | Vue 3 / Svelte | Keitaro 自身即 React（实测）；CF 官方 React 指南；表格/查询生态最成熟 |
| 构建/开发 | **Vite + `@cloudflare/vite-plugin`** | 纯 Vite + `wrangler dev` 双进程 | 官方推荐；单进程同时跑 Worker 与 HMR；产出可直接部署 |
| 路由 | **React Router（library mode）** | TanStack Router | 官方 React 指南提及 React Router 与 SPA fallback；团队心智成本低 |
| 服务端状态 | **TanStack Query** | SWR / RTK Query | 缓存、失效、重试、并发去重开箱即用；不引入 Redux |
| 表格 | **TanStack Table（headless）+ 自研列配置** | AG Grid Community | headless 可控包体与样式；AG Grid 功能强但体积大、许可需审 |
| 表单 | **react-hook-form + zod** | Formik + Yup | 轻、少重渲染；zod schema 可与后端校验共用（后续） |
| 样式 | **Tailwind CSS v4（`@tailwindcss/vite`）** | CSS Modules / Emotion | 官方示例即此组合；无运行时；密集后台 UI 迭代快 |
| 图表 | **Recharts** | ECharts / Chart.js | React 原生、API 简单；数据量增大再评估 ECharts |
| UI 本地状态 | **URL search params + 极少量 `useState`** | Redux / Zustand | 报表筛选可分享；避免为少量 UI 状态引入全局 store |
| API 客户端 | **手写 typed fetch wrapper + 共享 DTO** | `hono/client` `hc<AppType>` | 现有 Hono 路由非链式定义，`hc` 需重构后端；typed wrapper 零风险 |
| 测试 | **Vitest + Testing Library + Playwright** | Cypress | 复用现有 Vitest；T08 需要真实浏览器 E2E |
| 部署 | **`vite build` → `wrangler deploy`（用生成的 wrangler.json）** | 纯 `wrangler deploy` | 官方 Vite 插件流程；仍走 `ops/run.mjs` 入口，不裸跑 |

**新增依赖（需在 FE0 计划中一次性列明并锁定版本）：**
`react`、`react-dom`、`react-router`、`@tanstack/react-query`、`@tanstack/react-table`、`react-hook-form`、`zod`、`recharts`、`tailwindcss`、`@tailwindcss/vite`、`vite`、`@vitejs/plugin-react`、`@cloudflare/vite-plugin`、`typescript`（已有）、`@playwright/test`（dev）。
> 版本在 FE0 用 `npm view <pkg> version` 实测后写入 `package.json`；不凭记忆填版本号。

---

## 4. 目录结构与构建契约

```
track/
├─ index.html                 # Vite 入口（根目录，官方默认布局）
├─ vite.config.ts             # react() + cloudflare() + tailwindcss()
├─ web/src/
│  ├─ main.tsx / App.tsx / router.tsx / styles.css
│  ├─ lib/        api.ts（typed fetch + 统一信封解析）、query.ts、format.ts、auth.ts
│  ├─ components/ AppShell、DataGrid、FilterBar、TimeRange、KpiTile、EmptyState、ErrorState
│  ├─ features/
│  │  ├─ dashboard/
│  │  ├─ reports/  trends/、create-report/、click-log/
│  │  └─ entities/ campaigns/、flows/、offers/、landings/、sources/、networks/、domains/
│  └─ schemas/    zod 实体 schema（与后端字段一一对应）
├─ shared/dto.ts              # 前后端共享 DTO 类型（单一事实源）
├─ src/                       # Worker（保持现状，不动路由实现）
├─ dist/                      # 构建产物（gitignore）
└─ wrangler.jsonc             # assets 加 not_found_handling；run_worker_first 保持 /c/*、/api/*
```

**构建契约（FE0 验证项）：**
- `vite build` → `dist/client/` + Worker + 生成的 `wrangler.json`。
- `wrangler deploy` 使用生成配置；`ops/run.mjs` 改为「先 `npm run build`，再在产物目录 deploy」。
- `ENVIRONMENT` 的 staging/prod 覆盖方式在 FE0 实测：优先 `CLOUDFLARE_ENV`（插件官方环境机制），若与现有 `--var` 冲突则在 runbook 写明替代，不猜。

---

## 5. 信息架构 / 页面清单（对齐 90-PLAN M3）

| 路由 | 页面 | 数据来源 | 鉴权（最终态） | 优先级 |
|---|---|---|---|---|
| `/` | Dashboard：KPI 卡 + Landing/Offer/Source 面板 + Recent Clicks | `/api/report/over`、`/api/stats/summary` | 管理员 Bearer；HTTP `no-store`（#230） | P0 |
| `/trends` | Trends：时间序列 + 维度/度量切换 | `/api/report/over` | 管理员 Bearer；HTTP `no-store`（#230） | P0 |
| `/reports/create` | Create report：维度×度量构建器 + 表格/导出 | `/api/report/group` | 管理员 Bearer；HTTP `no-store`（#230） | P0 |
| `/reports/clicks` | Click log：逐事件明细 + 过滤/分页/列配置 | **新增 `/api/admin/clicks`** | JWT（落地后） | P1 |
| `/campaigns`、`/campaigns/:id` | Campaign 列表 + 编辑器（内嵌报表） | CRUD（未实现） | JWT | P2（与鉴权同批） |
| `/flows/:id` | Flow 编辑器（归属 campaign） | CRUD（未实现） | JWT | P2 |
| `/offers`、`/offers/:id` | Offer 列表 + 编辑器 | CRUD（未实现） | JWT | P2 |
| `/landings`、`/landings/:id` | Landing 列表 + 编辑器 | CRUD（未实现） | JWT | P2 |
| `/sources`、`/sources/:id` | Source 列表 + 编辑器 | CRUD（未实现） | JWT | P2 |
| `/networks`、`/networks/:id` | 联盟网络列表 + 编辑器 | CRUD（未实现） | JWT | P2 |
| `/domains`、`/domains/:id` | 域列表 + 编辑器 | CRUD（未实现） | JWT | P2 |
| `/settings` | 最小设置（只读展示 ENVIRONMENT/版本） | `/api/health` | JWT | P3 |
| `/login` | 登录页（占位，鉴权里程碑启用） | `/api/admin/auth/login`（延后） | — | P3 |

**交互约定：**
- 列表页统一：搜索框、时间范围、分页、列显隐、行点击进编辑器。
- 编辑器统一：表单校验（zod）、保存/取消、未保存离开提示、保存后失效相关 Query 缓存。
- 报表页统一：筛选状态写 URL；刷新保持状态；空/错误/加载三态明确。
- 数字口径：点击/唯一/转化来自后端加权结果，前端**只格式化不重算**。

---

## 6. 前后端契约缺口（前端开工前/并行必须补）

| # | 缺口 | 现状 | 对前端影响 | 归属 |
|---|---|---|---|---|
| G1 | `assets.not_found_handling` | ✅ 已加（FE0） | — | 已闭环 |
| G2 | `run_worker_first` 与 Vite 构建 | ✅ 插件自动指向 `dist/client`（FE0 实测） | — | 已闭环 |
| G3 | 对象表 `0002_objects.sql` | 未建 | CRUD 无表可写 | 后端（db-plan §3.2–3.6） |
| G4 | `networks` / `domains` 表 | db-plan 只列 5 对象表 | 两个 CRUD 页面无后端 | 后端（补 db-plan） |
| G5 | `/api/admin/*` CRUD | 规划未实现 | 7 个实体页无接口 | 后端（与鉴权同批） |
| G6 | `/api/admin/clicks` 明细查询 | ✅ 2026-11-04 已实现（复合游标 + 白名单；临时公开只读） | Click log 已接入 | 已闭环（FE4 补 JWT） |
| G7 | `/api/stats/summary` | ✅ 2026-11-04 已实现（AE 点击 + D1 转化/收入） | Dashboard 转化/收入 KPI 已接入 | 已闭环 |
| G7b | `/api/report/over?bucket=hour\|day` | ✅ 2026-11-04 已实现（线上 SQL 实测） | Trends 原无时间序列 | 已闭环 |
| G8 | `/api/admin/auth/login` + JWT | 用户拍板延后 | 管理页不可用 | 后端（最后） |

**分流原则（遵守「鉴权最后」）：**
- **P0/P1 只读面**依赖管理员接口；只读不授予匿名数据访问权。Click log 已由 FE4 加 JWT；#230 将报告、财务汇总、归因与自定义公式纳入同一管理员边界。
- **P2 写侧 CRUD 与 G8 鉴权同批交付**，避免出现「无鉴权可写」的既成事实。

---

## 7. 实施里程碑与任务清单

> 验收口径遵循 CLAUDE.md §12：每个里程碑必须有**命令 + 预期输出 + 退出码**；无脚本的能力不算完成。

### FE0 · 工具链与构建通道（P0，先决）— ✅ 已完成 2026-11-04
**任务**
1. 安装依赖并锁版本；新增 `dev`/`build`/`preview`/`test:e2e` 脚本。
2. `vite.config.ts`：`react()` + `cloudflare()` + `tailwindcss()`。
3. `wrangler.jsonc`：`assets.not_found_handling = "single-page-application"`；`run_worker_first` 保持 `["/c/*", "/api/*"]`；`assets.directory` 移除（插件自动指向 `dist/client`）。
4. `ops/run.mjs` 接入 `vite build`；确认 staging/prod 环境变量覆盖方式。
5. `.gitignore` 增加 `dist/`。
6. 根 `index.html` + `web/src/` 最小 React 壳（替换 M1 静态页；旧 `assets/index.html` 暂留待确认删除）。

**实测版本**：React 19.3.1 · Vite 7.3.7 · `@vitejs/plugin-react` 5.2.0 · `@cloudflare/vite-plugin` 1.67.0（peer 要求 Wrangler ≥4.156.1，本仓 4.157.0 ✓）· Tailwind 4.3.4 · Playwright 1.64.1。
> 选 Vite 7 而非 8：Vite 8 的 `@vitejs/plugin-react@6` 附带 Rolldown/oxc 新 peer，风险与收益不成比例。

**验收（实测输出）**
```text
npm run typecheck   → exit 0（tsc -p tsconfig.json + tsconfig.web.json）
npm test            → 6 files / 39 tests passed, exit 0
npm run build       → exit 0
  dist/client/index.html, assets/*.css 12.28 kB (gzip 3.28), assets/*.js 292.72 kB (gzip 92.25)
  dist/keitaro_benchmark_cf/{index.js, wrangler.json}
npx wrangler deploy --dry-run --var ENVIRONMENT:staging → exit 0
  Using redirected configuration → dist/keitaro_benchmark_cf/wrangler.json
  assets: "..\\client", not_found_handling=single-page-application, run_worker_first=["/c/*","/api/*"]
vite preview 路由冒烟：
  /               → 200 text/html（含 #root）
  /reports/trends → 200 text/html（SPA fallback）
  /api/health     → 200 {"status":"ok","db":"1.1.0"}
  /c/badtoken     → 422 {"ok":false,"status":422}（Worker 优先）
  /api/nope       → 404 {"ok":false,"status":404}
vite dev 同样四项通过（localhost:8788）。
npm run test:e2e → 2 passed（Chromium；控制台 error=0；深链 fallback）
```
**判据达成**：构建/类型/单测三绿；`/c/:token` 与 `/api/*` 仍走 Worker，未知前端路由返回 index.html。✅

> 注意：构建会把 `.dev.vars` 复制到 `dist/keitaro_benchmark_cf/.dev.vars`（本地 preview 用）。`dist/` 已 gitignore；**不得提交或外发 dist 目录**。

### FE1 · 应用壳 + 路由 + API 客户端（P0）— ✅ 已完成 2026-11-04
**任务**：AppShell（侧栏/顶栏/健康徽标）、React Router 路由表（20 路由 + 404）、`lib/api.ts`（统一信封/超时/ApiError）、`lib/query.ts`、`lib/health.ts`、Dashboard 与占位页。
**验收（实测输出）**
```text
npm run typecheck → exit 0
npm test          → 39 passed, exit 0
npm run build     → exit 0（initial JS 359.83 kB / gzip 113.52 kB；CSS gzip 4.02 kB）
npm run test:e2e  → 23 passed (34.7s)
  - 20 条路由逐条断言 h1 渲染 + 控制台 error=0
  - 侧栏导航跳转 /offers 成功
  - 深链 /reports/trends SPA fallback 200
```
**判据达成**：全部占位路由可达、导航可用、控制台 error=0。✅

### FE2 · Dashboard + Trends + Create report（P0，只读）— ✅ 已完成 2026-11-04
**任务**：KPI 卡（clicks/uniques/campaigns/top）、维度柱状图 + 表格、时间范围、Create report 维度×范围构建器与 CSV 导出；URL 状态同步；空/错/载三态。
**实测输出**
```text
npm run typecheck → exit 0（worker + web 双 tsconfig）
npm test          → 39 passed, exit 0
npm run build     → exit 0
  assets/index-B2xv4mPW.js          370.00 kB │ gzip 116.35 kB   ← 首屏 JS
  assets/DimensionChart-YKEY_xWq.js 393.29 kB │ gzip 113.91 kB   ← 懒加载独立 chunk
npm run test:e2e  → 27 passed (32.7s)
  - Dashboard：KPI 160/110/camp-a、图表 application 角色、表格行
  - Create report：URL ?dim/range 回放、切维度重取、CSV 按钮
  - Trends：G7b 真实时间序列（bucket API）+ 时间桶切换
  - 错误态：502 → "报表加载失败：ae down"，除网络失败外控制台 error=0
```
**包体处置**：Recharts 初版进首屏导致 230.60 kB gzip（超预算）。改用 `React.lazy` + `Suspense`（`LazyDimensionChart`）拆独立 chunk 后首屏 116.35 kB，回到 ≤120 kB 预算内。
**口径限制**：维度报表（`dim`）只返回聚合值，无转化/收入。**G7b 已于 2026-11-04 补齐**：`/api/report/over?bucket=hour|day` 用 `toStartOfInterval` 返回全局时间桶序列，Trends 已是真实时间序列；转化/收入待后端 G7。✅

### FE2b · G7b 时间桶（后端 + Trends 接入）— ✅ 已完成 2026-11-04
**后端**：`timeSeriesReportQuery(since, bucket)`（`src/lib/report.ts`）；`/api/report/over?bucket=hour|day`（dim 可省略、不参与分组），bucket 白名单校验 400，缓存键含 bucket。
**前端**：`fetchTimeSeriesReport`、`TimeSeriesChart`（懒加载 Recharts；2026-11-12 已移除，统一由 `DashboardChart` 承担）、Trends 范围×时间桶选择，URL 状态可回放。
**实测**
```text
npm run typecheck → exit 0
npm test          → 42 passed（新增 3 条：SQL 模板/非法 bucket/序列+缓存键）
npm run build     → exit 0（entry gzip 116.67 kB；CartesianChart 共享 chunk 109.16 kB）
npm run test:e2e  → 27 passed
线上 SQL 实测（Analytics SQL API，同方言）：
  SELECT toStartOfInterval(timestamp, INTERVAL '1' HOUR) ... → data [{bucket:"2026-11-03 17:00:00", clicks:621, uniques:7}]
```
**依据**：官方 SQL 函数参考 `toStartOfInterval(timestamp, interval[, timezone])`（developers.cloudflare.com/analytics/sql-api/sql-reference/functions）。

### FE2c · G7 汇总（点击 + 转化/收入）— ✅ 已完成 2026-11-04
**后端**：`/api/stats/summary[?since_iso=]`（`src/routes/stats.ts`）：AE 加权点击 + D1 `conversions` 的 approved 转化/收入，返回 `clicks/uniques/conversions/rejected/revenue/payout/conversionRate`；任一后端失败 502。
**前端**：Dashboard 新增 Conversions / Revenue 两张 KPI 卡（6 卡网格），汇总失败单独降级提示，不影响维度报表。
**实测**
```text
npm run typecheck → exit 0
npm test          → 46 passed（新增 stats.test.ts 4 条：合并口径/除零/两种 502）
npm run build     → exit 0；check:bundle PASS（entry gzip 113.83 kB）
npm run test:e2e  → 33 passed（Dashboard 断言 kpi-conversions=5、kpi-revenue=$12.50）
```
**口径**：收入只计 `status='approved'`；`rejected` 单列不计收入。转化/收入来自 D1（点击只进 AE，职责不变）。

### FE3 · Click log 明细（P1，需 G6）— ✅ 完成 2026-11-04
**任务**：后端 `/api/admin/clicks`（AE 明细、时间下界、分页、字段白名单）；前端明细网格 + 列显隐/排序/过滤 + 导出 CSV（前端生成）。
**验收**：`click-log.spec.ts`：分页前后不重不漏、过滤生效、列开关持久化（localStorage）、导出列与表头一致。
**交付**：
- 后端 `src/lib/clicks.ts` + `src/routes/clicks.ts`：13 列白名单（无 IP/PII）、`limit` 1..200、过滤命名参数；复合游标 `(before, before_id)` → `timestamp < $before OR (timestamp = $before AND blob1 < $beforeId)`，`ORDER BY timestamp DESC, blob1 DESC`，同秒并列不漏行。
- 前端 `web/src/pages/ClickLog.tsx` + `web/src/lib/clicks.ts`：`useInfiniteQuery` 游标翻页、按 clickId 去重、Campaign/Offer/国家过滤、13 列显隐（`clicklog.columns.v1`）、表头排序、CSV 导出（列 = 当前可见列）。
- E2E `e2e/click-log.spec.ts` 5 例：分页（含同秒边界）不重不漏、过滤透传、列开关跨 reload 持久化、CSV 表头一致、排序不丢行。
- 冒烟脚本 `ops/scripts/dev/click-detail.mjs`（首/次页不重叠 + 非法 limit 400）。
**实测**：`npm run typecheck` exit 0；`npm test` 8 files / 55 tests passed；`npm run build` exit 0；`check:bundle` PASS（entry gzip 115.84 kB / 120 kB）；`npm run test:e2e` 40 passed。
**当前边界**：`/api/admin/clicks` 已由管理员 JWT 保护。#230 起所有报告与汇总先验签再查内部 KV/AE/D1；HTTP 成功和错误均为 `no-store`。

### FE4 · CRUD 面板 + 鉴权同批（P2，需 G3/G4/G5/G8）— ✅ 完成 2026-11-04
**任务**：7 个实体列表/编辑器；zod schema；JWT 登录、路由守卫、401 跳转；后端 CRUD + `0003_objects.sql` + networks/domains 表。
**验收**：`crud.spec.ts` 建→查→改→删闭环；未登录访问管理路由 → `/login`；错误 JWT → 401。
**交付**：
- 后端：`migrations/0003_objects.sql`（7 表 + CHECK + schema 1.2.0）；`src/lib/entities.ts`（zod + SQL builder）；`src/routes/admin.ts`（`entityRoutes(name)` 工厂：GET 列表/单条、POST 201、PUT 全量替换、DELETE 硬删；400/404/409）；`src/lib/jwt.ts`（HS256 WebCrypto，12h）；`src/lib/auth.ts`（`requireAdmin` 恒定时间）；`src/routes/auth.ts`（login + IP-keyed 限流 + fail-closed 配置检查）。
- 前端：`web/src/lib/auth.ts`（`admin.token`）；`web/src/components/RequireAuth.tsx`；`web/src/pages/Login.tsx`；`web/src/pages/EntityList.tsx` / `EntityEditor.tsx`（配置驱动通用表单，路由级懒加载）；`api.ts` 统一带 Bearer + 401 清除并跳登录。
- 测试：`src/lib/jwt.test.ts`、`src/routes/auth.test.ts`、`src/routes/admin.test.ts`（node:sqlite 真跑 0000–0003 migration，7 对象 CRUD + 409 + 400 + 401）；`e2e/auth.spec.ts`（4 例：守卫/登录成功/失败/退出）、`e2e/crud.spec.ts`（offers 建查改删 + 409 展示），共 6 个 E2E。
- 冒烟脚本：`ops/scripts/dev/admin-auth.mjs`、`admin-crud.mjs`（远程部署后跑，经代理）。
**实测**：`npm test` 13 files / 89 tests passed；`npm run typecheck` exit 0；`npm run build` exit 0；`check:bundle` PASS（entry gzip 117.70 kB / 120 kB；EntityList 0.98 kB、EntityEditor 2.19 kB 懒加载）；`npm run test:e2e` 47 passed（含 auth 4 + crud 2）。
**已知项**：
- E2E 的 CRUD 闭环用 stateful mock 覆盖 offers 一个实体（前端表单引擎 7 实体共用同一套代码）；**7 实体的真 SQL 闭环由 `admin.test.ts` 对真实 SQLite 全量覆盖**，远程真库由 `admin-crud.mjs` 冒烟。
- `/api/admin/auth/me` 已于 **M4.1** 补齐（设置页会话自检：服务端验签返回 sub/iat/exp）。
- 生产密钥（`ADMIN_USERNAME/PASSWORD/JWT_SECRET`）须 `wrangler secret put`，JWT secret ≥32 字节；本地 `.dev.vars` 值不入库。

### FE5 · 硬化与全量回归（P2）— 🟡 部分完成 2026-11-04
**已完成**
- F05 包体门禁：`ops/scripts/dev/check-bundle.mjs` + `npm run check:bundle`，entry JS gzip 阈值 120 kB；已接入 `npm run deploy` 与 `ops/run.mjs` 的 staging/prod 构建后步骤（超限即中止）。
- F06 可访问性：`@axe-core/playwright` + `e2e/a11y.spec.ts`，扫描 `/`、`/reports/trends`、`/reports/create`、`/offers`、`/settings`、`/login`，阻断 critical。
- 懒加载：Recharts 图表 chunk 已拆（CartesianChart 106.42 kB gzip 独立 chunk）。
- E2E 稳定性：preview 的 Analytics 远端连接需代理，`playwright.config.ts` webServer 显式注入 `HTTPS_PROXY/HTTP_PROXY`（默认 `127.0.0.1:7897`），修复离线启动挂起。
- 键盘导航：`e2e/keyboard.spec.ts` 验证 Tab 可达侧栏、Enter 激活跳转。
- 控制台 warning：冒烟页采集 warning 并断言为空（实测 0）。
**实测**
```text
npm run typecheck   → exit 0
npm run check:bundle→ PASS（entry gzip 113.75 kB / limit 120 kB）
npx playwright test e2e/a11y.spec.ts → 6 passed
npm run test:e2e    → 33 passed (17.2s)；加键盘/告警审计后 34 passed
```
**已知项**：Wrangler 提示 `Analytics SQL bindings always access remote resources`（信息级）；设 `remote:true` 会导致 preview 强制远端连接并挂起，已撤销并记录。
**剩余**：错误上报（console 兜底产品化）。

### PERF1 · 性能与成本优化（SSR 规划 + 索引 + 分层缓存）— 🟡 已实现待总回归 2026-11-04
**交付**
- 路由懒加载：Dashboard/Trends/CreateReport/ClickLog 改 `lazy`；首屏 entry gzip **113.50 kB**（FE4 117.70 kB）。
- `public/_headers`：`/assets/*` → `public, max-age=31556952, immutable`；HTML 保持 `max-age=0, must-revalidate`。
- TanStack Query `staleTime: 60_000`，减少报表重复查询。
- 时间窗稳定化：`sinceFromHours` 按 5 分钟向下取整，同一窗口内 URL/Query 键一致，浏览器缓存与后端 KV 才能命中。
- 路由 lazy 首屏补 `hydrateFallbackElement`，控制台 warning 保持 0。
- 分层缓存：`src/lib/cache.ts`（L1 浏览器 / L2 边缘 / L3 KV / L4 AE·D1）；报表 30/60/120s、汇总 15/30/60s、offer 配置 1h + CRUD 写穿；实时/鉴权/点击/postback 全部 `no-store`。
- SSR：不迁移，交付触发门与 5-PR 路径（见 `docs/perf-ssr-plan.md` §5）。
**验收**：`npm run check:bundle` PASS；`src/lib/indexes.test.ts` 11/11；缓存头见 `docs/perf-ssr-plan.md` §7 P7–P9。

### M4.1 · 转化明细 + 设置页（数据面读侧）— ✅ 完成 2026-11-04
**交付**
- `/reports/conversions`：`web/src/pages/ConversionLog.tsx` + `web/src/lib/conversions.ts`；12 列（可显隐并持久化到 `conversionlog.columns.v1`）、时间范围、campaign/offer/status/conversionId 筛选、`useInfiniteQuery` 复合游标加载更多、CSV（RFC 4180 + 公式注入防护，复用 `web/src/lib/csv.ts`）。
- `/settings`：`web/src/pages/Settings.tsx` + `web/src/lib/session.ts`；展示健康/环境/schema/会话 sub·exp，并明确标注「边缘缓存/SSR 未启用」。
- 路由：`/reports/conversions` 与 `/settings` 均为路由级 lazy；导航「报表」组加入 Conversion log。
**实测**：`npm run typecheck` exit 0；`npm test` 16 files / 125 tests；`npm run build` exit 0；`check:bundle` PASS（entry gzip **113.44 kB** / 120 kB，门禁口径）；`npm run test:e2e` **52 passed**（含 conversion-log 3 例、a11y 8 页）。
**已知项**：E2E fixture 必须逐字段匹配 API 行契约；首轮缺 `payout` 导致整页错误边界，已修正 fixture（不是产品代码问题）。

---

## 8. 验收与度量

| # | 能力/指标 | 脚本/命令 | 测量方法 | 阈值 |
|---|---|---|---|---|
| T08 | CRUD 闭环（7 实体） | `src/routes/admin.test.ts`（真 SQLite）+ `e2e/crud.spec.ts`（UI 闭环，offers）+ `admin-crud.mjs`（远程） | 后端建查改删再查 404 全实体；UI 建查改删全 pass | 全 pass |
| F01 | 路由/刷新 | `npx vite preview` + Playwright | 直访深链刷新 | 200 + 正确页面 |
| F02 | 报表口径 | `reports.spec.ts` + 后端现有 `ae-report.mjs` | UI 值 vs API 值 | 完全一致（格式化误差除外） |
| F03 | 控制台质量 | Playwright `page.on('console')` | 收集 error/warning | **error=0**；warning 逐条处置 |
| F04 | 构建健康 | `npm run build` / `npx tsc --noEmit` / `npm test` | 退出码 | 全 0 |
| F05 | 首屏包体 | `npm run check:bundle`（`ops/scripts/dev/check-bundle.mjs`） | entry `index-*.js` gzip | **≤120 kB gzip**（FE0 92.25 → FE1 113.52 → FE2 116.35 → FE3 115.84 → FE4 117.70 → PERF1 113.50 → M4.1 113.44 kB） |
| F06 | 可访问性 | `npx playwright test e2e/a11y.spec.ts`（axe） | 扫描关键页 | **无 critical**（8 页实测 0） |

> KPI 字典只引用本表与 `benchmark-targets.md`（若后续建立）；不另造指标。
> M6.4 实测 entry gzip **119.99 kB / 120 kB（余量 10 B）**：Branding 壳层增强 + F7 #7 Archive 壳层接线仍在硬门禁内（Archive 页 lazy 1.99 kB），**不上调阈值**（PA-9 要求调整须书面批准）。后续任何新增首屏代码必须先做路由级 lazy 或移出首屏，把余量恢复到 ≥1 kB 再继续。

---

## 9. 风险与红线

| 风险 | 影响 | 缓解 |
|---|---|---|
| Vite 插件与现有 `wrangler dev`/`ops/run.mjs` 冲突 | 部署链路断 | FE0 先小步验证；保留回退到 `assets/` 静态目录的路径 |
| Vite 插件版本要求（≥1.7）与现有 Wrangler 4.157 组合 | 构建/开发行为差异 | FE0 安装后跑 build/preview 验证；不满足则回退双进程方案 |
| 包体膨胀（表格+图表） | 首屏慢 | 路由级懒加载；表格/图表按需；F05 预算 |
| AE 明细查询成本/延迟 | Click log 卡顿 | 强制时间下界 + 分页 + 列白名单；后端限流 |
| 管理接口在鉴权前暴露 | 数据被改 | **写侧 CRUD 与 JWT 同批**；只读接口明确标注临时风险 |
| 前端状态与后端 DTO 漂移 | 运行时报错 | `shared/dto.ts` 单一事实源 + zod 边界校验 |
| 复刻 Keitaro 的 `?s=` 状态导致不可调试 | 维护差 | 用显式 search params，拒绝不透明序列化 |

**红线（违反即停）：** 不写 secret/真 token 到前端或仓库；不裸 `wrangler deploy`；不手改 `@generated`；不把 AE 聚合在前端重算。管理写接口已由 JWT 守卫（FE4），不得回退为公开。

---

## 10. 与现有里程碑的关系

- 本计划补的是 **90-PLAN M3 的 SPA 缺口**，不改 M3 已交付的后端读链路。
- FE0–FE4 可与 M4 剩余项（成本同步 cron、R2 归档、Queues 后处理）并行，互不阻塞。
- FE4 与「鉴权最后」拍板绑定：**JWT + CRUD + 对象表一起做**，是 M3 的收尾里程碑（✅ 2026-11-04）。
- 完成后，M3 的验收项 T08（CRUD 闭环）与前端 KPI（控制台 error=0）才算闭环。

---

## 11. 下一步

**FE5 收尾 · 错误上报产品化** —— 将 `window.onerror`/`unhandledrejection`/React error boundary 收敛为统一上报通道（暂 log 到 Worker 端 `/api/health` 旁路或 AE），并纳入 E2E 断言。随后转入 **M4 剩余数据面**（Queues 后处理、D1 rollup、成本同步 cron、R2 归档）。

**下一步 · FE4（鉴权最后）**：JWT + 7 实体 CRUD + `0002_objects.sql` 同批交付（T08 闭环），并给 `/api/admin/clicks` 加 JWT + rate-limit。
FE3 后 entry gzip 115.84 kB（预算 120 kB）；明细页未引入新图表依赖，无需再拆 chunk。
