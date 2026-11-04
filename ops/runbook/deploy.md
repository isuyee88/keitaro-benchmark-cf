# ops/runbook/deploy.md —— track 仓（keitaro-benchmark-cf）部署/运维手册

> 生产部署唯一入口 = `node ops/run.mjs`（staging 先行 → prod promote 仅当 staging 全绿）。
> 裸 `wrangler deploy` 被 `.claude/hooks/pre-tool-use.js` 硬拦；`wrangler.jsonc` 里的资源 id 必须在下方 §3 填真实值后才能 deploy。

---

## 1. 环境

| 环境 | 域名/入口 | 用途 |
|---|---|---|
| staging | `https://keitaro-benchmark-cf.staging.suyee88.workers.dev`（workers.dev 子域） | 链路证明 + AE 入账 + TTFB 真值 |
| prod | `p.isuyee.com/*`（自定义域） | 生产流量（**高风险**，staging 全绿后才绑） |

- 单 worker `keitaro-benchmark-cf`，`ENVIRONMENT` var 切 staging/prod（`--var ENVIRONMENT:<env>`），避免资源 id 翻倍。
- 账户：`d1215a30-b84b-673e-f036-7010b0e78c10`（Suyee88@163.com's Account）。zone：`isuyee.com`（`12a2e6ec-4888-6c15-5720-137cc99f9565`，active）。

## 2. 云资源（CF API 实测，2026-11-04）

| 资源 | 标识 |
|---|---|
| D1 `keitaro-benchmark-db` | `3f392432-adad-40b5-8203-d2ee2c8e7c0b`（WNAM；本地已 apply 0000–0003，远程未 apply） |
| KV `keitaro-benchmark-domain-config` | `4dd7c7a4a2aa47a7856cd2b2d64dae80` |
| KV `keitaro-benchmark-landing-page-cache` | `a9ea09ebb81d47b6a3183f52768c7a01` |
| Worker `keitaro-benchmark-cf` | 待首部署（无既有同名冲突） |
| AE dataset `keitaro_click_events` | 首次 `writeDataPoint` 自动建 |
| Analytics SQL binding | `analytics: { binding: "ANALYTICS_SQL" }`（Wrangler ≥4.145 ✓） |

## 3. 部署前置：wrangler.jsonc 填真实 id

把 `database_id`、两个 `kv_namespaces.id` 的 PLACEHOLDER 替换为 §2 真实值；若加 Analytics SQL，追加：

```jsonc
"analytics": { "binding": "ANALYTICS_SQL" }
```

`node ops/run.mjs deploy staging` 会自检（仍含 PLACEHOLDER 则退出码 10）。

## 4. staging 部署（中风险，开发验证）

```bash
node ops/run.mjs deploy staging   # 含 typecheck+test 门禁 → wrangler deploy --var ENVIRONMENT:staging
node ops/run.mjs health https://keitaro-benchmark-cf.staging.suyee88.workers.dev   # 期望 /api/health 200
```

验证项（M3.1 判据）：
- `GET /api/health` → 200
- `/c/:token` → 302（需先 seed KV offer + 构造合法 ct3 token）
- AE `keitaro_click_events` 有真实入账（`ops/scripts/dev/ae-report.mjs`）

远程 D1 迁移：
```bash
node ops/run.mjs d1 migrate staging   # = wrangler d1 migrations apply --remote --env staging
```
> 远程 D1 写/迁移为已授权操作（用户 2026-11-04 显式授权 M3 staging 工作）。prod 迁移需另行确认。

## 5. prod promote（高风险，staging 全绿后人工）

```bash
node ops/run.mjs deploy prod         # 交互确认 prod-ok → wrangler deploy --var ENVIRONMENT:prod
```

自定义域绑定（单独、人工、高风险——红线 3，仅 staging 全绿后）：
```bash
wrangler domains add keitaro-benchmark-cf --zone-id 12a2e6ec-4888-6c15-5720-137cc99f9565 p.isuyee.com
```
> 该命令为**问询级**，不会自动执行；须 staging 全绿 + 人工 approve。

## 6. 回滚路径

- 版本回退：`wrangler rollback <version-id>`（hook 会 ask；按数据/流量异常硬信号判定后人工执行）。
- 自定义域解除：`wrangler domains delete keitaro-benchmark-cf <domain>`（高风险，人工确认）。

## 7. 生产密钥

- `.dev.vars` 是本地密钥（git 忽略）；生产密钥由 `wrangler secret put` 配置（**本会话用户已总授权**，仍逐个执行、不打印值）。
- FE4 起管理侧需要三项：

```bash
# 每项交互输入值（或走 CI secret 注入），不要把值写进命令行历史
npx wrangler secret put ADMIN_USERNAME
npx wrangler secret put ADMIN_PASSWORD      # 强口令，≥16 字符
npx wrangler secret put ADMIN_JWT_SECRET    # ≥32 字节随机串（openssl rand -base64 48）
```

- 缺失或 `ADMIN_JWT_SECRET` <32 字符时，login 与全部 `/api/admin/*` 均 **500 fail-closed**（不放行、不退化）。
- 轮换 `ADMIN_JWT_SECRET` 会使已签发 token 全部失效（12h TTL 自然到期或强制重登），属预期。
- 本地 `.dev.vars` 示例键名（值仅本地开发用，不入库、不写文档）：

```text
ADMIN_USERNAME=...
ADMIN_PASSWORD=...
ADMIN_JWT_SECRET=...
```

- 部署后验证：`ADMIN_USERNAME=… ADMIN_PASSWORD=… node ops/scripts/dev/admin-auth.mjs`（经代理），断言 login 200 / 坏口令 401 / 无 token 401 / 带 token 200。

## 8. 分层缓存与 Tiered Cache（PERF1）

**现状（2026-11-04）**：代码已按 `docs/perf-ssr-plan.md` §6.1 输出分层缓存头，但**边缘缓存未启用**——`wrangler.jsonc` 无 `cache.enabled`，`workers.dev` 也没有 zone 可配 Tiered Cache。不要把 `s-maxage` 当成已生效收益。

**启用前置**
1. Worker 绑定自定义域（高风险操作，需人工确认）：`wrangler.jsonc` 的 `routes` 加 `{ "pattern": "track.example.com", "custom_domain": true }`，部署后验证 HTTPS 与静态资源头。
2. 用 staging 先跑 7 天，记录：边缘命中率、KV 读次数、AE 查询次数、Worker 请求数、账单。
3. 成本门：若静态资源开始按 Worker 请求计费且增幅 > 10%，不开启 Workers Caching。

**启用 Tiered Cache（zone 级；大陆需代理）**

```bash
export HTTPS_PROXY=http://127.0.0.1:7897
ZONE_ID=<zone_id>
curl -sS -X PATCH "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/argo/tiered_caching" \
  -H "Authorization: Bearer $CF_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"value":"on"}'
curl -sS -X PATCH "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/cache/tiered_cache_smart_topology_enable" \
  -H "Authorization: Bearer $CF_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"value":"on"}'
```

**验证**：`curl -sSI https://track.example.com/api/stats/summary | grep -i 'cf-cache-status\|cache-control'`（首次 MISS，重复请求观察 HIT；鉴权/点击路径必须始终 `no-store`）。

**回滚**：同 API 置 `{"value":"off"}`，或 dashboard → Caching → Tiered Cache 关闭。关闭后 `s-maxage` 仅作为无效头，不影响源站正确性。

**注意**：Cache API（`caches.default`）与 Tiered Cache 的 `cache.put` 不兼容，本仓不使用 Cache API；报表合并回源由 KV `AE_STATS_CACHE` 承担。

## 9. 破坏性操作归类（对全局 CLAUDE.md §4.1 的映射）

| 操作 | 级别 | 处置 |
|---|---|---|
| `node ops/run.mjs deploy staging` | 中风险 | settings allow 直跑 |
| `node ops/run.mjs d1 migrate staging` | 中风险（远程写） | settings allow 直跑（用户已授权 M3） |
| `node ops/run.mjs deploy prod` | 高 | settings ask + 交互 prod-ok |
| `node ops/run.mjs d1 migrate prod` | 高 | settings ask |
| `wrangler secret put` / 自定义域绑定 / `git push` | 高/问询 | 均 ask，需人工确认 |