# M4.1：转化闭环（归因背填 + Conversion Log + 会话自检）

> 状态：**已交付（2026-11-04）**，本地全量回归 + staging 云端闭环均通过（见 §3.1 / §3.2）。前置 = PERF1 commit `fb93434`（on main）。
> 用户指令（2026-11-04）：继续自我迭代，完成一个里程碑并回归验证；**SSR 与进一步缓存实施延后到后端+前端+鉴权全部完成并通过验证之后**。
> 本里程碑只做「转化数据面读侧闭环 + 会话自检」，不碰 SSR / Tiered Cache / Workers Caching。

---

## 1. 需求澄清（结合子）

| 问题 | 结论 |
|---|---|
| 为什么现在提？ | postback 已真写 `conversions`（M4a），但 `conversion_attribution` 从未背填 → `/api/attribution` 的 `conversion` 恒为 `null`；前端没有 Conversion Log；`/settings` 仍是占位；`/api/admin/auth/me` 未实现，会话无法自检。转化链路「写得进、读不出」，是 M4 数据面最明确的缺口。 |
| 最终目的（显性） | 让一次 postback 之后，归因可查、转化可列、会话可核对。 |
| 最终目的（隐含） | ① 为后续 Queues 后处理提供可复用的写/读函数；② 让报表收入口径可下钻到明细；③ 在不引入云资源的前提下把 M4 数据面读侧做完。 |
| 命中职能面 | 技术轴：后端（D1 写/读、游标分页）+ 前端（明细表/筛选/CSV）；业务轴：投流归因（click↔conversion 关联、收入/状态）。 |
| 不做什么 | Queues 消费者、D1 rollup cron、成本同步 cron、R2 归档、WAF、SSR、Tiered Cache（均留后续子里程碑）。 |

### 1.1 自问自答（第 1 轮）

**Q1：归因背填应该同步还是走 Queues？**
A：当前 postback 已同步写 D1；归因表与 conversions 同库同事务域。同步写能让「回传 200 后立刻可查」，且无需新建云资源。Queues 适合削峰与重试，可在 M4.2 把同一 `writeConversion` 逻辑搬进 consumer，不改变契约。本里程碑先同步、失败不阻断主写。

**Q2：重复 postback 要不要重写归因？**
A：要。`conversion_id` 幂等保证不重复计数；归因 upsert 以 `click_id` 为主键，重复回传可补齐此前失败的归因写入，代价是 `updated_at` 刷新。语义为「归因是派生读模型，可重建」。维度以首写为准（与 conversions 的 DO NOTHING 对齐），避免重复回传把两表 campaign/offer 写成不一致；flow/landing/source 缺失时不抹掉已有值。

**Q3：Conversion Log 用 offset 还是游标？**
A：游标。排序键 `(created_at DESC, id DESC)`，`id` 是自增主键，天然唯一；同一毫秒多行也不会漏。offset 在并发写入时会漂移，和 Click log 的既有口径不一致。

**Q4：会不会把未鉴权端点再暴露一次？**
A：不会。`/api/admin/conversions` 挂在 `/api/admin/*` 既有 `requireAdmin` 之后；测试覆盖无 token 401。响应继承 `no-store`。

### 1.2 自问自答（第 2 轮）

**Q5：为什么加 `/api/admin/auth/me`，而不是前端解 token？**
A：前端解 token 只能看 `exp`，无法确认签名仍有效；`/me` 走服务端验签，能让设置页展示「服务端认可的会话」。中间件已先验一次，路由内再验一次成本可忽略（无网络往返）。

**Q6：设置页放什么，避免为了填坑而填坑？**
A：只放可验证事实：健康探针（status/db schema）、当前环境（Worker 返回 `ENVIRONMENT`）、会话主体与过期时间、以及「SSR/边缘缓存未启用」的明确状态，避免把规划写成已生效。

**Q7：Conversion Log 需要新索引吗？**
A：暂不新增。`0004` 已有 `conversions(created_at, status, revenue, payout)` 覆盖索引与 `(campaign_id, created_at DESC)`；本查询按 `created_at` 范围 + 游标排序，命中覆盖索引。offer/status 过滤在日期范围内回表，转化量级远低于点击，可接受。若实测慢再立 migration。

**Q8：风险与回滚？**
A：归因写失败只记 `attribution:"failed"`，不回滚 conversions；Conversion Log 纯读；`/me` 纯读；前端新增懒加载路由。回滚 = revert 本提交，无数据迁移、无远程资源变更。

---

## 2. 交付物

### 2.1 后端

1. `src/lib/conversions.ts`
   - 抽出 `conversionInsertStatement` / `attributionUpsertStatement`。
   - 新增 `writeConversion(db, rec)`：先幂等写 conversions，再 upsert `conversion_attribution`；归因失败不阻断主写，返回 `attribution: "updated" | "skipped" | "failed"`。
   - `insertConversion` 保持兼容（既有调用/测试）。
2. `src/routes/postback.ts`
   - 改用 `writeConversion`；响应 `meta` 增加 `attribution`。
3. `src/lib/conversion-log.ts`（新）
   - `conversionLogQuery(filters)`：参数化 WHERE + 复合游标 + `LIMIT n+1`；LEFT JOIN 归因表给 `attributed` 标记。
4. `src/routes/conversions.ts`（新）
   - `GET /api/admin/conversions?since_iso=&before=&before_id=&campaign_id=&offer_id=&status=&conversion_id=&limit=`
   - 校验：ISO / 长度 / status 白名单 / limit 1..200 / before_id 正整数；错误 400，D1 失败 502。
5. `src/routes/auth.ts`
   - `GET /api/admin/auth/me` → `{ok, sub, iat, exp}`；无/坏 token 由守卫或路由返回 401。
6. `src/routes/health.ts`
   - 响应增加 `environment`（仅环境名，非 secret）。

### 2.2 前端

7. `web/src/lib/conversions.ts`（新）：类型、`fetchConversions`、列定义、CSV、列显隐持久化。
8. `web/src/pages/ConversionLog.tsx`（新）：时间范围 / campaign / offer / status / conversionId 筛选、加载更多、CSV、空/错/载三态。
9. `web/src/lib/session.ts`（新）：`fetchMe()` → `GET /api/admin/auth/me`。
10. `web/src/pages/Settings.tsx`（新）：健康探针、环境、schema、会话主体/过期、缓存/SSR 状态说明。
11. `web/src/router.tsx` / `web/src/components/AppShell.tsx`：新增 `/reports/conversions` 懒加载路由与导航；`/settings` 改为真实页。

### 2.3 测试

12. `src/routes/postback.test.ts`：归因背填、重复回传、归因失败不影响主写、响应字段。
13. `src/routes/conversions.test.ts`（新）：真实 SQLite 全链路（写→读）、游标不重不漏、过滤、400/401/502、`no-store`。
14. `src/routes/auth.test.ts`：`/me` 无 token 401、有效 token 200。
15. `e2e/conversion-log.spec.ts`（新）：分页、筛选、CSV、控制台 error=0。
16. `e2e/a11y.spec.ts`：加入 `/reports/conversions` 与 `/settings`（settings 已在列）。
17. 本里程碑无新 migration：测试适配器复用既有 `0000–0004`，未新增 `batch()` 等能力。

---

## 3. 验收与度量

| # | 指标 | 脚本/命令 | 阈值 |
|---|---|---|---|
| M4.1-1 | 归因背填 | `npx vitest run src/routes/postback.test.ts` | 新回传后 `conversion_attribution` 有行；重复回传不重复计数 |
| M4.1-2 | 转化游标 | `npx vitest run src/routes/conversions.test.ts` | 同毫秒多行不重不漏；`next_before(_id)` 正确 |
| M4.1-3 | 鉴权 | 同上 + `src/routes/auth.test.ts` | 无 token 401；`/me` 返回 sub/exp |
| M4.1-4 | UI 闭环 | `npx playwright test e2e/conversion-log.spec.ts` | 分页/筛选/CSV pass；console error=0 |
| M4.1-5 | 可访问性 | `npx playwright test e2e/a11y.spec.ts` | 新增页无 critical |
| M4.1-6 | 构建 | `npm run typecheck` / `npm run build` / `npm run check:bundle` | exit 0；entry ≤120 kB |
| M4.1-7 | 全量回归 | `npm test` / `npm run test:e2e` | 全绿，测试数不减少 |

### 3.1 实测证据（2026-11-04）

```text
npm run typecheck        → exit 0
npm test                 → 16 files / 125 tests passed（exit 0）
npm run build            → exit 0（ConversionLog chunk 8.07 kB / gzip 2.82 kB）
npm run check:bundle     → exit 0，PASS（entry gzip 113.44 kB / limit 120 kB；门禁口径）
npx playwright test e2e/conversion-log.spec.ts → 3 passed
npm run test:e2e         → 52 passed（exit 0）
```

### 3.2 staging 云端实测（2026-11-04）

远程 D1 已 apply 0000–0004（schema `1.3.0`），`node ops/run.mjs deploy staging` exit 0（Version `89cdc951-aada-412f-bc81-8c12bf9aaf88`）。

```text
/ api/health            → 200 {environment:"staging", db:"1.3.0"}
/admin/auth/login       → 200；坏口令/anon/forged → 401；带 token → 200
/api/admin/auth/me      → 200 {sub:"admin", iat, exp}，cache-control: no-store
/api/admin/conversions  → 匿名 401；带 token 200、no-store、真实 rows=5（新行 attributed=true）
pb-real-write.mjs       → 有效 200 inserted=true；重复 inserted=false changes=0；rejected 归一
attribution-e2e-cloud   → /c 302 → postback attribution:updated → /api/attribution matched=true，conversion 字段与 token 一致
```

- 云端端到端暴露并修掉一个既有读路径缺陷：`readConversionAttribution` 的 `sqlite_master` 探测用 `SELECT 1` 却读 `{c}`，且查询漏 `.bind(clickId)` → `/api/attribution` 的 `conversion` 永远 `null`。已改为 `SELECT COUNT(*) AS c` + `.bind(clickId)`，并新增真实 SQLite 用例（mock 的 `{c:1}` 曾掩盖此问题）。
- 新增 `ops/scripts/dev/attribution-e2e-cloud.mjs` 作为可重复验收脚本（E1 302 / E2 背填 / E3 回查）。
- prod（`p.isuyee.com`，版本 `5362b18e`）复跑同一脚本 PASS；生产只读验收 `prod-verify.mjs` 8/8、点击 p100=107 ms，详见 `docs/m3-plan.md` §2.2。e2e 测试行已从远程 D1 清理（计数归 0）。

---

## 4. 风险与红线

| 风险 | 缓解 |
|---|---|
| 归因写失败导致转化「不可归因」 | 不回滚主写；响应标记 `failed`；重复回传可重建；后续 Queues 重试 |
| 游标用 `id` 与 `created_at` 组合 | `ORDER BY created_at DESC, id DESC` 与 WHERE 条件完全对应；测试覆盖同毫秒 |
| 新端点未鉴权 | 挂 `/api/admin/*` 守卫；测试显式 401 |
| 设置页泄露敏感信息 | 只展示环境名/健康/schema/会话 sub/exp；不回显 secret/token 原文 |
| 前端新页撑大首屏 | 路由级 lazy；`check:bundle` 门禁 |
| 把「缓存/SSR」写成已启用 | 设置页明确「边缘缓存/SSR 未启用」，与 PERF1 文档一致 |

---

## 5. 迭代日志（执行后回填）

### 轮次 1：后端写侧 + 读侧
- `src/lib/conversions.ts`：拆 `conversionInsertStatement` / `attributionUpsertStatement`，新增 `writeConversion`（先幂等写 conversions，再 upsert 归因；归因失败只标记 `failed`，不回滚主写）。
- `src/routes/postback.ts` 改用 `writeConversion`，响应 `meta.attribution` 暴露结果。
- 新增 `src/lib/conversion-log.ts` + `src/routes/conversions.ts`：复合游标 `(created_at DESC, id DESC)`、`LIMIT n+1`、LEFT JOIN 归因给 `attributed`；参数校验 400、D1 失败 502、继承 `no-store`。
- `src/routes/auth.ts` 加 `GET /me`；`src/routes/health.ts` 加 `environment`。
- 测试：`postback.test.ts`（归因背填/失败不阻断）、`conversions.test.ts`（真实 SQLite 写→读、同毫秒游标、过滤、400/401/502）、`auth.test.ts`（`/me`）。
- 结果：`npm test` 16 files / 122 tests passed；typecheck exit 0。

### 轮次 2：前端明细 + 设置页
- 新增 `web/src/lib/conversions.ts`（类型、`fetchConversions`、12 列定义、CSV、列显隐持久化）与 `web/src/pages/ConversionLog.tsx`（时间范围/筛选/加载更多/CSV/三态）。
- 新增 `web/src/lib/session.ts` + `web/src/pages/Settings.tsx`（健康、环境、DB schema、会话 sub/exp、明确标注「边缘缓存/SSR 未启用」）。
- `router.tsx` 加 `/reports/conversions` 与 `/settings` 懒加载路由；`AppShell` 报表组加 Conversion log 导航。
- `e2e/conversion-log.spec.ts`（分页/筛选/CSV）、`shell.spec.ts`、`a11y.spec.ts` 纳入新页。
- 结果：`npm run build` exit 0；`check:bundle` PASS（entry gzip 116.35 kB / limit 120 kB）。

### 轮次 3：全量回归与复核
- 首轮受影响 E2E：31 passed / 3 failed，错误为 `Cannot read properties of undefined (reading 'toFixed')`（ConversionLog 渲染）。
- 根因：E2E fixture 只给了 `revenue`，缺 `payout`/`statusRaw` 等真实行字段；列定义按 API 契约读取 `payout.toFixed(2)` → 整页落入错误边界。**不是产品代码缺陷**（真实 API 行由 `mapConversionRows` 统一转 number）。
- 修复：fixture 改为逐字段匹配 `GET /api/admin/conversions` 行契约（含 `payout`/`statusRaw`/`flowId`/`landingId`/`sourceId`），并用 `row()` 工厂消除重复。
- 复核：`npx playwright test e2e/conversion-log.spec.ts` → 3 passed；`npm run test:e2e` → 52 passed。
- 独立 review-gate（干净上下文的 fork 子代理，只读）→ `VERDICT: APPROVED`，27/30。非阻断项处置：
  - 归因维度改「首写为准」（`COALESCE(conversion_attribution.campaign_id, excluded.campaign_id)`），与 conversions `DO NOTHING` 对齐；新增真实 SQLite 用例「重复回传不覆盖首写维度」。
  - 新增用例「归因写失败后重复回传可重建归因」，为文档声明补直接证据。
  - gzip 数统一引用门禁口径（113.44 kB，KiB），不再混用 Vite 十进制 kB（116.35）。
- 最终回归：`npm test` 16 files / **124 tests passed**；`npm run typecheck` exit 0；`npm run build` exit 0；`check:bundle` PASS；`npm run test:e2e` 52 passed。

### 轮次 4：云端闭环（M4.2）
- 远程 D1 apply 0003/0004；补配 `ADMIN_*` 三个 secret（仅 staging）；`ops/run.mjs deploy staging` 两轮部署，末版 `89cdc951`。
- 云端验证：health `/env=staging/db=1.3.0`、admin auth 全分支、`/me`、`/conversions`（匿名 401 + 带 token 200 `no-store`）、postback 幂等、点击 302。
- 发现并修复 `readConversionAttribution` 双缺陷（探测列名错 + 漏 bind）——本地 mock 测试掩盖，云端 `attribution-e2e-cloud.mjs` 才暴露；补真实 SQLite 回归用例后 `npm test` 16 files / **125 tests passed**，重新部署并复跑通过。
