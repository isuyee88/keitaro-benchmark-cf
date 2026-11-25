# 管理端列表读延迟优化设计（2026-11-24）

状态：待批准（未实施）
范围：`p.isuyee.com` 管理端实体列表 GET（重点 `/api/admin/offers`）
作者：Claude + isuyee

## 1. 问题与实测

用户反馈 `GET /api/admin/offers?limit=250&offset=0&include_capacity=1&sort=created_at&order=desc` 约 1s。
DevTools：排队 1.18ms / 连接 1.50ms（复用）/ 等待服务器响应 1.00s / 内容下载 270ms。

实测（2026-11-24，prod，Edge 已登录 `admin.token`，`tmp/measure-servertiming.mjs`）：

| 请求 | total p50 | Worker 处理 p50（`Server-Timing`） | 说明 |
|---|---:|---:|---|
| `/api/health`（1 次 D1 读） | 675ms | **156ms** | 单次 D1 主库往返 |
| `offers?limit=1`（无容量） | 544ms | **317ms** | 列表 + COUNT，两次主库读 |
| `offers?limit=1&include_capacity=1` | 558ms | **332ms** | 容量批读走副本，仅 +15ms |
| `offers?limit=250&include_capacity=1` | 607ms | **355ms** | 121→250 行只 +38ms |

数据侧（`wrangler d1 execute --remote`）：`offers` 123 行、`conversions` 40 行；计数 SQL `sql_duration_ms=1.6ms`。
`read_replication.mode=auto`，D1 主库 `running_in_region=WNAM`。

结论：
- 慢的不是 SQL 和数据量，而是 **两次串行的 D1 主库往返（≈320ms）**。
- 容量读已走副本（`hotPathSession`），几乎免费。
- 剩余大头是到边缘 PoP 的网络 RTT 与 112KB 响应下载，属客户端/网络侧，服务端缓存消不掉。
- 前端 TanStack Query 全局 `staleTime=60_000`（`web/src/lib/query.ts`），60s 内切页已不重复请求；慢发生在首次加载、F5、写后失效。

## 2. 目标与非目标

### 目标

- G1 管理端实体列表的 Worker 处理时间 p50 从 **355ms 降到 ≤100ms**（`Server-Timing` 口径）。
- G2 写操作后的首次列表读取必须能看到自己的写入（不引入"刚建完看不到"）。
- G3 查询计划保持索引扫描，不引入全表扫描/临时排序。
- G4 不新增依赖、不新增 KV 写、不改 HTTP 缓存策略（管理端继续 `no-store`）。

### 非目标

- 不做服务端 KV/HTTP 响应缓存（`docs/perf-ssr-plan.md` Q12 已否决 Cache API；管理数据 `no-store` 不放开）。
- 不做前端持久化缓存（localStorage/IndexedDB）。
- 不改点击交付路径、容量计算语义、分页/排序/过滤参数契约。
- 不做响应列投影瘦身（112KB → 更小）——列表/导出/内联编辑共享行数据，需单独核；另立条目。

## 3. 方案

### 3.1 列表 + COUNT 合并为一次往返

`src/routes/admin.ts` 列表处理里，`listEntityPaged` 与 `countEntityFiltered` 已各自返回 `EntityQuery`。
改为一次 D1 batch：

```ts
const db = fresh ? c.env.DB : adminReadSession(c.env.DB);
const [listRes, countRes] = await db.batch([
  db.prepare(q.sql).bind(...q.params),
  db.prepare(cq.sql).bind(...cq.params),
]);
```

- 一次网络往返，两条语句各自保留最优计划（`idx_offers_created_int` 索引扫描）。
- 否掉 `COUNT(*) OVER ()` 方案：实测执行计划变成 `SCAN offers` + `USE TEMP B-TREE FOR ORDER BY`。

### 3.2 列表读走 D1 副本

- 复用 `src/lib/hot-path-session.ts` 的会话模式，新增 `adminReadSession(db)`：
  `withSession("first-unconstrained")`，与容量读同源。
- 复制延迟由 `fresh` 兜底（3.3）。
- 回滚开关：环境变量 `ADMIN_READ_MODE=primary`（与既有 `CLICK_READ_MODE` 同构），一键回退强一致主库。

### 3.3 写后读主库（`fresh=1`）

- 服务端：列表 GET 接受 `fresh=0|1`（其他值 400）。`fresh=1` 时用 `c.env.DB`（主库）。
- 前端：`web/src/lib/api.ts` 在任意成功的管理端非 GET 请求后记一个模块级时间戳
  `markAdminWrite()`；`listEntitiesPage` 在时间戳后 **15s** 内自动带 `fresh=1`。
- 语义边界：只保证"本标签页写后 15s 内的列表读看到自己的写入"；其他标签页最多容忍副本延迟（典型亚秒级），与 60s 新鲜度容忍一致。

### 3.4 容量读保持现状

`readOfferCapacities` 已走副本，实测 +15ms，不动。

## 4. 备选方案与取舍

| 方案 | 结论 | 理由 |
|---|---|---|
| A. 客户端 staleTime | **不需要** | 全局已 60s；此项已具备 |
| B. 列表走副本 + list/count 合并 | **采纳** | 实测可省 ~300ms；官方推荐 Sessions API；有 `fresh` 与 `ADMIN_READ_MODE` 两道兜底 |
| C. KV 响应缓存 | 否决 | 每个 filter/sort/page 组合一个 key + 版本失效；与 `no-store` 教义冲突；B 已能拿到同等收益 |
| D. `COUNT(*) OVER ()` | 否决 | 执行计划退化（全表扫描 + 临时排序），违反本仓查询计划门禁 |
| E. 响应瘦身 | 暂缓 | 收益在下载侧（~270ms 的一部分），但影响导出/编辑取数，单独评估 |

## 5. 影响面

- `src/routes/admin.ts`：列表 GET 读取路径 + `fresh` 参数校验。
- `src/lib/hot-path-session.ts`：新增 `adminReadSession`（不改点击路径行为）。
- `web/src/lib/api.ts`：写后时间戳。
- `web/src/lib/entities.ts`：`listEntitiesPage` 增加 `fresh`。
- `src/types.ts`：`ADMIN_READ_MODE?: string`。
- 文档：`docs/perf-ssr-plan.md` §6.1 增一行"管理端列表读副本（非 HTTP 缓存）"，说明与 `no-store` 不冲突。

不改：`entityRoutes` 的 `GET /:id`、写路径、归档、导出、capacity 契约。

## 6. 验收与度量（§12）

### KPI

| 指标 | 基线 | 目标 | 口径 |
|---|---:|---:|---|
| offers 列表 Worker 处理 p50 | 355ms | **≤100ms** | 响应头 `Server-Timing: total;dur=` |
| 同请求端到端 p50（中国→边缘） | ~600–1000ms | 不设硬阈值（受 RTT/下载主导） | 记录即可 |
| 写后首次列表可见性 | — | 100% 看到写入 | 手工 + e2e |

### 测试脚本

- 新增 `ops/scripts/dev/perf-admin-list.mjs`：
  - 从 Edge CDP 读 `admin.token`（同 `ops/scripts/dev/parity/*`），或 `ADMIN_TOKEN` 环境变量；
  - 每个变体取 6 次，输出 `Server-Timing` p50/min/max 与响应字节数；
  - `--threshold-ms <n>` 时 p50 超阈值退出码 1（发布后验收用，不进 CI——需要真实登录态）。
- 单测（`npm test`）：
  - `src/routes/admin.test.ts`：`fresh=2` → 400；写后 `fresh=1` 读到新行；列表 `total` 与批量读取结果一致；offset 超界 `total` 仍正确；非 offers 实体同样走 batch 路径。
  - `src/lib/hot-path-session.test.ts`（新）：`adminReadSession` 有/无 `withSession` 两种环境；`ADMIN_READ_MODE=primary` 回退。
- 门禁命令（全部给出退出码）：
  - `npm run typecheck`
  - `npm test`
  - `npm run lint`

### 测量方法

本地 D1 无副本，延迟只能在远端量：本地只验正确性（`npm run dev:remote`），发布后用 `perf-admin-list.mjs --threshold-ms 100` 对 prod 实测。测量期间不改被测产物（不并发 build）。

## 7. 风险与回滚

| 风险 | 处置 |
|---|---|
| 副本延迟导致写后看不到 | `fresh=1` 15s 窗口；`ADMIN_READ_MODE=primary` 全局回退 |
| `db.batch` 与 session 组合在本地/测试环境不可用 | 单测覆盖无 `withSession` 分支；`hotPathSession` 已原地返回 |
| 服务端 `fresh` 参数被滥用为绕过副本 | 仅影响读路由与延迟，无权限面变化 |
| 回滚 | 单 commit revert；或仅改 `ADMIN_READ_MODE=primary`（无需发版） |

## 8. 遗留

- 响应体瘦身（E）：待单独评估列表/导出/内联编辑的字段依赖。
- 跨标签页写后可见性：如需强保证，改为在写响应返回 D1 bookmark，列表读带 bookmark 建会话（官方推荐模式），需要写路径接入 Sessions API。

## 9. 实施记录（2026-11-24）

实施 commits（基线 `origin/main@815cc4b`）：

| 任务 | commit |
|---|---|
| T1 读模式与会话选择 | `3f7cfa2` |
| T2 列表批量读取 + 副本 + `fresh` | `e464ef4` |
| T3 前端写后新鲜窗口 | `c39ec33` |
| T4 perf 测量脚本 | `7ce5793` |
| T5 文档与门禁 | 本文件随 T5 提交 |

门禁结果（本 worktree，Node v24.22.1）：

- `npm run typecheck` → 退出码 0
- `npm test` → 退出码 0（vitest 292 文件 / 4996 用例 + QA 2 文件 / 16 用例全绿，350.8s + 0.8s）
- 改动文件定向 `eslint` + `prettier --check` → 退出码 0
- `npm run lint`（全仓）→ 退出码 1：基线遗留 9 个 error（`ops/scripts/dev/interaction-cost.mjs` 的 `no-undef` 等），全部位于本分支未改动文件；本次未修基线

发布后实测（`perf-admin-list.mjs --threshold-ms 100`）：待发布后补。