# M3：云资源 + 部署实测 + 归因/报表并行

> 状态：**staging + prod 均已交付（2026-11-04）**，云端 M3.1–M3.5 实测通过；`p.isuyee.com` 已绑定并实测 8/8。前置 M2 = commit 78c86af（on main，已 push）。
> 用户拍板：① 现在建 staging/prod 云资源 + 部署 + 真实测量；② 归因落库与报表**并行拆儿子里程碑**。
> M2 红线延续：不建 conversions 真表（延 M4）、不裸 `wrangler deploy` 直发生产、token 只带引用 id、D1 写/rm/`git push` 先问询、不手改 @generated。

---

## 1. 需求澄清（结合子）

- **为什么现在**：M1/M2 全在 `--local` 验证，clickId/offer/KV 均为本地占位；90-PLAN §7 三条 Open（生产域名、staging/prod 资源 ID、Cloudflare API 401）当前只剩前两条未闭环。用户要的是"真值=云端实测"，本地 T02 的 p100 判据因单进程并发失真，**归云端复用**（memory: m2-delivered-and-cloud-decision）。
- **最终目的**：把部署/测量这条埋在最深的链路先打通——云资源齐全 + 能 deploy + TTFB 真值 <300ms；归因与报表在其上并行推进，互不阻塞。
- **命中职能面**：技术轴=平台基建（deploy/资源/binding）+ 后端（AE 查询/落库/报表）；业务轴=投流归因（click↔conversion）+ 内容/LP（落地页对应报表维度）。两轴都要落具体子任务（见 §6）。

## 2. 已建 / 将建云资源（状态表）

| 资源 | 状态 | 标识 | 来源 |
|---|---|---|---|
| D1 `keitaro-benchmark-db` | ✅ 已迁移 | uuid `3f392432-adad-40b5-8203-d2ee2c8e7c0b`（WNAM）；远程 0000–0006 已 apply，schema `1.4.0`（M5 增 `click_stats_hourly` / `rollup_runs`） | `wrangler d1 migrations list/apply --remote` 实测 |
| KV `keitaro-benchmark-domain-config` | ✅ 已建/已 seed | id `4dd7c7a4-a2aa-47a7-856c-d2b2d64dae80`；`offer:offer-1` 云端已写（仅冒烟用） | CF API 实测 |
| KV `keitaro-benchmark-landing-page-cache` | ✅ 已建 | id `a9ea09eb-b81d-47b6-a318-3f52768c7a01` | CF API 实测 |
| Worker `keitaro-benchmark-cf` | ✅ 已部署 prod | `https://keitaro-benchmark-cf.suyee88.workers.dev` + `https://p.isuyee.com`；2026-11-04 版本 `3a1a5b7f-3ea4-448e-9956-774f1bec8a36`（M5 Cron 汇总版） | `ops/run.mjs deploy prod` 实测 |
| DNS `p.isuyee.com` | ✅ 已绑定 | Workers 自定义域（`wrangler.jsonc` → `routes: [{pattern:"p.isuyee.com", custom_domain:true}]`，deploy 自动建 DNS） | 部署日志 + CF API 路由实测 |
| AE dataset `keitaro_click_events` | ✅ 已入账 | 云端 click 写入后 `/api/report` 返回真实 clicks>0 | `ae-report.mjs` 实测 |
| Analytics SQL binding `analytics` | ✅ 已生效 | Worker 内免 token 查 AE；五维/时间桶查询均 200 | `ae-dim-report.mjs` / `ae-timeseries.mjs` 实测 |

**账户/zone 证据**：`wrangler whoami` 账户 `d1215a30-b84b-673e-f036-7010b0e78c10`；zone 列表截图见本目录（isuyee.com / suyee.org active）。

### 2.1 staging 实测证据（2026-11-04）

| # | 命令 | 真实结果 |
|---|---|---|
| D1 远程迁移 | `node ops/run.mjs d1 migrate staging` | 0003/0004 apply ✅；`/api/health` db=`1.3.0` |
| 部署 | `node ops/run.mjs deploy staging` | exit 0；Worker Startup 26 ms；Version `89cdc951-aada-412f-bc81-8c12bf9aaf88`；bundle PASS 113.44 kB/120 |
| M3.1 健康 | `node ops/scripts/dev/cloud-health.mjs` | `/api/health` 200 `{status:ok,environment:staging,db:1.3.0}` PASS |
| M3.2 点击 TTFB | `N=200 CONC=20 node ops/scripts/dev/hit-click-cloud.mjs` | `/c` 302；p50=48 / p95=58 / p99=69 / **p100=93 ms**（<300）PASS |
| M3.3 AE 报表 | `node ops/scripts/dev/ae-report.mjs` | `/api/report?campaign=camp-1` 200，clicks=797、uniques=7 PASS |
| M3.5 五维 | `node ops/scripts/dev/ae-dim-report.mjs` | offer/campaign/flow/landing/source 全 200 且 clicks>0 PASS |
| 时间桶 | `node ops/scripts/dev/ae-timeseries.mjs` | hour/day 均 200、bucket 形状正确 PASS |
| M3.4 归因读 | `node ops/scripts/dev/ae-match-click.mjs` | matched=true，offer/landing 回查一致 PASS |
| 鉴权 | `node ops/scripts/dev/admin-auth.mjs` | login 200 / 坏口令 401 / anon 401 / forged 401 / authed 200 PASS |
| 转化真写 | `node ops/scripts/dev/pb-real-write.mjs` | 坏 key 401；有效 200 inserted=true；重复 200 inserted=false changes=0；rejected 归一 PASS |
| 转化闭环 | `node ops/scripts/dev/attribution-e2e-cloud.mjs` | /c 302 → postback `attribution:updated` → `/api/attribution` matched=true 且 conversion 字段一致 PASS |

- 生产密钥：`CLICK_TOKEN_SECRET` / `CLICK_TOKEN_SECRET_PREVIOUS` / `POSTBACK_KEY` 原已配置；本次补配 `ADMIN_USERNAME` / `ADMIN_PASSWORD` / `ADMIN_JWT_SECRET`（只报名字，不落值）。

### 2.2 prod 绑定与实测证据（2026-11-04）

- 部署：`node ops/run.mjs deploy prod`（输入 `prod-ok`），当前版本 `3a1a5b7f-3ea4-448e-9956-774f1bec8a36`（M5 汇总版，cron `7 * * * *`）；`p.isuyee.com` 自定义域由 `wrangler.jsonc` 的 `routes` 自动绑定。
- **单 worker 事实**：staging 与 prod 是同一个 Worker（仅 `ENVIRONMENT` var 不同）、同一个 D1 库。prod 部署后 workers.dev 也返回 `environment:"prod"`；再执行 `deploy staging` 会把两个入口都改回 staging 标签。staging 只验证链路，**prod 绑定后不应再用 staging 入口覆盖**。
- 边缘拦截：`p.isuyee.com` 初始被 zone 托管规则集（Cloudflare Managed Ruleset 的 managed_challenge，分数阈值 25）拦截 `/api/*`、SPA HTML 与静态资源（`cf-mitigated: challenge`，403 "Just a moment..."）。已把 zone 自定义规则（`http_request_firewall_custom`，rule id `62073e44…`）的 skip（`http_request_firewall_managed` + `http_request_sbfm`）扩展到 `http.host eq "p.isuyee.com"`，规则集版本 v51。该规则为**仅新增 OR 条件**，未删除/未收紧既有规则。

| # | 命令 | 真实结果 |
|---|---|---|
| 生产只读验收 | `node ops/scripts/dev/prod-verify.mjs` | **PASS 8/8**：health `200 {env:prod, db:1.3.0}`；SPA 深链 `/reports/conversions` 200 + `<div id="root">`；静态资源 200；匿名 `/api/admin/conversions` 401 `no-store`；login 200；`/me` 200 `sub=admin` `no-store`；带 token conversions 200 `no-store`；`/c` 302 |
| 生产点击 TTFB | `CLICK_BASE=https://p.isuyee.com N=200 CONC=20 node ops/scripts/dev/hit-click-cloud.mjs` | p50=50 / p95=70 / p99=92 / **p100=107 ms**（<300）PASS，n=200/200 |
| 生产转化闭环 | `CLICK_BASE=https://p.isuyee.com node ops/scripts/dev/attribution-e2e-cloud.mjs` | `/c` 302 → postback `attribution:updated` → `/api/attribution` matched=true，conversion 字段一致 PASS |
| 测试行清理 | `wrangler d1 execute … --remote` | 删除 `conv-e2e-%` / `e2e-attr-%` 后 e2e 计数归 0（`conversions` 余 6 行为早前人工验证数据） |

- 首次生产 TTFB 采样本 193/200（代理偶发 TLS reset），按判据如实记 FAIL；复跑 200/200 后 PASS。p100 的两次真值为 142 / 107 ms，均 <300。
- 新增可重复验收脚本 `ops/scripts/dev/prod-verify.mjs`（只读：不发 postback、不写 D1，仅一次 `/c` 点击落 AE）。

## 3. 部署链路设计（staging 先行，prod promote）

部署入口已落地：`ops/run.mjs` + `ops/runbook/deploy.md`（禁裸 `wrangler deploy`）；CLAUDE.md 全局要求「生产部署走各仓 ops/runbook 入口」。

**单 worker + ENVIRONMENT var 切环境**（不拆两个 worker，避免资源 ID 翻倍与 metric 分裂）：

- `wrangler.jsonc` 填入三处真实资源 id（`database_id`、两个 `kv_namespaces.id`），移除 PLACEHOLDER。
- `ENVIRONMENT` var：staging=`"staging"` / prod=`"prod"`，由部署命令显式覆盖（`--var`）。
- **staging 不给自定义域**，用 workers.dev 子域 `keitaro-benchmark-cf.staging.<subdomain>.workers.dev` 证明链路 + AE 入账 + TTFB；**prod 才绑 `p.isuyee.com/*`**。
- 破坏性判据：
  - `wrangler deploy` 到 staging（workers.dev）＝中风险，走 runbook + 权限 ask。
  - `wrangler secret put`（生产密钥）＝**提交前问询**（M2 红线）。
  - 绑 `p.isuyee.com` 自定义域＝高风险，**先 staging 全绿再 approve**。
  - D1 `migrations apply --remote`、KV 写、`git push`＝各自先问询。

```
staging:   wrangler deploy --var ENVIRONMENT:staging        → workers.dev 验证
promote:   wrangler deploy --var ENVIRONMENT:prod + custom domain p.isuyee.com/* → p.isuyee.com 验证
```

## 4. AE 查询链路（报表引擎核心）

- **入口**：Analytics SQL binding（`wrangler.jsonc` 加 `"analytics": { "binding": "ANALYTICS_SQL" }`）——Worker 内直接 `env.ANALYTICS_SQL.query()`，免账户 token，binding 自动带账户 scope（官方文档 Analytics SQL binding）。备选 = `POST analytics_engine/sql`（需 Account Analytics Read token，仅退化路径）。
- **查询姿势（AE 自适应采样，必须加权）**：
  ```sql
  SELECT index1 AS campaign,
         blob2 AS offerId,
         SUM(_sample_interval * double1) AS uniques  -- double1=isUnique（d1）
  FROM events.analyticsEngine."keitaro_click_events"
  WHERE timestamp >= $start            -- 必须时间下界（SQL API 强约束）
  GROUP BY index1, blob2
  ```
  成本/单值加权用 `SUM(_sample_interval*double)`；去重不能靠 `COUNT(DISTINCT blob1)`（自适应采样下 rejected/distinct 受限），唯一性靠 `SUM(_sample_interval*double1)`（d1=isUnique）。
  点击↔转化关联：`WHERE blob1 = 'clickId'`（b1=clickId）回查单条；转化计数靠 M4 conversions 表 `ON CONFLICT`。
- **已知约束**：单数据集查询；AE 保留期 3 个月（90-PLAN §6 记，精确号 `[未验证]`），rollup 永久。

## 5. 归因落库方案（提前落地，不属于 M4）

M4 才建 conversions 真表 + postback 幂等真写。但**click↔conversion 的归因查询链路在 M3 可落地**：AE 已是点击唯一真源，clickId 作关联键即可回查。M3 归因子线 = AE 查询 + D1 转化映射表的**查询封装**（读模型），写入仍延 M4。避免重复造轮子：M3 不建写表，只建读链路 + 幂等 URL 语义（沿用 postback 现状占位）。

## 6. 里程碑拆解（两条并行子线）

**技术轴 — 平台基建 + 后端**：
| 子里程碑 | 可验证交付物 | 继续/调整/终止判据 |
|---|---|---|
| M3.1 部署通道 | `.dev.vars` 密钥就位 + wrangler.jsonc 真 id + ops/runbook/deploy.md + staging deploy 后 workers.dev `/api/health` 200、`/c` 302 | staging 全绿→进 prod promote；AE 0 入账→停查链路 |
| M3.2 云端实测 | `ops/scripts/dev/hit-click.mjs` 打 **workers.dev → p.isuyee.com**，报 p50/p95/p99/p100，断言 p100<300ms | 云 p100<300ms→T02 闭环；≥300ms→回 M2 判据重审（90-PLAN §5） |
| M3.3 AE 报表读引擎 | ANALYTICS_SQL binding + `src/lib/report.ts` 单条 campaign 加权 SQL；脚本出按 offer/country/device 维度 | 能跑出真实入库行数>0；采样加权口径对→续；查不出→停 |

**业务轴 — 归因 + 内容/落地页**：
| 子里程碑 | 可验证交付物 | 继续/调整/终止判据 |
|---|---|---|
| M3.4 归因读模型 | clickId 回查 AE 单条 + D1 转化映射读封装（无写）；postback 维持占位 | 能回查每 clickId 的 offer/landing 归属；不能→停 |
| M3.5 报表维度定价 | 按 offer/campaign/flow/landing/source 五维 SQL 模板，合并刷新缓存（ae-stats-cache 沿 90-PLAN §6） | 各维 SUM 加权正确；维度缺失→补槽或文档豁免，不造假 |

## 7. 验收与度量（测试脚本一一对应）

- 每子里程碑一枚 ak builtin script（复用 `ops/scripts/dev/*` 风格）：
  - M3.1→ `ops/scripts/dev/cloud-health.mjs`（curl workers.dev /api/health + /c 302）
  - M3.2→ 复用 `hit-click.mjs`（env `CLICK_BASE=<workers.dev|p.isuyee.com>`），断言退出码 0
  - M3.3→ `ops/scripts/dev/ae-report.mjs`（ANALYTICS_SQL 跑一条真实 campaign 加权 SQL，断言 SUM>0）
  - M3.4→ `ops/scripts/dev/ae-match-click.mjs`（WHERE blob1=clickId 回查）
- 门禁：vitest 全绿 + tsc 0 + husky 过 + 上列脚本实跑留痕（命令+输出+退出码）。
- KPI 基线：云端 TTFB p100<300ms（用户定锚，90-PLAN §5）；后端/API 报 p95+错误率（无柱线先测，不硬阻断）。

## 8. 范围红线（违反即停）

1. 不裸 `wrangler deploy` 直发生产——一律走本仓 ops/runbook + staging 先行。
2. M3 不建 conversions 真表、不改 postback 真写（延 M4）。
3. `wrangler secret put`（生产密钥）/ D1 `migrations apply --remote` / KV 写 / `git push` / 绑 p.isuyee.com 自定义域——先问询。
4. 不手改 @generated（worker-configuration.d.ts）。
5. token 只携带引用 id，不携带 destination（防 open-redirect）。
6. 不写本地绝对路径 / secret / 真 token 入库。

## 9. 关联

- 本计划输入：docs/90-PLAN.md（§4.2/4.3/6）、docs/m2-plan.md（红线）、ops/scripts/dev/*、wrangler.jsonc、src/*。
- Cloudflare 官方出处：Analytics SQL binding、SQL API（workers/analytics-engine/sql-api）、wrangler configuration（analytics_engine_datasets / analytics）。