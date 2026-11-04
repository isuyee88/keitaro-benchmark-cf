# PERF1：性能与成本优化 + SSR 规划（2026-11-04）

> 状态：**已交付（2026-11-04，commit `5dc87b1`）**。目标 = 在 FE4 收尾后，先做「可量化、可回滚」的性能/成本优化，并给出 SSR 的可执行规划与决策门。
> 里程碑判据：D1 查询计划全部走索引（无全表扫描/临时排序）+ 首屏 JS 下降 + 静态资源强缓存生效 + 分层缓存 TTL 矩阵落地 + 全量回归通过。
> 红线：不改业务语义；不缓存点击 302 / postback / 鉴权 API；不引入新依赖（SSR 迁移另立里程碑）。

---

## 1. 需求澄清（结合子）

| 问题 | 结论 |
|---|---|
| 为什么现在提？ | FE4 已交付，功能面到达可用状态；继续加功能前先把「每千次请求的 D1 行读 / Worker 请求 / 首屏 JS」压下来，否则 M4 数据面（Queues/成本同步）会把成本基数放大。 |
| 最终目的（显性） | 前端 SSR 规划；后端数据库索引；提高前后端性能、减少成本。 |
| 最终目的（隐含） | ① 后台页面打开更快（尤其移动/弱网）；② D1/AE/Worker 用量可控；③ 架构决策有据可查，避免「为了 SSR 而 SSR」；④ 后续接公开落地页/SEO 时有现成路径。 |
| 命中职能面 | 技术轴：前端（SSR/包体/缓存）、后端（索引/查询计划）、平台基建（Workers 计费/静态资源）。业务轴：投流归因（报表读成本、后台可用性）。 |

### 1.1 自问自答（第 1 轮）

**Q1：SSR 到底解决什么问题？**
A：首屏 HTML 内容更快可见 + SEO。但本平台管理后台所有页面都在 `RequireAuth` 之后，会话 token 存在 `localStorage`，服务端拿不到 → SSR 只能渲染「未登录壳」，不能渲染数据。管理后台也不需要 SEO。→ 全量 SSR 的收益低、成本高。

**Q2：SSR 会增加还是减少成本？**
A：Cloudflare 官方计费：**静态资源请求免费且不限量**；Worker 请求 1,000 万/月含在 $5，超出 $0.30/百万，CPU 3,000 万 ms/月。当前 SPA 只有 `/api/*`、`/c/*` 走 Worker；若所有页面 SSR，每次页面访问都变成 Worker 请求 + CPU。→ **SSR 对当前形态是成本上升项**，除非有公开页面需要 SEO。

**Q3：「前端规划 SSR」的合理落点？**
A：交付一份**可执行规划 + 决策门**，而不是现在硬迁。触发条件（任一）：① 需要公开落地页/SEO；② 移动端 LCP 基线不达标且 SSR 是瓶颈主因；③ 会话改 httpOnly Cookie 后需要服务端渲染首屏。迁移路径 = React Router framework mode + `@cloudflare/vite-plugin` SSR 环境（官方支持）。

**Q4：后端索引会不会反而增加成本？**
A：索引会增加写放大（每次写多写索引行）和存储。本库写量集中在 conversions（低频、幂等），读量集中在列表/汇总。用「覆盖索引」把报表汇总从全表扫描变为仅读索引 → **行读显著下降**，写放大可接受。实体列表索引同样只影响低频管理写。

### 1.2 自问自答（第 2 轮）

**Q5：哪些查询真的需要索引？** 用 `EXPLAIN QUERY PLAN` 实测（不是猜）：
- `SELECT ... FROM conversions WHERE created_at >= ?` → `SCAN conversions`（全表）
- `SELECT * FROM offers ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?` → `SCAN offers` + `USE TEMP B-TREE FOR ORDER BY`
- `WHERE campaign_id = ? ORDER BY created_at DESC` → 命中旧索引但仍有临时排序
- `WHERE click_id = ?`、`WHERE conversion_id = ?` 已命中现有索引。
→ 只需补 3 类：汇总覆盖索引、7 实体列表索引、campaign+created 复合索引。

**Q6：索引列顺序怎么定？**
A：等值条件在前、范围/排序在后。汇总查询 `created_at` 是范围，故 `(created_at, status, revenue, payout)` 让 `status/revenue/payout` 成为覆盖列；campaign 查询 `(campaign_id, created_at DESC)`；列表 `(created_at DESC, id DESC)` 直接匹配 `ORDER BY`，消除临时 B-tree。

**Q7：前端还能怎么降成本？**
A：① 路由级懒加载报表面/实体页，缩小首屏 JS；② 指纹资源 `Cache-Control: immutable`，重复访问不再重新下载；③ 报表 Query `staleTime` 从 30s 提到 60s，减少 AE/D1 重复查询（后台可接受 60s 陈旧）。

**Q8：风险与回滚？**
A：索引 migration 只增不改数据；回滚 = 新增 `0005_drop_indexes.sql`（或删除 0004 后重建远端）。前端懒加载只改 import 边界；缓存头仅影响浏览器缓存。均无数据风险。

### 1.3 自问自答（第 3 轮：分层缓存）

**Q9：「Cloudflare 分层缓存」在本项目具体指哪几层？**
A：四层，从外到内：
1. **L1 浏览器 HTTP 缓存**：`Cache-Control` 决定重复访问是否再发请求（省 Worker 请求，成本收益最大）。
2. **L2 Cloudflare 边缘缓存**：响应 `s-maxage` + 未来启用 Workers Caching / Smart Tiered Cache；多个 PoP 回源前先问上层缓存。
3. **L3 KV 应用缓存**：`AE_STATS_CACHE` / `DOMAIN_CONFIG_CACHE` / `LANDING_PAGE_CACHE`，合并回源 AE/D1。
4. **L4 AE / D1 源站**：唯一真源，不缓存。

**Q10：哪些数据给长 TTL、哪些短 TTL、哪些不缓存？**
A：按「可容忍陈旧度」分三档，而不是按接口猜：
- **很少更新（长 TTL）**：指纹静态资源（1 年 immutable）、offer 配置（KV 1h，CRUD 写穿立即刷新）、落地页 HTML（KV 10min，预留）。
- **需要及时更新（短 TTL）**：报表聚合（浏览器 30s / 边缘 60s / KV 120s）、汇总卡（15s / 30s / 60s）。
- **实时（不缓存）**：点击 302、postback、登录/鉴权、admin CRUD 与点击明细、归因回查、健康探针。

**Q11：缓存的「立即生效」有多立即？**
A：KV 是最终一致：跨 PoP 的写入传播官方口径最长约 60s。因此 offer 配置写穿后，**最坏情况 = 60s 传播 + 1h TTL 上限**；不能承诺全球瞬时一致。报表本身就是容忍陈旧的聚合，不存在强一致诉求。需要强一致的数据（余额/配额）不应放 KV。

**Q12：为什么不用 Cache API（`caches.default`）？**
A：官方文档：Cache API 不读穿、不合并并发请求、内容不跨数据中心复制，且 `cache.put` 与 Tiered Cache 不兼容；每条请求仍执行 Worker。当前报表已有 KV 合并回源，引入 Cache API 只会多一层不可控缓存。改用「Cache-Control + Workers Caching（待门禁）」路径，边缘缓存可被统一观测与清除。

---

## 2. 行业锚定与对标

- **Cloudflare 官方（已核）**：静态资源请求免费不限量；SSR 请求按 Worker 计费。→ 对「登录后后台」做全量 SSR 与降成本目标冲突。
- **Cloudflare 官方（已核）**：`_headers` 支持对指纹资源设置 `Cache-Control: public, max-age=31556952, immutable`；默认是 `max-age=0, must-revalidate`。
- **Cloudflare 官方（已核）**：React Router v8 + `@cloudflare/vite-plugin` 是官方支持的 SSR 路径（`viteEnvironment: { name: "ssr" }`）。
- **Keitaro/Voluum/RedTrack 后台渲染方式**：未取得可引用的一手证据 → `[未验证]`，不作为决策依据。
- **对标结论**：后台型产品优先「SPA + 强缓存 + 懒加载」；公开页面/SEO 需求出现时再启用 SSR。此结论与 Cloudflare 计费模型一致。

---

## 3. 现状测量（基线，2026-11-04）

| 指标 | 基线 | 方法 |
|---|---|---|
| 首屏 entry JS | 117.70 kB gzip | `npm run check:bundle` |
| 已拆分 chunk | EntityList 0.98 / EntityEditor 2.19 / 图表 106.42+7.34+5.85 kB gzip | 构建输出 |
| 静态资源缓存 | 默认 `max-age=0, must-revalidate` | 官方默认头（未自定义） |
| conversions 汇总 | `SCAN conversions` | `EXPLAIN QUERY PLAN` |
| 实体列表 | `SCAN <table>` + `TEMP B-TREE` | 同上 |
| campaign 转化列表 | 索引命中 + `TEMP B-TREE` | 同上 |
| API 缓存策略 | 仅 `/over` 与时间桶有 KV 120s；campaign 与 summary 无缓存；响应无显式 `Cache-Control` | 代码审查 + `curl -i` |

---

## 4. 方案对比与决策

| 方案 | 首屏 | 成本 | 复杂度 | 结论 |
|---|---|---|---|---|
| A. 全量 SSR（framework mode） | 最优（数据仍要等客户端 token） | Worker 请求/CPU 上升 | 高（路由/会话/部署重构） | ❌ 当前不采纳 |
| B. 公开页 SSR（login/落地页） | 中（登录页很小） | 小幅上升 | 中 | ⏸ 备选，触发条件后启用 |
| C. SPA + 懒加载 + 强缓存 + 索引 | 明显改善 | **下降**（D1 行读、重复下载） | 低 | ✅ **本里程碑执行** |

**决策**：执行 C；SSR 落规划文档与迁移路径，不进入本轮代码。

---

## 5. SSR 迁移规划（触发后执行）

**触发门（任一）**：公开落地页需要 SEO / 移动端 LCP 连续 2 周不达标且定位为 HTML 交付 / 会话改 httpOnly Cookie。

**迁移步骤（预估 5 个 PR）**：
1. 引入 `@react-router/dev` + `react-router.config.ts`（`ssr: true`），把 `web/src/router.tsx` 迁为 `routes.ts` + `root.tsx` + `entry.server.tsx`。
2. `vite.config.ts` 用 `cloudflare({ viteEnvironment: { name: "ssr" } })` + `reactRouter()`；Worker 入口改为 React Router server entry。
3. 会话从 `localStorage` 迁 httpOnly `Set-Cookie`（SameSite=Lax/Secure），登录守卫改 loader 重定向。
4. 公开页 loader 服务端取数；后台页保持客户端 TanStack Query（避免 SSR 拉高 D1/AE 读）。
5. 灰度：staging 对比 TTFB/LCP/Worker 请求量；成本增幅 >20% 即回滚。

**验收口径**：LCP p75、TTFB p75、Worker 请求数、D1 rows_read 四项前后对比；无数据不宣称收益。

---

## 6. PERF1 范围（本轮）

1. `migrations/0004_indexes.sql`：
   - `conversions(created_at, status, revenue, payout)` 覆盖索引（汇总查询）
   - `conversions(campaign_id, created_at DESC)`（替换被前缀覆盖的旧 `idx_conversions_campaign`）
   - 7 实体表 `(created_at DESC, id DESC)` 列表索引
   - schema_version → `1.3.0`
2. `src/lib/indexes.test.ts`：真实 SQLite 跑 0000–0004，`EXPLAIN QUERY PLAN` 断言 `COVERING INDEX` / 索引排序、无 `TEMP B-TREE`。
3. 前端路由懒加载：Dashboard/Trends/CreateReport/ClickLog 改为 `lazy`；Login/AppShell 保留在入口。
4. `public/_headers`：`/assets/*` 一年 immutable。
5. 报表 Query `staleTime: 60_000`（仅报表/统计，不动实体 CRUD）。
6. `src/lib/cache.ts`：TTL 单一真源 + `publicCache` / `noStore` 助手；`/api/*`、`/c/*` 兜底 `no-store`，公开聚合路由显式覆盖。
7. 报表 KV：`/api/report`（campaign）新增 120s KV 缓存；`/over` 维度/时间桶沿用并接入统一 TTL。
8. 汇总卡 KV：`/api/stats/summary` 新增 60s KV 缓存。
9. offer 配置写穿：`offers` CRUD 成功后同步/删除 `DOMAIN_CONFIG_CACHE`（1h TTL），解决长 TTL 与配置更新的矛盾。
10. 时间窗稳定化：前后端「近 N 小时」起点统一按 5 分钟向下取整（`src/lib/time.ts` / `web/src/lib/report.ts`），否则每次进入页面 `since` 都不同，KV 与浏览器缓存键永远命中不了；显式 `since_iso` 校验 ISO + ≤64 字符，campaign 参数 ≤128 字符。

### 6.1 分层缓存规划（TTL 矩阵）

**层间关系**

```text
浏览器
  │ L1  Cache-Control: max-age（命中则 0 次 Worker 请求）
Cloudflare PoP
  │ L2  s-maxage（Workers Caching 启用后生效；Tiered Cache 汇聚回源）
KV（AE_STATS_CACHE / DOMAIN_CONFIG_CACHE / LANDING_PAGE_CACHE）
  │ L3  expirationTtl（跨 PoP 最终一致，传播上限约 60s）
AE / D1
  │ L4  唯一真源，不缓存
```

**TTL 矩阵**（数值真源：`src/lib/cache.ts` 的 `CACHE_TTL`）

| 数据 | 更新频率 | L1 浏览器 | L2 边缘 | L3 KV | 一致性/失效 | 状态 |
|---|---|---|---|---|---|---|
| `/assets/*` 指纹资源 | 仅发版（文件名变） | `31556952s, immutable` | 静态资源免费自动缓存 | — | 发版换 hash；HTML 保持重验证 | ✅ |
| HTML 壳（`/`、深链） | 发版 | `max-age=0, must-revalidate`（默认） | 跟随默认 | — | 发版立即生效优先于缓存 | ✅ |
| 报表聚合 `/api/report*` | 分钟级 | 30s + SWR 30s | 60s | 120s | 键含 `dim/bucket/since`；仅 TTL | ✅ |
| 汇总卡 `/api/stats/summary` | 秒~分钟级 | 15s + SWR 15s | 30s | 60s | 键含 `since`；仅 TTL | ✅ |
| offer 配置（点击读） | 低频 | —（点击响应 no-store） | — | 3600s | CRUD 写穿 + 删除失效；其余靠 TTL | ✅ |
| 落地页 HTML | 低频 | 跟随页面策略 | — | 600s | 更新时 `delete` 键（预留） | ⏸ 无读取路由 |
| 点击 302 `/c/:token` | 实时 | `no-store` | 禁止 | 仅读 offer 配置 | 不缓存响应 | ✅ |
| postback / 登录 / 鉴权 | 实时 | `no-store` | 禁止 | — | 不缓存 | ✅ |
| admin CRUD / 点击明细 | 实时 | `no-store` | 禁止 | — | 不缓存 | ✅ |
| 归因回查 `/api/attribution` | 实时 | `no-store` | 禁止 | — | 不缓存 | ✅ |
| 健康探针 `/api/health` | 实时 | `no-store` | 禁止 | — | 探针必须反映当下 DB 状态 | ✅ |

> SWR = `stale-while-revalidate`：浏览器可先回陈旧副本并在后台重验证；报表类可接受，实时类不使用。

**三档策略落点**

1. **很少更新 → 长 TTL**：静态指纹 1 年；offer 配置 1h；落地页 10min。长 TTL 的前提是**有失效路径**（offer CRUD 写穿），否则不改长。
2. **需要及时更新 → 短 TTL**：报表 30/60/120s；汇总 15/30/60s。短 TTL 叠加 KV 合并回源，避免高并发穿透到 AE。
3. **实时 → 不缓存**：`no-store` 覆盖所有鉴权/写/点击/回传/探针路径；由 `app.ts` 中间件兜底，新增 `/api/*` 路由默认安全。

**边缘层启用门（未启用，不宣称已生效）**

- 当前 `s-maxage` 已写入响应，但 `wrangler.jsonc` **未开启 Workers Caching**（`cache.enabled`）。原因：静态资源请求免费不限量；开启后若把静态资源纳入 Worker 计费口径，会抵消降成本目标。需先用 staging 实测账单与命中率再决定。
- **Tiered Cache 是 zone 级设置**，`workers.dev` 无 zone。前置条件：M3/M4 绑定自定义域（如 `track.example.com`）。
- 启用步骤（运维，非代码）：
  1. 自定义域绑定并验证 HTTPS/HSTS。
  2. `PATCH /zones/{zone_id}/argo/tiered_caching` `{"value":"on"}`。
  3. `PATCH /zones/{zone_id}/cache/tiered_cache_smart_topology_enable` `{"value":"on"}`。
  4. 观察 7 天：边缘命中率、KV 读次数、AE 查询次数、Worker 请求数、账单。
- 回滚：同 API 置 `off`；或在 dashboard 关闭。关闭后 `s-maxage` 退化为无效头，不影响源站正确性。
- 与 Cache API 的关系：`cache.put` 与 Tiered Cache 不兼容（官方），本方案不使用 Cache API。

**失效与观测**

- offer CRUD → KV 写穿/删除（`src/lib/offer-config.ts`）；KV 故障不回滚 D1，靠 1h TTL 收敛。
- 报表/汇总不做主动 purge：键含时间窗，TTL 到期自然更新；需要强制刷新时改 `since_iso` 或等待 TTL。
- 新增缓存层必须先回答三问：数据可容忍多久陈旧？失效路径是什么？失败时是否回源？答不全不进入矩阵。
- 观测指标：`cf-cache-status`（边缘）、KV `get` 命中率、AE `query` 次数、D1 `rows_read`、Worker 请求数。

## 7. 验收与度量

| # | 指标 | 脚本/命令 | 阈值 |
|---|---|---|---|
| P1 | 索引生效 | `npx vitest run src/lib/indexes.test.ts` | 0 全表扫描/0 TEMP B-TREE |
| P2 | 首屏 JS | `npm run check:bundle` | ≤120 kB 且低于 117.70 kB 基线 |
| P3 | 静态缓存头 | `npm run preview` + `curl -I /assets/<hash>.js` | `cache-control: public, max-age=31556952, immutable` |
| P4 | 构建/类型 | `npm run build` / `npm run typecheck` | exit 0 |
| P5 | 回归 | `npm test` / `npm run test:e2e` | 全绿，E2E 不减少 |
| P6 | D1 行读（可选） | `wrangler d1 execute --local "EXPLAIN QUERY PLAN ..."` | 与 P1 一致 |
| P7 | 缓存策略矩阵 | `npx vitest run src/routes/report.test.ts src/routes/stats.test.ts src/routes/click.test.ts src/routes/admin.test.ts src/app.test.ts` | 公开读 `public, max-age=…, s-maxage=…`；实时/鉴权 `no-store`；KV TTL 120/60/3600 |
| P8 | API 缓存头实测 | `npm run preview` + `curl -i /api/health`、`/api/report` | health `no-store`；report 200 `public, max-age=30, s-maxage=60`；400 `no-store` |
| P9 | 边缘层状态不误报 | 检查 `wrangler.jsonc` 无 `cache.enabled` | 文档明确「Tiered Cache 待自定义域后启用」 |
| P10 | 时间窗缓存键稳定 | `npx vitest run src/lib/time.test.ts` | 同 5 分钟窗口内 `since` 相同；非法/超长参数 400 |

## 8. 成本模型（官方计费）

| 项 | 当前 | 优化后 |
|---|---|---|
| 静态资源 | 免费 | 免费，且重复访问不再下载（浏览器缓存 1 年） |
| Worker 请求 | 仅 `/api/*`、`/c/*` | 不变（不引入 SSR）；报表/汇总的浏览器缓存减少重复请求 |
| D1 行读 | 汇总全表扫描、列表全表+排序 | 覆盖索引/有序索引，行读随数据量线性增长变缓 |
| D1 写 | conversions 每行 3 索引 | 每行 4 索引（+1），低频转化可接受；删除 1 个被替换索引抵消部分 |
| AE 读 | 报表 30s 陈旧 | 报表 KV 120s、汇总 KV 60s；campaign 报表也进 KV，重复刷新显著减少 |
| KV 读 | 仅 `/over` | 报表/汇总命中增加；KV 读计价远低于 AE 查询 CPU |
| 边缘缓存 | 无 | **当前未启用**；自定义域 + staging 账单实测后再开，开启前不记收益 |

## 9. 风险与红线

| 风险 | 缓解 |
|---|---|
| 覆盖索引增大存储/写放大 | 仅 conversions 一表；删除冗余旧索引；上线后看 D1 metrics |
| 懒加载导致首跳白屏 | 路由级 `lazy` 仅拆非首屏页；E2E 覆盖深链 |
| 强缓存导致旧 HTML 引用旧资源 | 仅对 `/assets/*`（内容哈希文件名）设置；HTML 保持默认重验证 |
| 长 TTL 导致 offer 改价/换链不生效 | CRUD 写穿 + 删除失效；KV 传播最坏约 60s，1h TTL 兜底 |
| 错误地缓存鉴权/点击响应 | `/api/*`、`/c/*` 中间件默认 `no-store`；路由测试断言头 |
| 未来给报表加鉴权后仍沿用 `public` | 上鉴权时必须把 report/stats 改为 `private` 或 `no-store`；列入鉴权里程碑验收项 |
| 把「边缘缓存」写成已生效 | 文档与验收 P9 明确：仅写入 `s-maxage`，Workers Caching / Tiered Cache 待自定义域与账单门禁 |
| 索引 migration 在远程失败 | 只增索引 + `IF NOT EXISTS`；远程 apply 仍走 M4 dry-run 门禁 |
| SSR 规划被误读为已实现 | 文档明确「未实现，触发门后执行」 |

## 10. 迭代日志

### 轮次 1：事实与基线（2026-11-04）
- 实测 `EXPLAIN QUERY PLAN` 三条慢查询；核对 Cloudflare 计费/headers/SSR 官方文档。
- 发现：全量 SSR 与降成本目标冲突；后台 localStorage token 使 SSR 无法渲染数据。
- 决策：本轮只做索引 + 前端交付优化；SSR 出规划与触发门。

### 轮次 2：方案收敛
- 索引列顺序按「范围列在前、覆盖列在后」确定；删除被复合索引前缀覆盖的旧索引。
- 前端选择懒加载报表/明细页而非 SSR；缓存只对指纹资源。
- 补回滚路径与验收脚本一一对应。

### 轮次 3：执行后复核
- 索引断言：`src/lib/indexes.test.ts` 11/11 passed；汇总走 `COVERING INDEX`，7 实体列表无 `TEMP B-TREE`。
- 首屏：`check:bundle` PASS，entry gzip **113.50 kB**（基线 117.70 kB，-4.20 kB）。
- 静态头实测（`npm run preview`）：`/assets/index-*.js` → `public, max-age=31556952, immutable`；HTML → `public, max-age=0, must-revalidate`。
- 类型检查 exit 0；构建 exit 0。

### 轮次 4：分层缓存（用户追加需求）
- 新增 `src/lib/cache.ts`：TTL 单一真源 + 公开/实时两组头；`/api/*`、`/c/*` 默认 `no-store`。
- 报表 campaign 查询补 KV（此前完全未缓存）；汇总卡补 KV 60s；offer CRUD 写穿 KV 1h。
- 本地 D1 已 apply `0004_indexes.sql`（12 commands，schema → 1.3.0）。
- 实测（preview）：`/api/health` → `no-store`；`/api/report` 400 → `no-store`；受影响路由测试 49 passed。
- 边缘层：仅输出 `s-maxage`，**未启用** Workers Caching/Tiered Cache；启用门与步骤见 §6.1。

### 轮次 5：缓存键稳定化 + 水合兜底
- 发现：前端每次进入页面用 `Date.now()` 生成 `since`，后端缺省 likewise → KV/浏览器缓存键每次都不同，TTL 配置形同虚设。
- 修复：前后端统一 5 分钟向下取整（`src/lib/time.ts`、`web/src/lib/report.ts sinceFromHours`）；`since_iso` 校验 ISO/≤64，campaign ≤128。
- 路由级 lazy 首屏补 `hydrateFallbackElement`，消除 React Router 水合 warning；E2E CSV 用例等待表头后再采样。
- 总回归：`npm test` **15 files / 112 tests passed**；`npm run test:e2e` **47 passed**；typecheck/build/bundle exit 0。

---

## 关联

- `docs/db-plan.md` §3.9、`docs/frontend-plan.md` §7/§8、`docs/api-plan.md` §4。
- Cloudflare 官方：Workers pricing、Static Assets headers、Static Assets billing、Vite plugin Vite Environments、React Router framework guide。
- 代码：`migrations/`、`src/lib/entities.ts`、`src/lib/report.ts`、`web/src/router.tsx`、`public/_headers`。
