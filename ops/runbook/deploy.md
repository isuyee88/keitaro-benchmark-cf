# ops/runbook/deploy.md —— track 仓（keitaro-benchmark-cf）部署/运维手册

> 生产部署唯一入口 = `node ops/run.mjs`（staging 先行 → prod promote 仅当 staging 全绿）。
> 裸 `wrangler deploy` 被 `.claude/hooks/pre-tool-use.js` 硬拦；`wrangler.jsonc` 里的资源 id 必须在下方 §3 填真实值后才能 deploy。

---

## 1. 环境

| 环境 | 域名/入口 | 用途 |
|---|---|---|
| staging | `https://keitaro-benchmark-cf.suyee88.workers.dev`（同一 Worker 的 workers.dev 入口） | 链路证明 + AE 入账 + TTFB 真值（**仅 prod 绑定前**） |
| prod | `p.isuyee.com`（Workers 自定义域） | 生产流量（已绑定，2026-11-04） |

- 单 worker `keitaro-benchmark-cf`，`ENVIRONMENT` var 切 staging/prod（`--var ENVIRONMENT:<env>`），避免资源 id 翻倍。
- ⚠️ **prod 绑定后 staging 部署不再隔离**：两个入口指向同一 Worker、同一 D1；`deploy staging` 会把 workers.dev 与 `p.isuyee.com` 的 `ENVIRONMENT` 同时改回 `staging`。prod 上线后如需预发验证，用 `wrangler versions upload` + preview URL，或另建独立 worker（规划中）。
- 账户：`d1215a30-b84b-673e-f036-7010b0e78c10`（Suyee88@163.com's Account）。zone：`isuyee.com`（`12a2e6ec-4888-6c15-5720-137cc99f9565`，active）。

## 2. 云资源（CF API 实测，2026-11-04）

| 资源 | 标识 |
|---|---|
| D1 `keitaro-benchmark-db` | `3f392432-adad-40b5-8203-d2ee2c8e7c0b`（WNAM；远程 0000–0006 已 apply，schema 1.4.0） |
| KV `keitaro-benchmark-domain-config` | `4dd7c7a4a2aa47a7856cd2b2d64dae80` |
| KV `keitaro-benchmark-landing-page-cache` | `a9ea09ebb81d47b6a3183f52768c7a01` |
| KV `keitaro-benchmark-ae-stats-cache` | `159092ab1d164db2862f776ddf1ee2ab` |
| Worker `keitaro-benchmark-cf` | 已部署；prod 版本 `3a1a5b7f-3ea4-448e-9956-774f1bec8a36`（M5 汇总版，cron `7 * * * *`） |
| AE dataset `keitaro_click_events` | 已入账 |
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
node ops/run.mjs health https://keitaro-benchmark-cf.suyee88.workers.dev   # 期望 /api/health 200
```
> ⚠️ prod 已绑定：除非明确要回退到 staging 标签，不要在生产期执行 `deploy staging`（见 §1）。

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

自定义域绑定（已落地，2026-11-04）：在 `wrangler.jsonc` 声明后随 deploy 自动建 DNS，无需 `wrangler domains add`：

```jsonc
"routes": [{ "pattern": "p.isuyee.com", "custom_domain": true }],
"workers_dev": true,   // 否则绑定自定义域后 workers.dev 会被关掉
"preview_urls": true,
```

> 绑定自定义域＝**问询级**；本次已获用户显式要求「与 p.isuyee.com 绑定」并在 staging 全绿后执行。
> 若改用命令方式，zone id 用 `12a2e6ec48886c155720137cc99f9565`（无连字符）。

### 5.1 边缘 WAF 例外（p.isuyee.com）

zone 托管规则集会对 `p.isuyee.com` 的 `/api/*`、SPA HTML、静态资源返回 Managed Challenge（403 `cf-mitigated: challenge`）。已在 zone 自定义规则（`http_request_firewall_custom`，规则 id `62073e449de44d5b830e1f5989b99e80`）的 skip 条件中追加：

```
or (http.host eq "p.isuyee.com")
```

skip 阶段 = `http_request_firewall_managed` + `http_request_sbfm`（规则集版本 v51）。排查命令：

```bash
node ops/scripts/dev/prod-verify.mjs   # 8/8；SPA/静态资源/API 均可达
```

> 该 host 的安全边界依赖应用层 JWT（`/api/admin/*`）+ postback key；托管规则仅对该 host 跳过，其余 host 不受影响。

#### 5.1.1 规则预算与顺序（2026-11-05 实测，改动前必读）

`http_request_firewall_custom` 入口 ruleset `28a77ebbed004fe1a095c39eb1a5abb4`（v51）实测 **6 条规则 / 5 条 enabled**；Free 档配额 `rulesets.firewall_custom_max_rules` = **5** ⇒ **预算已 5/5 用尽，剩余 0 条**。**新增任何规则前必须先腾出槽位。**

两条硬约束：

1. **顺序**：上面这条 skip 规则 `62073e449de44d5b830e1f5989b99e80` 位于 **index 3**，且携带 `ruleset: "current"` ⇒ **它之后的自定义规则对该 host 一律不执行**。任何要作用于 `p.isuyee.com` 的新规则**必须插到 index 3 之前**，API 侧显式传 `position`（`execute` 规则默认追加到末尾，会静默失效）。
2. **改前快照 + `dry_run`**：任何 create / patch / delete 先 `?dry_run=true` 预检，并保存改动前后的 entrypoint 快照；改完立即重跑下面的核对命令，断言 **enabled ≤ 5** 且新规则下标 **< 3**。

```bash
# 核对规则数与顺序（zone id 必须无连字符，连字符形式实测返回 HTTP 404 / code 7003）
curl -s -H "Authorization: Bearer $CF_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/zones/12a2e6ec48886c155720137cc99f9565/rulesets/phases/http_request_firewall_custom/entrypoint" \
  | jq '{total: (.result.rules|length), enabled: ([.result.rules[]|select(.enabled)]|length), order: [.result.rules[]|{id, enabled}]}'
```

> 判据用 **`enabled`** 而非 `total`：现状 `total=6 / enabled=5`，按 `total` 判会误报失败。disabled 规则是否占配额 `[未验证]`，实测确认前按"也占"保守处理。
> ⚠️ 现存违规：本 ruleset 中规则 `f85ad3540b744449a2f186486c908900` 的表达式内嵌了**明文密钥**，应轮换该密钥并改为 Worker 侧常量时间比较。密钥值不得写入任何仓库文件。
> 完整分析与处置方案见 `docs/cloudflare-integration-plan.md` §7.0.6 / §10.1 G5 / §12。

## 6. 回滚路径

- 版本回退：`wrangler rollback <version-id>`（hook 会 ask；按数据/流量异常硬信号判定后人工执行）。
- 自定义域解除：`wrangler domains delete keitaro-benchmark-cf <domain>`（高风险，人工确认）。
- workflow 文件变更 SOP（classicPCtoken 一次性凭据通道、直推告警处置）见 `ops/runbook/cicd.md` §1/§3（CI-2 #75）。

### 6.1 CI 自动通道（CI-5 #78 起，双通道之一）

**语义：确切 PR 的本地与云端证据全绿 = 一次性预授权**——`push main` 由 `.github/workflows/deploy.yml` 自动跑完整链，无需再走 `ops/run.mjs deploy prod` 的交互 prod-ok。手动通道（§5）保留不变，两通道并存。预授权 ≠ 无限授权，边界如下：

| 环节 | 约束 |
|---|---|
| 迁移 | 必须 expand-only。`expand-only-guard.mjs` 查远程 `d1_migrations` 名单算 pending 后 grep 禁改语句（`DROP TABLE` / `DROP COLUMN` / `RENAME` / `ALTER TABLE … DROP`），命中即 fail 中止，**未部署**转人工 |
| 发布前证据 | exact merge commit 必须关联已合并 main PR，其 head 的 local/preflight 与最新 verify/drift/preview-e2e 均成功；缺失、失败或正在重跑时，在迁移前阻断；另查 Git commit tree，最终生产树必须与已验证 head 树相同 |
| 迁移失败 | deploy 未执行（无新版本上线、旧版本原样在跑，**无需回滚**——切版本反而危险）；失败留痕 Issue 开出转人工（run 42209038855 实证：迁移失败路径原版无 Issue 无声红，CI-7 评审修正） |
| 验收 | `prod-verify.mjs`（BASE = `https://p.isuyee.com`）只读 8 项；runner 海外直连，须置 `PROXY_URL: ""` 显式禁代理 |
| 失败 | 部署后验收失败必须回滚：`wrangler rollback --yes`；部署前失败（guard/migrate/build）不回滚（新版本未上线），开 Issue 转人工。KPI-3 口径 = verify 开始 → rollback 完成（实测 **6s**，run 42199760587；runbook cicd.md §5 为准） |
| 失败留痕 | 任何失败（guard/migrate/deploy/verify）都开 `[ci-deploy]` Issue（标签 ops + defect；标签兜底防 `--label` 撞不存在标签致整步 exit 1——run 42209038855 历史根因），同 commit 重复失败按标题查重追加评论 |
| 互斥 | `concurrency: prod-deploy`（`cancel-in-progress: false`）——同一时刻仅一个生产部署；CI 在跑时手动 `run.mjs deploy prod` 排队等待，勿强插 |
| action 版本 | 全部第三方 action 按 commit SHA pin（附版本行注释供升级）；升级须人工改，禁 `@vN` 浮动 tag |
| secrets | `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`（repo secrets）；`ANTHROPIC_API_KEY` 供 ci-autofix（CI-6 #79） |

**直推 main 的补偿机制**：Free 档私仓无分支保护/rulesets（实测 403），Git ref 写入无法硬拦。push-main-guard 继续告警；deploy.yml 仍被触发，但缺少确切 merged PR 及本地/云端证据时，在任何迁移或部署前失败并开 Issue。直推仍属违规路径，在门禁定义不变时会被拒绝；拥有 workflow 写权限的主体仍可修改门禁，仓内脚本不是外部不可变的安全边界。

**回滚演练（三契约：生产系统须有实测回滚路径）**：判据 → ① `prod-verify` 任一可跑项 FAIL（健康/SPA/静态/401 之一）；② `migrate` 步 FAIL；③ 数据正确性硬信号（转化/归因异常）由人工判定后手动通道执行。演练口径：`node ops/scripts/dev/red-path-drill.mjs` 红5 项核对真实触发 run 的 `verify=failure` + `rollback=success`（run 42199760587 / 42209038855 已实测）；CI-7 #80 落档。

```bash
# 复盘某次自动部署失败（含回滚段与 KPI-3 时间戳）
gh run view <run-id> --repo isuyee88/keitaro-benchmark-cf --log
# 只读核对红路径矩阵（离线跳过 GitHub API；不碰远程、不碰生产）
node ops/scripts/dev/red-path-drill.mjs [--offline]
```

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

## 10. CI 自动部署通道（CI-5 #78 / CI-7 #80）

`.github/workflows/deploy.yml`：push main（经 PR merge）→ 自动走完整部署链，与本机 `node ops/run.mjs` 入口等价（runbook 语义同一）：

```
checkout@v6 → verify-merge-gate（确切 merged PR + local/preflight + verify/drift/preview-e2e）
→ setup-node → npm ci → expand-only-guard（禁改迁移 exit 1 转人工 / 远程失败 exit 2）
→ d1 migrate staging（远程，经 CLOUDFLARE_API_TOKEN secret）
→ build + check:bundle → wrangler deploy --var ENVIRONMENT:prod
→ prod-verify（8 项冒烟，PROXY_URL 置空走 runner 直连；BASE=workers.dev）
→ deploy 成功且 prod-verify 失败 → wrangler rollback --yes（红5）
→ 部署前失败或回滚路径 → 自动开 [ci-deploy] 部署失败 Issue（指纹查重）
```

- **预授权语义**：merge 到 main = 用户已授权该次部署与远程迁移（CI-5 计划裁决）；任何**不经 PR** 的 main 直推由 push-main-guard 告警（cicd.md §3）。
- **部署互斥**：concurrency `prod-deploy` 同组排队、不取消旧跑，防并行 deploy 竞态。
- **直推补偿**：push main 仍触发 deploy.yml；verify-merge-gate 拒绝无确切 merged PR 或证据不齐的 push，失败发生在迁移/部署之前；push-main-guard 另行告警。
- **KPI-3 计时**：deploy run 日志 issue step 打点「冒烟开始 → rollback 完成」；基线表见 cicd.md §6。
- 本地红线不变：裸 `wrangler deploy` 仍被 hook 硬拦；`node ops/run.mjs deploy prod` 仍 ask。

## 11. 破坏性操作归类（对全局 CLAUDE.md §4.1 的映射）

| 操作 | 级别 | 处置 |
|---|---|---|
| `node ops/run.mjs deploy staging` | 中风险 | settings allow 直跑 |
| `node ops/run.mjs d1 migrate staging` | 中风险（远程写） | settings allow 直跑（用户已授权 M3） |
| `node ops/run.mjs deploy prod` | 高 | settings ask + 交互 prod-ok |
| `node ops/run.mjs d1 migrate prod` | 高 | settings ask |
| `wrangler secret put` / 自定义域绑定 / `git push` | 高/问询 | 均 ask，需人工确认 |
| `git push origin main`（触发 CI 自动部署链，§6.1） | 高 | 一次性预授权仅覆盖 CI 全绿路径；仍须 ask + 直推告警闭环，禁在守卫拦截下强行 apply |
| `wrangler rollback --yes`（CI 失败自动执行 / 手动回退） | 高（生产版本切换） | CI 内为自动；手动执行走 ask |
| `wrangler d1 migrations apply <db> --remote`（收缩段 0022 等） | 高（含 RENAME/DROP，守卫按设计拦截） | 人工通道：备份先行（`d1 export`）→ 审阅 → apply → 核对，见 cicd.md §4 |