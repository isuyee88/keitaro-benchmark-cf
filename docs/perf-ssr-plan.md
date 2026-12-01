# PERF1：性能与成本优化 + SSR 规划（2026-11-04）

> 状态：**已交付（2026-11-04，commit `5dc87b1`）**。目标 = 在 FE4 收尾后，先做「可量化、可回滚」的性能/成本优化，并给出 SSR 的可执行规划与决策门。
> **2026-11-09，#230 更新**：报表/汇总/归因与自定义公式只允许管理员读取，HTTP 统一 `no-store`；保留原有内部 KV TTL。本文的现行矩阵已修订，迭代日志中的旧 HTTP 缓存描述仅为历史。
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
3. **L3 应用缓存**：报表结果走 Cache API（`edge-cache.ts`，#665 M1 起取代原 KV 报表缓存）；`DOMAIN_CONFIG_CACHE` / `LANDING_PAGE_CACHE` 走 KV，合并回源 AE/D1。
4. **L4 AE / D1 源站**：唯一真源，不缓存。

**Q10：哪些数据给长 TTL、哪些短 TTL、哪些不缓存？**
A：按「可容忍陈旧度」分三档，而不是按接口猜：
- **很少更新**：指纹静态资源（1 年 immutable）；运行时配置采用无到期时间的发布快照，CRUD 刷新，有界 Cron 比对 D1 投影，修复缺失或陈旧快照。
- **需要及时更新（仅内部短 TTL）**：报表聚合 KV 120s、汇总卡 KV 60s；range 沿用实时 300s/纯历史 3600s。所有请求先验证管理员 Bearer，HTTP `no-store`，不复用浏览器或共享缓存中的业务响应。
- **实时（不缓存）**：点击 302、postback、登录/鉴权、admin CRUD 与点击明细、归因回查、健康探针。

**Q11：缓存的「立即生效」有多立即？**
A：KV 是最终一致，不能承诺全球瞬时一致，也不能用配置 TTL 推导可靠收敛上界。运行时快照保留到被更新/删除；Flow 发布沿用租约，普通配置由 Cron 对照 D1 规范投影修复缺失和陈旧值，后读检查/补偿防止修复过程中覆盖更新。修复不依赖同一 KV 故障时也写不成功的 dirty 标记；持久墓碑和已发布前缀扫描处理归档、恢复与硬删除残留。余额/配额等强一致事实不放 KV。

2026-11-11 本地修复预算：11 类轮转，每次最多10项，各类独立 cursor，每页轮换，避免大表饿死 settings。每分钟 Cron 在正常调度下约11次推进某类一页，这不是 KV 全球一致的时限承诺。普通实体同值页最多11次 D1 读取，需写和复核时最多41次；Campaign 墓碑额外核对最多51次。settings 单次最多4读；Flow 沿用原发布 lease/查询流程，单独计量。未增加逐点击 D1 写入。实现与故障注入证据见 [本轮实施记录](audit-remediation-results-2026-11-11.md)。

**Q12：为什么不用 Cache API（`caches.default`）？**
A：官方文档：Cache API 不读穿、不合并并发请求、内容不跨数据中心复制，且 `cache.put` 与 Tiered Cache 不兼容；每条请求仍执行 Worker。当前报表已有 KV 合并回源，引入 Cache API 只会多一层不可控缓存。#230 后管理数据的 HTTP 响应统一 `no-store`；未来 Workers Caching/Tiered Cache 的启用评估仅面向有意公开的数据与静态资源。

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
6. `src/lib/cache.ts`：TTL 单一真源 + `noStore` 助手；`/api/*`、`/c/*` 兜底 `no-store`，#230 起管理报表不再覆盖为 `public`。
7. 报表 KV：`/api/report`（campaign）新增 120s KV 缓存；`/over` 维度/时间桶沿用并接入统一 TTL。
8. 汇总卡 KV：`/api/stats/summary` 新增 60s KV 缓存。
9. 运行时配置写穿：CRUD 同步/删除 `DOMAIN_CONFIG_CACHE` 持久快照；`runtime-snapshot-repair` 在唯一 Cron 中按页修复缺失，维护墓碑和未完成补偿。
10. 时间窗稳定化：前后端「近 N 小时」起点统一按 5 分钟向下取整（`src/lib/time.ts` / `web/src/lib/report.ts`），避免每次进入页面生成不同的 KV 缓存键；显式 `since_iso` 校验 ISO + ≤64 字符，campaign 参数 ≤128 字符。HTTP `no-store` 不影响内部 KV 键复用。

### 6.1 分层缓存规划（TTL 矩阵）

**2026-11-13 实时分配边界更新：** 点击、Flow 规则、目标状态、分配所用 Settings / Source 配置从当前 D1 读取；`limit_clicks` 决策不复用 KV 聚合计数。既有发布快照继续服务兼容消费者与历史功能，不能决定新点击。此约定替代本文早期“点击仅读 KV”假设，详见 [公开入口与实时目标配置](parity/tracking-entry-contract.md)。AE 自身的数据可见性延迟仍存在，不能将取消缓存等同于强一致配额。

**2026-11-24 管理端列表读更新：** 管理端实体列表（`GET /api/admin/<entity>`）的 HTTP 响应仍为 `no-store`；其 D1 读取默认走 Sessions API 就近副本（`first-unconstrained`），列表与 COUNT 合并为一次 `batch`。写后 15s 内前端带 `fresh=1` 回主库。配置 `ADMIN_READ_MODE=primary` 可全局回退强一致读。这不是 HTTP 缓存，不改变鉴权与 `no-store` 约定。

**层间关系**

```text
浏览器
  │ L1  静态/有意公开内容依各自策略；管理数据 no-store
Cloudflare PoP
  │ L2  管理数据不缓存；公开内容的 Workers Caching/Tiered Cache 另走门禁
管理员 Bearer 校验（报表/汇总/归因/自定义公式）
  │ 未授权 401，不能访问内部缓存或后端
Cache API（报表结果）/ KV（DOMAIN_CONFIG_CACHE / LANDING_PAGE_CACHE）
  │ L3  expirationTtl（跨 PoP 最终一致，传播上限约 60s）
AE / D1
  │ L4  唯一真源，不缓存
```

**TTL 矩阵**（数值真源：`src/lib/cache.ts` 的 `CACHE_TTL`）

| 数据 | 更新频率 | L1 浏览器 | L2 边缘 | L3 KV | 一致性/失效 | 状态 |
|---|---|---|---|---|---|---|
| `/assets/*` 指纹资源 | 仅发版（文件名变） | `31556952s, immutable` | 静态资源免费自动缓存 | — | 发版换 hash；HTML 保持重验证 | ✅ |
| HTML 壳（`/`、深链） | 发版 | `max-age=0, must-revalidate`（默认） | 跟随默认 | — | 发版立即生效优先于缓存 | ✅ |
| 报表聚合 `/api/report*`（range 除外） | 分钟级 | `no-store` | 禁止 | 120s | 先鉴权；键含 `dim/bucket/since`；仅内部 TTL | ✅ #230 |
| 范围报表 `/api/report/range` | 实时/纯历史 | `no-store` | 禁止 | 300s / 3600s | 先鉴权；保留时间窗/维度缓存键 | ✅ #230 |
| 汇总卡 `/api/stats/summary` | 秒~分钟级 | `no-store` | 禁止 | 60s | 先鉴权；键含 `since`；仅内部 TTL | ✅ #230 |
| 管理端实体列表 `/api/admin/<entity>` | 分钟级 | `no-store` | 禁止 | 不使用 | D1 副本会话（`first-unconstrained`）；`fresh=1` 写后 15s 主库；`ADMIN_READ_MODE=primary` 回退 | ✅ 2026-11-24 |
| Campaign/Flow/目标/决策配置 | 实时分配 | `no-store` | 禁止 | 点击决策不使用 | primary D1 当前数据，一批读取相关父子配置 | 当前交付契约 |
| Landing 当前内容与资格 | 编辑/启停 | `no-store` | 禁止 | 点击决策不使用 | 当前 D1；不可变 CTA 版本保留既有点击归因 | 当前交付契约 |
| 点击入口 `/c/:id`、旧签名入口和 Click API | 实时 | `no-store` | 禁止 | 不缓存分配结果 | 统一执行器；逐击独立归因 | 当前交付契约 |
| postback / 登录 / 鉴权 | 实时 | `no-store` | 禁止 | — | 不缓存 | ✅ |
| admin CRUD / 点击明细 | 实时 | `no-store` | 禁止 | — | 不缓存 | ✅ |
| 归因回查 `/api/attribution` | 实时 | `no-store` | 禁止 | — | 不缓存 | ✅ |
| 自定义公式 `/api/runtime/custom-metrics` | 设置变更 | `no-store` | 禁止 | 设置快照沿既有策略 | 管理员 Bearer；不能匿名读取公式 | ✅ #230 |
| 币种 `/api/runtime/currency` | 设置变更 | `no-store` | 禁止 | 设置快照沿既有策略 | 有意公开的展示投影 | ✅ |
| 品牌 `/api/branding`、`/:kind` | 品牌变更 | 元数据 `no-store`；资产 `max-age=300` + ETag | 依资产公开策略 | 品牌资产存储 | 有意公开，登录页需要读取 | ✅ |
| 健康探针 `/api/health` | 实时 | `no-store` | 禁止 | — | 探针必须反映当下 DB 状态 | ✅ |

> SWR = `stale-while-revalidate`。管理报表、汇总与公式现不再使用该 HTTP 策略；上线时仍须核查旧公开副本的过渡窗口，见下文。

**三档策略落点**

1. **静态资源与运行时配置分开**：静态指纹 1 年；运行时配置为持久发布快照，更新和墓碑处理显式发生，不靠 TTL 自动删除。
2. **需要及时更新 → 内部短 TTL**：报表 KV 120s；汇总 KV 60s；range KV 300s/3600s。每次先鉴权，之后复用内部聚合，HTTP 统一 `no-store`。
3. **实时 → 不缓存**：`no-store` 覆盖所有鉴权/写/点击/回传/探针路径；由 `app.ts` 中间件兜底，新增 `/api/*` 路由默认安全。

**边缘层启用门（未启用，不宣称已生效）**

- #230 已从管理报表/汇总响应移除 `s-maxage`；这些端点不得纳入未来的公开缓存规则。`wrangler.jsonc` **未开启 Workers Caching**（`cache.enabled`）；公开内容若需启用，应先测账单与命中率。当前 staging 与生产共享模拟生产资源，允许本地联调直接读写；删除、purge 和其他不可逆清理须单独取得用户批准。
- **Tiered Cache 是 zone 级设置**，`workers.dev` 无 zone。前置条件：M3/M4 绑定自定义域（如 `track.example.com`）。
- 启用步骤（运维，非代码）：
  1. 自定义域绑定并验证 HTTPS/HSTS。
  2. `PATCH /zones/{zone_id}/argo/tiered_caching` `{"value":"on"}`。
  3. `PATCH /zones/{zone_id}/cache/tiered_cache_smart_topology_enable` `{"value":"on"}`。
  4. 观察 7 天：边缘命中率、KV 读次数、AE 查询次数、Worker 请求数、账单。
- 回滚：同 API 置 `off`；或在 dashboard 关闭。不得为回滚边缘功能而恢复管理数据的 `public` 响应。
- 与 Cache API 的关系：`cache.put` 与 Tiered Cache 不兼容（官方），本方案不使用 Cache API。

**失效与观测**

- offer CRUD → KV 写穿/删除（`src/lib/offer-config.ts`）；KV 故障不回滚 D1。缺失及修复器未完成发布由 Cron 重试；普通已有陈旧值仍须管理写入修复，不宣称 TTL 自动收敛。
- 报表/汇总的**内部 KV**不做主动 purge：键含时间窗，TTL 到期自然更新。#230 不清空业务 KV，也不靠修改 `since_iso` 证明旧 HTTP 副本已消失。
- 旧 HTTP 公开响应须复查原始完整 URL：部署后记录版本、时间、状态、`Age`/`CF-Cache-Status`/`Cache-Control`，匿名应 401、合法 Bearer 应 200，均 `no-store`。原 report 策略为浏览器 30s、共享 60s、SWR 30s；summary 为 15s/30s/15s。结合副本 `Age` 在相应窗口后重测原 URL（共享观察窗分别可达 90s/45s），并检查浏览器原 URL；不能仅以 cache-buster 新 URL 通过收尾。过窗后匿名仍 200 时调查实际边缘规则，另行处理 HTTP 副本，不误清 KV。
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
| P7 | 缓存策略矩阵 | `npx vitest run src/routes/report.test.ts src/routes/stats.test.ts src/routes/click.test.ts src/routes/admin.test.ts src/app.test.ts` | report 全分支/summary/attribution 无 token 401 且不读 KV/AE/D1；合法 token 的成功/错误均 `no-store`；内部 KV TTL 保留 |
| P8 | API 缓存头实测 | `npm run preview`，按 `docs/api-plan.md` §1.0 用真登录 token 复测原始 URL | health `no-store`；report 匿名 401、合法 Bearer 200、鉴权后的坏参数 400，均 `no-store`；旧公开副本按原 TTL/SWR 复查 |
| P9 | 边缘层状态不误报 | 检查 `wrangler.jsonc` 无 `cache.enabled` | 不宣称已启用；未来启用也排除管理数据 |
| P10 | 时间窗缓存键稳定 | `npx vitest run src/lib/time.test.ts` | 同 5 分钟窗口内 `since` 相同；非法/超长参数 400 |

## 8. 成本模型（官方计费）

| 项 | 当前 | 优化后 |
|---|---|---|
| 静态资源 | 免费 | 免费，且重复访问不再下载（浏览器缓存 1 年） |
| Worker 请求 | 仅 `/api/*`、`/c/*` | 不引入 SSR；#230 后管理数据每次请求均过鉴权，不再计算浏览器 HTTP 缓存节省 |
| D1 行读 | 汇总全表扫描、列表全表+排序 | 覆盖索引/有序索引，行读随数据量线性增长变缓 |
| D1 写 | conversions 每行 3 索引 | 每行 4 索引（+1），低频转化可接受；删除 1 个被替换索引抵消部分 |
| AE 读 | 报表 30s 陈旧 | 报表 KV 120s、汇总 KV 60s；campaign 报表也进 KV，重复刷新显著减少 |
| KV 读 | 仅 `/over` | 报表/汇总命中增加；KV 读计价远低于 AE 查询 CPU |
| 边缘缓存 | 无 | **当前未启用**；仅评估公开内容，管理数据 `no-store` 不记边缘缓存收益 |

## 9. 风险与红线

| 风险 | 缓解 |
|---|---|
| 覆盖索引增大存储/写放大 | 仅 conversions 一表；删除冗余旧索引；上线后看 D1 metrics |
| 懒加载导致首跳白屏 | 路由级 `lazy` 仅拆非首屏页；E2E 覆盖深链 |
| 强缓存导致旧 HTML 引用旧资源 | 仅对 `/assets/*`（内容哈希文件名）设置；HTML 保持默认重验证 |
| offer 配置缺失或发布失败 | 持久快照+CRUD写穿；缺失修复/失败标记按页重试，保留最终一致边界，不声称 TTL 兜底 |
| 错误地缓存鉴权/点击响应 | `/api/*`、`/c/*` 中间件默认 `no-store`；路由测试断言头 |
| 报表鉴权后仍存在旧公开 HTTP 副本 | #230 统一 `no-store`；按旧 TTL/SWR 重测原始 URL、核查浏览器与实际边缘规则；不清空内部 KV |
| 把「边缘缓存」写成已生效 | 文档与验收 P9 明确未启用；管理数据移除 `s-maxage`，公开内容另走账单门禁 |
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
