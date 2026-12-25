# 双 Worker 架构与点击热路径技术权威说明

> **生效基线**：Issue [#1899](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1899)（PR #1900 Stage 1 · PR #1901 Stage 2A · PR #1902 Stage 3 · PR #1903 Stage 2B · PR #1904 · PR #1905 · PR #1906）
> **最后核对**：2026-12-25 · **源码真源**：`wrangler.jsonc`、`wrangler.admin.jsonc`、`src/index-click.ts`、`src/app-click.ts`、`src/index-admin.ts`、`src/app.ts`、`src/entrypoints/ipdb-snapshot.ts`、`src/lib/live-config-cache/`、`src/lib/ipdb-flat-cache.ts`、`src/lib/click-event-sink.ts`
> **定位**：本文是本仓当前生产运行拓扑、缓存协议、参数归属与防错配规则的**唯一架构参考文档**。任何早于 2026-12-25 的文档若仍描述「单 Worker 全量部署」「`livecfg:v2` 全量快照」「`ipdb:flat:v3` JSON 快照」或「Cron 挂在 `wrangler.jsonc`」，均以本文与对应源码为准。

---

## 1. 双 Worker 物理拓扑与路由边界

生产环境采用**数据面 / 控制面物理拆分**的双 Worker 架构，共享同一套 D1 / KV / R2 / AE / DO 资源：

```
用户 / 流量源 / 联盟回传 / 管理端浏览器
          │
          ▼  https://p.isuyee.com（Custom Domain，唯一公网入口）
┌──────────────────────────────────────────────────────────────────────┐
│ Worker A：keitaro-benchmark-cf（wrangler.jsonc → src/index-click.ts） │
│ · 角色：极致瘦身的数据面（无 zod、无管理路由、无报表、无 Cron）            │
│ · Placement：边缘就近（local-colo，严禁开启 Smart Placement）           │
│ · 静态资产：run_worker_first: ["/*", "!/assets/*", ...] 零调用直出      │
│ · 直处理路由：/c/* · /click_api/* · /cta/* · /lp* · /api/postback      │
│             /api/health · /__livecfg/serve                           │
│ · 命名入口：IpdbSnapshot（cache: enabled + cross_version_cache）       │
│ · 托管 DO 类：UniqueShard · GlobalUniqueShard · ClickContextShard     │
│ · 包体积门禁：npm run check:worker-a（minified ≤ 700 KiB，零 zod）     │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ Service Binding: env.ADMIN_WORKER
                                │（仅未命中的控制面 / SPA 路径转发）
                                ▼
┌──────────────────────────────────────────────────────────────────────┐
│ Worker B：keitaro-benchmark-admin（wrangler.admin.jsonc →            │
│          src/index-admin.ts → src/app.ts）                            │
│ · 角色：控制面 + 管理端 SPA + 报表 + 对外 API + Cron 唯一执行者         │
│ · Placement：Smart Placement（placement: { mode: "smart" }，贴近 D1）  │
│ · 转发路由：/ · /login · /api/admin/* · /api/report* · /api/stats      │
│             /api/dashboard · /api/attribution · /api/branding         │
│             /api/runtime · /api/rum · /api/v1/* · /t/e · /api/callbacks│
│ · Cron 唯一归属：triggers.crons = ["*/5 * * * *"]                     │
│ · 静态资产：env.ASSETS（负责 SPA index.html + CSP + EDGE_FP_INJECTION）│
└──────────────────────────────────────────────────────────────────────┘
```

### 关键不变量
1. **零功能损失**：拆分前后 302 跳转、Bot 识别、代理 IP 判定、IP 质量评分、Flow 过滤/权重/粘性/容量、Landing/CTA、S2S 回传原子账本、管理端全部能力保持 100% 完整。
2. **预览 / 本地 E2E 兜底**：当非生产环境未绑定 `ADMIN_WORKER` 时，`src/app-click.ts` 会按 PR #1905 语义对 SPA 路由回退至 `env.ASSETS`（生产环境 `ADMIN_WORKER` 始终已绑定）。
3. **DO 宿主归属**：`UniqueShard`、`GlobalUniqueShard`、`ClickContextShard` 的类定义与 SQLite migration 仍由 Worker A（`wrangler.jsonc`）托管，Worker B 通过 `script_name: "keitaro-benchmark-cf"` 跨 Worker 引用，**严禁改名或重复声明 migration**。

---

## 2. 参数、绑定与 Secret 归属（防错配清单）

> 以下清单针对历史上最容易踩坑的「单/双 Worker 错配」问题逐项锁定归属。改动任何一项前必须先核对 `wrangler.jsonc` 与 `wrangler.admin.jsonc`。

| 配置项 / 绑定 | 归属 Worker | 正确值 / 规则 | 错配后果与防坑说明 |
|---|---|---|---|
| `triggers.crons`（`*/5 * * * *`） | **仅 Worker B** | 只在 `wrangler.admin.jsonc` 声明 | 若两处同时配置会造成 Cron 双重执行（重复 rollup / 重复出站派发）；若两处都漏配则汇总与 IPDB 周更停止 |
| `routes`（`p.isuyee.com`） | **仅 Worker A** | 只在 `wrangler.jsonc` 声明 | Worker B 不直挂自定义域，仅经 Worker A 的 `ADMIN_WORKER` Service Binding 接流量 |
| `services: [{ binding: "ADMIN_WORKER" }]` | **仅 Worker A** | 指向 `keitaro-benchmark-admin` | 缺失会导致管理端与报表返回 404 |
| `placement` | **仅 Worker B** | Worker A **不配置**（保持边缘就近）；Worker B 设 `{ "mode": "smart" }` | 若误在 Worker A 开 Smart Placement，全球点击会被转发到美西 D1 附近，直接击穿 302 P95 < 200ms |
| `ASSETS`（`dist/client`） | **A 与 B 必须同版同步** | 经 `node ops/run.mjs deploy prod --yes` 使用**同一份 `dist/client`** 同步发布 A 与 B | 若只发 Worker A 不发 Worker B（或两端构建 Vite 版本不同），Worker B 的 `index.html` 引用旧 JS/CSS 哈希，Worker A 资产层找不到文件会回落返回 `200 text/html`，导致**后台白屏无登录界面**（PR #1906 已固化自动同步发布） |
| `ADMIN_PASSWORD` / `JWT_SECRET` | **必须以 Worker B 为准（建议双端同步）** | 登录鉴权 `/api/admin/auth/login` 由 Worker B 执行 | 只改 Worker A 的 `ADMIN_PASSWORD` 不会影响登录；修改管理员密码或 JWT 密钥时务必同步更新 `keitaro-benchmark-admin` |
| `CLICK_TOKEN_SECRET` / `POSTBACK_SECRET` / `CAPI_ENCRYPTION_KEY` / `FEISHU_*` | **双端同步** | 跨 Worker 验签与加解密密钥保持完全一致 | 仅改单端会导致 CTA token、回传验签或管理端模拟与点击端不一致 |
| `CLICK_CONFIG_CACHE_TTL` | **双端一致（单一 TTL）** | 当前 `300`（支持 Flagship `runtime-tunables` 热调） | 路由配置、Landing HTML、Offer 容量共用同一 TTL，严禁新增平行 TTL 开关 |
| `CLICK_CONFIG_L1_SNAPSHOT` | Worker A | `on`（回滚：`off`） | 开启后冷 isolate 用 1 次 colo-local Cache API 读拿快照；配置更新靠版本 bump + selector 秒级重验收敛 |
| `CLICK_CONFIG_KV_CACHE_TTL_SEC` / `CONFIG_SELECTOR_EDGE_TTL_SEC` | 双端一致 | `86400` / `30` | 内容键含 `version+epoch` 可长缓存 24h；selector 边缘 TTL 30s 决定全球编辑传播上界（实测平均 12.45s、最大 17.90s） |
| `CLICK_IPDB_READ_MODE` | Worker A | `flat` | 使用 `IpdbSnapshot` 命名入口读取 `ipdb:flat:v4` 二进制快照 |
| `OUTBOUND_ATTRIBUTION_MODE` | Worker A | `defer`（回滚：`sync`） | 归因 stub 与写 DO 全走 `waitUntil()` 异步，302 热路径零同步 DO 开销 |
| `CLICK_KERNEL_MODE` | Worker A | 当前 `canary`（`CLICK_KERNEL_CANARY_CAMPAIGNS`） | 仅控制纯内核（`src/core/click-kernel/`）灰度范围，与 `livecfg:v3` / `ipdb:flat:v4` 无关；`livecfg:v3` 对所有 Campaign 全量生效 |
| `EDGE_FP_INJECTION` | Worker B（生效侧） | `true`（回滚：`false`） | 由 Worker B `src/app.ts` 的 `hydrateSpaHtml` 注入 `window.__DSH_INITIAL__` |

---

## 3. 单轨解耦缓存协议：`livecfg:v3`

Issue #1899 Stage 3（PR #1902）彻底移除了旧的 40 KB 级单体 Campaign 全量缓存（`livecfg:v2`），采用**无双轨并存**的单轨解耦共享块结构（源码：`src/lib/live-config-cache/shared-blocks.ts`、`shared-blocks-store.ts`、`snapshot-fast-path.ts`）：

1. **三类块物理分离**：
   - `GlobalRulesBlockV3`：全局共享规则（全局 IP/UA Bot 清单、共享过滤配置等），全站只存一份。
   - `SharedFlowBlockV3`：按内容 128-bit 同步哈希（`contentHashV3`）寻址的收藏/共享 Bot 防护 Flow 块；多个 Campaign 挂载同一收藏 Flow 时共享同一缓存块，零重复序列化。
   - `CampaignDecisionBlockV3`：仅保留点击裁决所需的精简字段（Offer URL、Flow 过滤条件、权重、引用的 `SharedFlowBlockV3` 哈希与全局块版本），实测生产 11 个活跃 Campaign 平均单条体积从 ~38 KB 降至 ~2.2 KB（**-94.1%**），总缓存体积 **-85.4%**，决策一致性 0 diff。
2. **发布与读取不变量**：
   - **写入顺序**：先发布共享块（`GlobalRulesBlockV3` / `SharedFlowBlockV3`），再发布 `CampaignDecisionBlockV3`，并配写侧 singleflight 与半 TTL 去重（读 miss 自愈），杜绝读到悬空引用。
   - **热路径零回源**：点击热路径按 `isolate memo → colo-local L1 快照 → KV` 读取；后台配置编辑通过 selector 版本 bump 触发跨 PoP 秒级失效与重验。
   - **异步持久化接缝（`ClickEventSink`）**：`src/lib/click-event-sink.ts` 将点击落盘抽象为独立接口（当前默认实现 `DirectAeClickSink`），所有非裁决所需的上下文补齐与 AE 写入全部在 `c.executionCtx.waitUntil()` 异步执行，不阻塞 302 首跳。

---

## 4. 紧凑二进制 IPDB：`ipdb:flat:v4` 与规则驱动门控

Issue #1899 Stage 1（PR #1900）将点击热路径 IPDB 读取从 JSON（`ipdb:flat:v3`）升级为紧凑二进制格式（`ipdb:flat:v4`）：

- **物理隔离**：`IpdbSnapshot` 命名入口（`src/entrypoints/ipdb-snapshot.ts`）使用独立路径 `/__ipdb/flat-bin`（读取 `IP_DB_CACHE` KV 中的 `ipdb:flat:v4` / `ipdb:flat:v4:meta` / 分代键，实测体积 ~221 KB）与旧路径 `/__ipdb/flat`（`ipdb:flat:v3` JSON）完全隔离；`cross_version_cache: true` 按 URL 键缓存，**不会**将 v3 与 v4 混用。
- **O(1) 校验与按需加载**：`IpdbSnapshot` 启动校验采用 O(1) 二进制头部检查；点击热路径采用**规则驱动门控**（`t0FlatPrefetch`）——只有当目标 Campaign / Flow 实际配置了需要 IPDB 的判定规则（如代理 IP / IP 质量 / Bot IP 规则）时才加载 IPDB，未配置规则的 Campaign 直接跳过零开销。
- **定时更新**：IPDB 周期重建任务由 **Worker B** 的 `*/5 * * * *` Cron 按 `IPDB_REBUILD_INTERVAL_HOURS`（默认 `168` 小时 = 每周）自动驱动，写新分代键并切换 meta，避免热路径停顿。

---

## 5. 发布、验证与实测基线

### 5.1 标准发布与防漂移检查
- **唯一发布入口**：在干净 `exact-main` 上执行 `node ops/run.mjs deploy prod --yes`（授权阻塞场景可加 `--bypass`）。
- **双 Worker 同步**：`ops/run.mjs` 在 Worker A 受保护发布与健康核验通过后，自动调用 `ops/scripts/dev/sync-admin-worker-deploy.mjs` 使用同一份 `dist/client` 发布 Worker B。
- **包体积与静态门禁**：本地交付前必须通过 `npm run lint`、`npm run typecheck`、`npm run check:worker-a`（Worker A minified `<= 700 KiB` 且 0 `zod`）。

### 5.2 2026-12-25 生产实测基线（符合 `AGENTS.md §5` 四要素）
- **基线 commit**：`7228cb7c`（Worker A `4a5adf9e` + Worker B `e2345830`）
- **核对日期**：`2026-12-25`
- **观测口径**：① 客户端真机 Chromium 经 Clash `GLOBAL` 切换 6 大洲节点（`HKG / NRT / SIN / LAX / FRA / SYD`）实测 `/c` 302 首跳与中途改配全球传播；② Cloudflare GraphQL Workers 指标（Worker A `keitaro-benchmark-cf`）
- **样本量与冷热分组**：
  - **包体积**：Worker A unminified `2,870.53 kB → 1,159.18 kB`（**-59.6%**），minified `611.3 KiB`（0 `zod`）。
  - **清缓存后冷启动 Warmup（6 PoP × 1 击 = 6 样本）**：Min `231 ms` / Avg `331 ms` / Max `449 ms`（100% 302）。
  - **全球 6 PoP 暖稳态（6 PoP × 4 击 = 24 样本）**：Worker 侧 Min `0 ms` / Avg `19.3 ms` / Max `73 ms`（100% 302）。
  - **纯暖稳态 50 击窗口（CF GraphQL，50 样本）**：CPU P50 `6.34 ms`、CPU P90 `9.45 ms`、CPU P99 `46.37 ms`、请求持续时间 P99 `84.17 ms`（较 24h 旧基线 `441.88 ms` 下降 **-81.0%**）。
  - **配置热更新全球收敛（Campaign 64 / Flow 89 中途修改 URL + `keyword` 过滤，6 PoP 轮询）**：`6/6` PoP 全部收敛，Min `5.45 s` / Avg `12.45 s` / Max `17.90 s`，规则生效与回滚 100% 一致。
