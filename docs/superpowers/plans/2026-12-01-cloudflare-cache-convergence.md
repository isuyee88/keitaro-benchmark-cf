# Cloudflare 点击链路缓存收敛设计 / 规划文档（2026-12-01）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不牺牲点击 302 性能与功能的前提下，盘点并收敛点击链路里的缓存/存储模块（DB、Offer 联盟配置、Offer 容量、访客去重、D1/KV），按「尽量少用 KV/DO、以 AE+D1 为主、分层+版本+缓存密钥+分层缓存」的 Cloudflare 最佳实践落地，提升经济性、可维护性与安全性。

**Architecture:** 保持单 Worker + 单 D1；缓存第一：isolate memo → Cache API（命名缓存）→（仅版本 token 用 KV）→ D1/AE 真相源。逐步把点击热路径的 KV L2 换成 Cache API、把容量判定收敛到 write-through、把访客去重 DO RPC 压到 ≤2/击，并把 KV namespace 由 3 个收敛到最少。

**Tech Stack:** Cloudflare Workers（Hono）、D1（读复制 + Sessions）、Cache API（命名缓存）、KV（仅版本/内容寻址）、Analytics Engine、Durable Objects（唯一性/归因，尽力最小化）；Vitest / node --test / Playwright。

**Spec:** 用户在 2026-12-01 会话的定案（减少 KV/DO、AE+D1 为主、缓存分层/版本/tag/密钥最佳实践）；历史 #665「存储与缓存收敛」+ 计划 `docs/superpowers/plans/2026-11-30-cloudflare-storage-convergence.md`（M0/M1 已并入 main）；关联 #663 #667 #666-B #672。

## Global Constraints

- 分支：从最新 `origin/main` 建隔离 worktree（主 checkout `work/reconciled-main-20261130` 落后 main 且脏，不在此开发）。
- D1 迁移只允许 expand-only；本计划优先零迁移（复用 `app_meta(key,value,updated_at)` 存配置版本 token）。
- 禁止裸 `wrangler deploy`；发布只走 `node ops/run.mjs deploy prod --yes`（门禁受阻时用已授权的 `--bypass` 并如实记录）。
- 不删除任何远端数据/资源（KV namespace 只解绑不删；`*_legacy` 表不在本计划）。
- 客户端首跳 302 P95 严格 `< 200ms`；每个「达标」声明 ≥200 个样本，冷/热分开统计。
- Worker 侧稳态 302 P95 不得高于基线；每次点击**同步** DO RPC 数不增加（目标收敛到 ≤2）。
- 实时/鉴权路径（admin、postback、click 命中判定后的写）一律 `no-store`。
- 新依赖：无。交付按可独立回退的模块整批 PR。
- #676（前端 DataTable 全局化）为**独立前端模块**，本计划只承接其 scope 与依赖关系，不与其混批发布。

## Review Focus

1. **版本 token 丢失/不可用**（KV 缺失、无 KV、读抛错）：liveconfig 与 capacity 必须回源 D1 且**不写缓存**（杜绝用常量版本冒充）。→ Phase B Task 测试锁定。
2. **Cache API 分 PoP 隔离**：热路径 L2 换 Cache API 后，管理员各 colo 首次 click 会 miss 多 ~1 次回源——只影响冷路径，302 P95 冷/热分开统计。→ Phase B/C 验收锁定。
3. **容量 write-through 的陈旧上限**：写回后命中即读新值；写回失败/未开 cap 的 offer 仍走读透路径回源，**绝不**在未超限证据下误判 exhausted。→ Phase A Task 测试锁定。
4. **staging 与 prod 共用同一 Worker（单 env 分区）**：所有缓存键必须含环境+数据集，两环境不得互读。→ 已在 edge-cache/report-cache-key/flow-click-counts 落实，新增收敛沿用。
5. **去重收敛后的跨 colo 语义**：若把 global 层 DO 默认关闭，跨 colo 重复率上升依赖 colo-local 判定兜底；改回 `UNIQUE_SCOPE=global` 即回滚。→ Phase C 验收记录重复率基线对照。
6. **AE 事件为唯一计数真相**：Flow click 计数/容量计数只读 AE 聚合或 D1 计数器，二者冲突时以 D1 `offer_capacity_counters`（业务面，已修正）为准，AE 用于报表。→ Phase C 文档化，不互相覆盖。

---

## 一、现状盘点（基于 origin/main 0e6aa612）

### 1.1 资源拓扑

| 资源 | 绑定 | 用途 | 备注 |
|---|---|---|---|
| D1 | `DB`（keitaro-benchmark-db） | 全部业务真相源对象表、`offer_capacity_counters`、`app_meta`、报表/汇总表 | 单库，已开读复制；`hotPathSession` 读用 `first-unconstrained`（就近副本），写走主库 |
| KV | `DOMAIN_CONFIG_CACHE` | **热路径** livecfg 版本 token、config/landing/容量 L2、runtime snapshot、flow draft/favourite、offer-config、报表对象 | 用量最大，是最值得收敛的键空间 |
| KV | `IP_DB_CACHE` | IP 信誉 DB 二进制库缓存 | 大数据、低更新；另拟迁 D1 判定而非库 |
| KV | `LANDING_PAGE_CACHE` | landing HTML / branding 旧缓存 | `live-config-cache.ts` 已把 landing 并入 `DOMAIN_CONFIG_CACHE`（livecfg:v2:landing:*）；此命名空间趋将被取代 |
| Cache API | `edge-cache-v1`（命名）+ `caches.default` | 报表（edge-cache.ts）、flow-click-counts、liveconfig 的 L1（cacheApiUrl）、容量 L1 | 无单独计费，仅 colo 可见 |
| DO | `UNIQUE_DO`(UniqueShard)、`GLOBAL_UNIQUE_DO`(GlobalUniqueShard)、`CLICK_CONTEXT_DO`(ClickContextShard) | 访客去重（campaign×colo + global 哈希分片）、visitor 绑定、flow-cap 原子预留、点击上下文归因 | 同步 RPC 是点击耗时大头（#455 曾占 64%），是 M4 收敛对象 |
| AE | `CLICK_AE`、`PROGRESSION_AE` | 点击/转化事件唯一真相源；报表/rollup/计数 read-only 聚合 | 已启用 |
| RateLimit | POSTBACK / ADMIN | 只挂写/登录端点 | — |

### 1.2 点击热路径的读缓存分层（现状）

```
isolate memo (≤2s) → Cache API (L1) → KV (L2, DOMAIN_CONFIG_CACHE) → D1 (回源, read replica)
版本 token: KV livecfg:v1:version（memo ≥5s）
容量:      same 链，条目内嵌 `at` 回源时间戳，TTL 默认 2s，命中按 at 判活
报表:      Cache API 命名缓存（edge-cache），不再走 KV
flow 计数: Cache API（edge-cache），5s 新鲜
```

### 1.3 已知痛点（与用户目标对照）

1. **KV 在热路径仍是 L2**：config/capacity 每次 miss 都落一次 KV 写（$5/M），且 KV 单键 1 ops/s 限、60s 最小 TTL（容量只得钳 60s，靠内嵌 `at` 保新鲜）。Cache API 无这些限制且免费。
2. **DO RPC 次数偏多**：`isUniqueBatch`(1) + 条件 `global-unique`(0–1) + visitor binding `selectVisitorFlow`(0–1) + flow-cap `reserveFlowClick`(0–1)。同一下行可到 3–4 次同步 RPC。
3. **KV namespace 冗余**：`LANDING_PAGE_CACHE` 已被 `DOMAIN_CONFIG_CACHE` 内的 landing 键取代；`AE_STATS_CACHE` 已由 M1 解绑删除。
4. **容量读透语义**：M1 后读透 TTL 2s → 打满察觉最长晚 2s（单 colo）；`#666-B` write-through 已入 main（capacity-cache-writeback.ts）但作为独立开关，未成为主链路默认。
5. **统一点击 ID 未落地**：PR #660（feat/unified-click-id）实现 30 字符两段 ID（Click ID==SubID==回传标识）+ 四格式回传阶梯，仍 OPEN、与 main 冲突未合。
6. **#676 前端表格全局化**：独立 UI 模块，本身无缓存/存储改动。

---

## 二、目标与原则（用户定案）

1. **减少模块使用**：KV 与 DO 非必要绝不用；优先用 AE+D1 承载配置与后端数据处理。
2. **缓存最佳实践**：分层（memo→Cache API→KV→源）、版本（全局版本 token + 定向失效）、**缓存密钥**（稳定、带环境/数据集/版本、内容寻址）、**缓存 tag**（Cache API 无 tag → 用版本化 key + 全局 bump 等效）、分层缓存 / Tiered Cache / Cache Reserve（对 landing 等稳定内容）。
3. **不牺牲功能与性能**：302 P95 严格 <200ms，冷/热分开；回传四种格式始终在线；安全上用 `no-store` 覆盖实时/鉴权路径。
4. **经济性**：每百万次点击的 KV/DO/D1 用量下降；优先零迁移改动。

---

## 三、五块评估与推荐（缓存收敛核心）

### 3.1 数据库（第一数据库 与 A 数据库）

**现状**：单 D1 `DB`，`hotPathSession` 读复制（就近副本），写走主库；管理端列表同走 replica（`adminReadSession`）。D1 是唯一关系真相源。

**评估**：「第一数据库」与「A 数据库」在本项目等价于**单库双会话**（replica 读 / primary 写）的职责切分，而**不是**需要拆成两个物理 D1：
- 拆库会增加维护面（迁移链 ×2、一致性协调、跨库 join 不可用），违背「减少模块」原则。
- 只要热路径读走 replica、写走 primary，单库在独立访客/报表查询下已是 D1 最佳形态。

**推荐（原则：不加库）**：
- 保持单 D1 `DB` + 读复制。
- 热路径读会话 `first-unconstrained`，管理列表 `first-unconstrained`，写后新鲜请求路由层显式主库——已实现，**保留**。
- 把 `CLICK_READ_MODE=primary` / `ADMIN_READ_MODE=primary` 作为强一致回滚开关——保留。
- 把「配置版本 token」从 KV 迁到 D1 `app_meta`（极小、低写频率）——见 3.5 / 3.2，顺带解锁「KV 最小化」，同时消灭版本 token 的 KV 依赖（这一格最贴近用户「尽可能不用 KV」）。
- 若未来 AE 报表读吞吐涨到 D1 行读占 free 额度过高，才重新评估「冷报表 A 库」物理拆分；本计划不预设。

**验收（不新增迁移）**：本计划不新增 D1 表；若把版本 token 迁 `app_meta`，仍复用现有 `app_meta`（expand-only，无 DDL）。

### 3.2 配置 / Offer 联盟（config / offer / network / source）

**现状**：
- 路由配置（campaign+flow+runtime+source 别名）以 **campaign 维度**聚合进 `livecfg:v2:<version>:<campaignId>`，版本 token 存 KV。命中零 D1。
- Offer/网络/来源的**管理面**配置（alias→url、offerId、payout、network 归属）缓存在 `DOMAIN_CONFIG_CACHE`（offer-config / report-object / runtime snapshot），多为只读稳定的低频更新。
- 失效：`invalidateConfigForEntity` 定向失效（只清受影响 campaign 键）+ `bumpLiveConfigVersion` 全局 bump（一次性清全量）。

**推荐（Offer 联盟配置的缓存密钥与失效最佳实践）**：
- **单一发布快照**：把 Offer/Network/Source 作为「已发布的运行时快照」的一部分（与 campaign 同源单写入路径），读路径统一走 campaign 维度的 livecfg 缓存——避免同一 offer 在多个 key 里各存一份、失效要多处清。
- **缓存密钥**统一 `livecfg:v2:<env>:<version>:<entity>:<id>`（含 env，staging/prod 不互读）；Offer 联盟（network）低频变 → 走「改实体→受影响 campaign 定向失效；引用范围超界→全局 bump」，沿用 #622 三态。
- **Tag 语义**：Cache API 无 Cache-Tag，采用「版本化 key + 全局 bump 一次性失效」作为 tag 的等价物（已在 live-config-cache 落实）；不要给 landing/config 上 60s 以上的短 TTL 混用。
- **落地动作**（Phase B）：把热路径 config/landing 的 **KV L2 换成 Cache API 命名缓存**；KV 只保留版本 token（Phase A 末迁 `app_meta` 后可再删）。

### 3.3 Offer 容量限制

**现状**：
- 读透：`resolveCapacityOfferCached` memo→Cache API→KV→D1，`at` 内嵌新鲜度，TTL 2s。
- 写回（#666-B，入 main）：转化后 `writeCapacityCache` 把新 `total_used/day_used/exhausted` 写回同一 key（write-through），命中即实时；`buildCapacityWritebackFromDb` 顺带判断 exhausted。
- 真相源：D1 `offer_capacity_counters` + `offers.{daily_cap,total_cap}`；每转化 D1 原子 +1（`capacity_counted` 防重）。

**推荐**：
- **write-through 升为主链路**：读优先查缓存（写回后即最新），miss 才回源 D1；`writeCapacityCache` 移到转化 D1 提交的**主流程**（非 fire-and-forget 可接受，或仍 waitUntil 但必须是确定性写入路径）。彻底消除 TTL 内「多放行」。
- **移除容量 KV L2**：容量 key 更新频繁、TTL 短，KV 60s 下限纯属浪费；只留 Cache API L1 + isolate memo。miss 时回源 D1（160ms 冷路径可接受）。
- **陈旧上限显式记录**：写回失败/竞争窗口下最坏仍 ≤ TTL（2s）；`CLICK_CAP_CACHE=off` 一键回退逐击 D1。
- **落地动作**（Phase A）：把 `writeCapacityCache` 并入转化批提交主链路并加单测；Phase B 删容量 KV 写。

### 3.4 访客去重（visitor dedup）

**现状**：三层：
- colo 本地 `UniqueShard`（campaign×colo 分片）+ global `GlobalUniqueShard`（identity 哈希 N=16 分片）；
- visitor 绑定（`selectVisitorFlow`，同一浏览器稳定 flow）；
- flow 级原子预留（`reserveFlowClick`）用于 all_time 容量。

每击同步 RPC：`isUniqueBatch`(1) + 条件 global(0–1) + binding(0–1) + flow-cap(0–1)。

**评估**：
- **唯一性原子判定是 DO 的正当场景**（跨 colo 强一致计数，D1 无跨公⽴原子、AE 只是 eventually）。完全去掉 DO 会让去重失去原子性——这是「牺牲功能/正确性」，不在「减少模块」的廉价选项里。
- 可减少的：
  1. **默认关 global 层**：`UNIQUE_SCOPE=colo` 已是默认；global 层在 colo-local 已判「重复」时短路（`globalUnique = unique ? check : false`）。**保持**，并记录跨 colo 重复率基线：若 colo-local 已足够，可将 global 判定整体按开关关掉（Rollback=global）。
  2. **flow-cap 原子预留移出点击热路径**：把 all_time 容量核对并入「容量 write-through」（D1 `offer_capacity_counters` + 转化时扣），点击读只用 capacity-cache；仅当需要 sub-second 限额才保留 DO 预留。默认可关（`CLICK_CAP_FLOW_DO=off`）。
  3. **visitor binding** 保留（这是功能），但它已是条件触发。

**推荐**：DO 保留但收敛——每击**同步 RPC 预算 ≤2**（1 次 `isUniqueBatch` + 最多 1 次 binding 或 cap）；global 判定默认降为可关；flow-cap 预留默认走容量缓存。落地动作 Phase C。

### 3.5 D1 / KV / AE（热路径存储收敛）

**现状**：KV 3 个 namespace；`DOMAIN_CONFIG_CACHE` 同时承载「版本 token + config L2 + 容量 L2 + runtime snapshot」；`LANDING_PAGE_CACHE` 趋冗余；AE 已是点击事件真相。

**推荐演进（目标：热路径 KV 归零，KV 只留低频内容寻址）**：
1. **版本 token 迁 D1 `app_meta`**：`ConfigVersion` 写入走 D1 upsert（每次配置变更 1 次写），读由 memo 兜底；彻底去 KV 的版本依赖。
2. **config/landing/容量 L2 → Cache API 命名缓存**：KV 不再出现在点击读路径；D1 是唯一回源。
3. **`LANDING_PAGE_CACHE` 解绑**：确认无消费后从 wrangler/types 移除（只解绑不删）。
4. **AE 保持**：点击/转化事件唯一真相；报表/rollup/计数 read-only 聚合继续走 AE（ANALYTICS_SQL），D1 只存业务面计数器（offer_capacity_counters）与报表物化。
5. **分层缓存 / Tiered Cache / Cache Reserve**：landing 与 branding 属稳定内容 → 允许边缘/源站缓存（有界版本 key），可在 zone 层开 Tiered Cache；Cache Reserve 仅当 landing 大且命中率高再评估（避免新增付费项与「无新增 R2」约束冲突）。

落地动作跨 Phase A/B/C。

---

## 四、Cloudflare 缓存最佳实践映射（复用到本项目）

| 实践 | 本项目落地 |
|---|---|
| 分层：L1 浏览器 → L2 边缘 → L3 KV → L4 D1/AE | `Cache-Control: max-age/s-maxage` + Cache API 命名缓存 + 版本 key；实时/鉴权 `no-store` |
| 版本 | `livecfg:v1:version`（全局 bump）→ `ConfigVersion` 迁 D1 `app_meta`；缓存 key 带 `<version>` |
| 缓存密钥 | `livecfg:v2:<env>:<version>:<entity>:<id>`、`report:<env>:<dataset>:<scope>:<hash>`、`flow-click-counts:v3:<env>:...`；稳定 + 环境 + 数据集隔离 |
| 缓存 tag 等价物 | Cache API 无 tag → 版本化 key + 全局 bump 一次性失效；定向失效按受影响 campaign 集合（#445/#622） |
| 分层缓存 / Tiered Cache | 命名缓存隔离（`edge-cache-v1`）防 zone 内 fetch 误穿；landing/branding 可在 zone 层开 Tiered Cache |
| Cache API vs KV | 结果缓存用 Cache API（免费、无单键 1ops/s、无 60s TTL 下限）；KV 只留低频内容寻址/版本 |
| D1 Sessions / 读复制 | 热路径 `first-unconstrained`；写主库；`first-primary` 一键回滚 |
| DO（仅当需原子跨区计数） | 唯一性/绑定/归因保留；每击同步 RPC ≤2；global 判定可关 |
| AE（事件真相） | 点击/转化事件、报表/rollup/计数 read-only 聚合 |
| RateLimit | 只挂写/敏感端点；来源 IP 分桶 + Retry-After |
| Observability | Server-Timing（cfg-src/cap-src/rc）统计命中率；head_sampling_rate 0.05 |

---

## 五、收敛工作包（分阶段，可独立回退）

### Phase A — M1 之后的零风险着陆（含 PR #660 落地）

> 目标：把已实现但未部署/未主链路的正确性先固化到 main，并给出基线。

- **Task A1：统一点击 ID 落地（承接 PR #660，修订合 main）**
  - Files：`shared/click-id.ts`、`shared/click-id.test.ts`、`src/lib/click-id-signals.ts`、`src/lib/outbound-subid.ts`、`src/routes/click.ts`、`src/routes/postback.ts`、`src/types.ts`、`wrangler.jsonc`（`CLICK_ID_FORMAT`）。
  - 保持用户定案 30 字符两段（稳定段 SHA-256 截断 + 时间 + 随机），回传四格式阶梯始终在线。
  - 测试：`shared/click-id.test.ts`（往返/长度=30/大小写/同毫秒 1000 击无碰撞/稳定段同信号一致）、`src/routes/postback.test.ts`（阶梯 7 例）、`src/routes/click.test.ts`（unified 模式 e2e）。
  - 上线：合并 PR → 干净 exact-main 部署（`CLICK_ID_FORMAT=uuid` 先行，回传阶梯立即生效）→ 观察后切 `unified`。
  - 状态：**方案已实现并通过 208 测试**；本文件改用 writing-plans 格式前已完成 rebase 到 main（冲突已解）——执行时重新核对 PR head。
- **Task A2：容量 write-through 升为主链路**
  - Files：`src/lib/capacity-cache-writeback.ts`、转化批提交调用点、`offer-capacity-cache.ts`（读路径优先读缓存）。
  - 测试：写回后命中即读新计数的单测；写回失败/未开 cap 回源不误判 exhausted。
  - 提交：独立 PR。
- **Task A3：记录缓存收敛基线**
  - 复用 `ops/scripts/dev/cf-usage-baseline.mjs` 与 `latency-probe.mjs`，输出 `docs/evidence/2026-12-02-cache-baseline.md`：KV 读写/日、DO RPC/击、D1 读/击、302 P95（冷/热）、每百万点击成本。

### Phase B — 热路径 KV L2 → Cache API（零新增依赖）

- **Task B1：config/landing L2 换 Cache API 命名缓存**
  - Files：`src/lib/live-config-cache.ts`（`fillConfigCache`/`readLiveClickConfigCached`/landing 分支的 KV put/get → `edgeCache()`）、`capacity-cache-writeback.ts`（同）。
  - 测试：注入 fake Cache 命中/失效/无 caches 回源；**版本不可用时不写缓存**；`CLICK_CACHE_ENGINE=memo-api` 默认。
- **Task B2：版本 token 迁 D1 `app_meta`**
  - Files：`src/lib/live-config-cache.ts`（`readLiveConfigVersion`/`bumpLiveConfigVersion` 读写 `app_meta`）、`src/cron.ts`（runtime-snapshot-repair 兜底）、测试。expand-only（复用现有 `app_meta` 表）。
  - 测试：首次无 token 从 D1 空 → 回源不写缓存；bump 后新版本对旧 key 失效；KV 完全移除后 env 无该绑定亦正常。
- **Task B3：`LANDING_PAGE_CACHE` 解绑**
  - Files：`wrangler.jsonc`、`src/types.ts`、消费点收敛到 `DOMAIN_CONFIG_CACHE`/Cache API；确认无残留引用后解绑（不删 namespace）。
  - 测试：`git grep LANDING_PAGE_CACHE -- src web shared` 为空；typecheck 0。

### Phase C — 访客去重 DO 收敛（同步 RPC ≤2）

- **Task C1：global 判定默认可关**
  - `wrangler.jsonc` 增 `UNIQUE_GLOBAL=off`（默认），`UNIQUE_SCOPE=global`/`UNIQUE_GLOBAL=on` 回滚；文档化跨 colo 重复率基线对照。
- **Task C2：flow 级 all_time 容量预留移出热路径**
  - 把 all_time 命中核对并入容量 write-through（D1 计数），点击读只用容量缓存；新增 `CLICK_CAP_FLOW_DO=off` 开关，默认 off；保留 DO 预留代码作回滚。
  - 测试：容量缓存命中时不再触发 DO `reserveFlowClick`；超限走分流。
- **Task C3：每击同步 RPC 预算断言**
  - `click.test.ts` 增用例：无 binding/cap 场景下 isUniqueBatch 恰 1 次、无第 2 次同步 RPC；grep 计数。

### Phase D — 收尾与可选

- 评估 KV namespace 收敛为 1 个（`DOMAIN_CONFIG_CACHE` 保留作低频内容寻址）或热路径彻底无 KV。
- 评估 zone 层 Tiered Cache / Cache Reserve（landing 稳定内容），作为付费项单独评审，不默认开启。
- 可选：#676 前端表格全局化作为一个独立前端批次（见 §七）。

---

## 六、度量与验收

| KPI | 阈值 | 度量 |
|---|---|---|
| 客户端首跳 302 P95（热） | `<200ms`，≤基线 | `latency-probe.mjs` ≥200 样本 |
| Worker 稳态 P95 | ≤基线 | Server-Timing |
| KV 读 / 日 | Phase B 后点击热路径为 0 | `cf-usage-baseline.mjs` kv.reads |
| KV 写 / 日 | 较基线降（容量/config 不再逐击写） | kv.writes |
| 同步 DO RPC / 击 | ≤2 | click.test 预算断言 + 生产命中率 |
| D1 读 / 击（点击热路径） | 命中时 0 | cfg-src/cap-src stat |
| 每百万点击综合成本 | < 基线 | unitCosts() |
| 单测/typecheck/lint/e2e | 退出码均 0 | 各 PR preflight |

## 七、#676 前端表格全局化（独立模块 scope）

- 与缓存/click-id 无关，独立前端批次：`createTheme.extend(defaultProps)` + `TcDataTable` 原语 + `useDataTableColumns` 迁移 + `styles.css` 收敛 + 删除自研 Modal/Pagination（对应其 issue 正文 A–D 迁移批次）。
- 依赖 #555/#554/#668/#537（均已含对应工作分支）。验收见 issue 正文（grep `<table`=0、Datatable CSS 1 处、teams defaultProps 快照、chunk 预算不变）。
- 建议在 Phase C 后（或并行独立 worktree）单开 PR，不混入缓存批次。

## 八、风险与回滚

- **Cache API 分 PoP**：热路径 L2 换 Cache 后冷路径多一次回源；冷/热分开统计，P95 热口径不变。
- **版本 token 迁 D1**：迁移采用「写 D1 + 仍可读 KV 旧值」双读过渡一周，`ConfigVersion` 双读差异为 0 后才删 KV 版本读。
- **DO 收敛**：全部留开关（`UNIQUE_GLOBAL`/`CLICK_CAP_FLOW_DO`/`UNIQUE_SCOPE`/`CLICK_CAP_CACHE`），一键回滚到基线行为。
- **容量**：`CLICK_CAP_CACHE=off` 回退逐击 D1；不做远端删/purge 之外的不可逆清理。
- **上线**：每 PR 合并后干净 exact-main → `ops/run.mjs deploy prod --yes`；门禁受阻用已授权 `--bypass` 并如实记录 evidenceMode。