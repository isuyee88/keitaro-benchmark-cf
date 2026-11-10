# ops/runbook/deploy.md —— track 仓（keitaro-benchmark-cf）部署/运维手册

> 生产发布只有一套执行链：GitHub Actions `deploy.yml`。main 合并自动触发；`node ops/run.mjs deploy prod` 手工触发同一管线并等待结果。
> 裸 `wrangler deploy` 被 `.claude/hooks/pre-tool-use.js` 硬拦；`wrangler.jsonc` 里的资源 id 必须在下方 §3 填真实值后才能 deploy。

---

## 1. 环境

| 环境 | 域名/入口 | 用途 |
|---|---|---|
| staging | `https://keitaro-benchmark-cf.suyee88.workers.dev`（同一 Worker 的 workers.dev 入口） | 链路证明 + AE 入账 + TTFB 真值（**仅 prod 绑定前**） |
| prod | `p.isuyee.com`（Workers 自定义域） | 生产流量（已绑定，2026-11-04） |

- 单 worker `keitaro-benchmark-cf`；workers.dev 与自定义域使用同一生产版本和 D1。
- `deploy staging` 是兼容别名，会明确提示共享资源并走相同生产发布门禁，不再把线上 `ENVIRONMENT` 改为 staging。预发验证使用正常 PR 的隔离 Preview。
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

资源配置随 PR 构建、Preview 和发布前的源树证据验证。人工入口只派发干净且等于远程 main 的已验证版本，不直接上传本地构建。

## 4. Preview 与共享生产数据库迁移

```bash
# 正常 PR CI 创建 Preview，并运行完整 Preview E2E。
node ops/run.mjs health https://pr-<number>-keitaro-benchmark-cf.suyee88.workers.dev
```
`deploy staging` 不创建 Preview，也不提供独立预发资源。

验证项（M3.1 判据）：
- `GET /api/health` → 200
- `/c/:token` → 302（需先 seed KV offer + 构造合法 ct3 token）
- AE `keitaro_click_events` 有真实入账（`ops/scripts/dev/ae-report.mjs`）

远程 D1 迁移：
```bash
node ops/run.mjs d1 migrate staging   # 真实 expand-only 守卫 → 共享生产 D1 apply（无 --env）
node ops/run.mjs d1 migrate preview   # 独立 Preview 配置；不指向生产库
```
staging/prod 两个迁移参数均对共享生产库执行真实 expand-only 检查；入口拒绝 `EOG_MOCK_APPLIED` 测试注入。远程名单读取失败或待执行 SQL 命中禁改语句时停止，不进入 apply。破坏性迁移另走备份、明确授权和人工审查流程，不能借 staging 名称绕过守卫。

## 5. 人工重发已合并版本

```bash
node ops/run.mjs deploy prod         # 确认 prod-ok → 验证 exact main/PR/CI → 同一 GHA 管线并等待
```

前置是干净本地 HEAD 等于远程 main，且该 commit 有精确 merged PR/head/tree、local/preflight 与最新云端检查证据。入口生成唯一 dispatch ID，派发 main 上的 `deploy.yml` 并只等待匹配的 run；云端再次核对 dispatch SHA 和 merged PR 证据。main 在派发时推进则阻断，不悄悄改发另一个版本。查询 run 超时会报告“已提交但未确认”，不得盲目重发。

自动和人工发布共享 `prod-deploy` 互斥、expand-only、版本验收、采集代次管理、失败 reconciliation 和回滚链。GitHub 不可用时该入口失败；紧急已知版本回退仍按 §6 明确目标版本、关闭 capture 并核实结果，不能用本地新代码上传充当恢复。

### 5.0 真实点击冒烟前置

`prod-verify.mjs` 不再假设 camp-1/flow-1/offer-1 存在。准备一个本地忽略文件，引用已保留的专用测试 Campaign、Flow、Offer，不自动创建或删除资源：

```json
{
  "campaignId": "<existing-test-campaign-id>",
  "flowId": "<existing-test-flow-id>",
  "offerId": "<existing-test-offer-id>",
  "expectedLocationOrigin": "https://offer.example"
}
```

```powershell
$env:AUTH_VARS_FILE = 'D:/path/to/.dev.vars'
$env:SMOKE_CLICK_FIXTURE_FILE = 'tmp/production-smoke-fixture.json'
$env:SMOKE_REQUIRE_AUTH = '1'
$env:SMOKE_REQUIRE_CLICK = '1'
node ops/scripts/dev/prod-verify.mjs https://p.isuyee.com
```

脚本先通过管理员 API 读取 Offer 和完整 Flow，校验二者 active、未归档及 Flow 的 Campaign 归属。该冒烟专用 fixture 必须是 paired、直接跳往唯一 Offer 的简单配置：顶层 Offer 与 fixture 一致，全部正权重 Schema 行只能选择该 Offer 或回退顶层；不接受 Landing、独立池、Direct URL、Action、延迟选 Offer，或 Offer URL 中的自定义 token 占位符。无法证明目标唯一时，在发出点击前失败。

随后调用现有 tracking-links 接口签发真实链接，仅发一次 `/c` 请求。除 HTTP302 和目的 origin 一致，还必须读取最终 `subid` 中的 CT3 载荷，确认实际 Campaign/Flow/Offer 与 fixture 一致、Landing 为空、clickId 为新值且时间有效。同域但选错 Offer 也会失败。载荷仅作为同源 Worker 响应的观测结果，CLI 不独立验签、不读取 CLICK_TOKEN_SECRET；登录凭据来自 AUTH_VARS_FILE（默认 .dev.vars）。不会跟随外部跳转、重试不确定点击或输出 token/完整目的 URL。此点击可写 AE/访客状态，因此不是完全只读；脚本不发转化、不删除测试数据。

有认证配置但缺失/无效 fixture 时明确失败。无认证的 CI 只执行公共检查，逐项记录 skipped，汇总为 `PARTIAL passed=4 failed=0 skipped=4`；此模式 exit0 只表示已执行公共门禁通过，不能宣称完整8项通过。严格模式缺任一前置则 exit1。完整字段、AE回读和业务转化仍要单独真接口/浏览器验收。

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

- 每次 CI 发布使用 `gh-<完整 commit SHA>` 作为 Cloudflare Worker version tag，version message 写完整 commit SHA 与 GitHub Actions run URL；Cloudflare release details 与 GitHub run 因此可互相定位。
- Wrangler 的 deploy JSONL 事件不保证包含已激活的 version ID/tag（4.157.0 的 dry-run 输出两者均为 `null`），不可将其当作发布凭据。部署命令成功后，workflow 读取 active deployment，再用 `wrangler versions view` 获取该版本元数据；仅当 active version ID、`workers/tag` 与 `workers/message` 同时精确匹配本次 commit/run 才通过版本记录。Summary 保存 deployment ID、version ID/tag/message、commit、run URL 与验收结果；`GET /api/health` 的 `cloudflareVersion` 提供当前请求实例的 version ID、tag 和创建时间（不缓存），可用于线上核对。
- 精确版本回退：先运行 `node ops/scripts/ci/progression-capture-release.mjs revoke`，确认退出 0，再执行 `node_modules/.bin/wrangler rollback <version-id> --message "原因；关联 GitHub run URL"`。Cloudflare 会创建新的 rollback deployment；回退目标是原版本 ID，新的 deployment/version ID 应连同原因写入 GitHub Actions run summary。
- 自动回退会在部署前读取当前 active deployment/version，并在验收失败时将其 version ID 显式传给 rollback；回退前再次读取 active deployment，并核对它仍是本次 `gh-<完整 SHA>` 版本，避免误退并发或人工部署；Actions summary 保存回退前 deployment/version 与回退后 deployment/version ID。
- Wrangler deploy 非零退出不等于没有切换版本：Wrangler 可能已完成版本激活，随后在路由或 Cron 更新阶段失败。此路径先重新读取 active deployment；仍是部署前版本则记录 `none`，只有在当前为单一 100% 版本且 `wrangler versions view` 证明其 `workers/tag` 精确匹配本次 `gh-<完整 SHA>` 时才允许回退。分流、查询失败、版本 ID/tag 不匹配均 fail-closed 转人工，不猜测线上状态。
- Worker 版本回退只恢复代码与版本配置，不会撤销 D1/KV/AE 的数据写入。D1 恢复须单独评估并使用 Time Travel bookmark（Free 最长 7 天、Paid 最长 30 天）；不得把数据库恢复自动绑到代码回退。迁移继续采用 expand-only，确保旧代码能兼容新 schema。
- **#104 采集代次与发布**：0044 迁移建立发布登记和 scope epoch。CI 在迁移、构建成功后，部署命令之前运行 `node ops/scripts/ci/progression-capture-release.mjs revoke`；它撤销生产 role 的现役登记，并由 D1 trigger 在同一事务关闭其 epoch。必须收到成功写入回执并独立回读 `active=0` 才能切版本。手动 `deploy staging` / `deploy prod` 也执行此步骤，因为二者共享 Worker/D1；构建失败不改变采集权限。
- CI 完成 exact version ID/tag 的 `prod-verify` 后运行 `register`：重新读取唯一 100% active deployment、该 version 的 `workers/tag` / `workers/message`、对应健康响应，再次核对 deployment 未变化，随后登记并回读确认。登记与 Worker helper 使用相同的 deployment/version/commit tag/provenance/health proof 语义，真实 SQLite 合同测试同时验证 Node 生成的 SQL 可供 Worker 显式 enable/read 使用。Node 不直接加载 Worker TypeScript，不开放 HTTP 发布登记接口，不扩大 Cloudflare token 权限。
- 登记只承认版本，不启用任何 Campaign/Flow，也不设置 ingestion watermark。上线验收后如需业务采集，管理员对已核实的 scope 显式调用 `/api/admin/analytics/progression/capture/:campaignId/:flowId/enable`；每次重新启用创建新的 `business:<UUID>`，不能追溯补开历史。隐私/Flow/Campaign 资格变化会关闭原 epoch。手动发布默认保持关闭，未满足精确证据的版本不能登记。
- 回滚命令之前再次 `revoke` 并确认关闭；旧 deployment record 和旧 epoch 不得复活，恢复旧代码也不恢复旧采集代次。登记失败走既有自动回滚/Issue 链；网络结果未知或回读不完整不得推测写入成功，脚本尝试撤销并重新确认，无法确认时转人工。此时必须先核对登记/epoch 的关闭状态再执行任何版本切换。
- 脚本经固定生产配置读取 D1 binding ID，直接用 Node 启动仓库安装的 Wrangler JavaScript（`shell:false`），`--command` 使用固定 SQL 模板与 UTF-8 hex 文本字面量。小型控制写不使用会触发数据库导入的 `--file`，不打印 token、完整 proof 或工具原始响应。迁移守卫、PR/CI、版本归属核验和回滚目标约束继续生效。
- **0033 独立池的回滚底线（#242）**：首次写入 independent Flow 后，最低兼容版本必须识别 `landing_offer_mode` 并拒绝其激活和执行。仅保持 inactive 不足以允许回退到完全忽略 mode 的旧版本，旧编辑器可能按默认 active 保存它。保留新列/池表，使用保留 mode/CAS/fail-closed 门禁的修复或回退 PR；生产回退前只读核实 independent 数据及目标版本能力。首次发布的自动回滚仍可能指向旧版本，因此必须在发布链成功后才创建 independent 验收草稿；一旦存在该数据，后续版本与其捕获的前一版本都必须满足此底线。
- 自定义域解除：`wrangler domains delete keitaro-benchmark-cf <domain>`（高风险，人工确认）。
- workflow 文件变更 SOP（classicPCtoken 一次性凭据通道、直推告警处置）见 `ops/runbook/cicd.md` §1/§3（CI-2 #75）。

### 6.1 统一发布管线

**语义：确切 PR 的本地与云端证据全绿 = 一次性预授权**——正常合并的 `push main` 自动启动 `.github/workflows/deploy.yml`；人工重发（§5）通过 workflow_dispatch 进入同一链。预授权 ≠ 无限授权，边界如下：

| 环节 | 约束 |
|---|---|
| 迁移 | 必须 expand-only。`expand-only-guard.mjs` 查远程 `d1_migrations` 名单算 pending 后 grep 禁改语句（`DROP TABLE` / `DROP COLUMN` / `RENAME` / `ALTER TABLE … DROP`），命中即 fail 中止，**未部署**转人工 |
| 发布前证据 | exact merge commit 必须关联已合并 main PR，其 head 的 local/preflight 与最新 verify/drift/preview-e2e 均成功；缺失、失败或正在重跑时，在迁移前阻断；另查 Git commit tree，最终生产树必须与已验证 head 树相同 |
| 迁移失败 | deploy 未执行（无新版本上线、旧版本原样在跑，**无需回滚**——切版本反而危险）；失败留痕 Issue 开出转人工（run 42209038855 实证：迁移失败路径原版无 Issue 无声红，CI-7 评审修正） |
| 验收 | `prod-verify.mjs` 验证 exact version ID/tag，并分别统计 pass/fail/skip；未配认证fixture的runner仅为公共验收，不能计完整8项通过。海外runner置 `PROXY_URL: ""`；真实认证点击见§5.0 |
| 失败 | 上传后版本记录、active deployment 核验或生产验收失败时，回滚到部署前捕获的 active version ID，并核对回退后 100% active version 与目标一致；deploy 非零退出则先执行 reconcile，只有版本归属和 tag 可证明时才回退，否则转人工。迁移/构建等部署前失败不回滚，开 Issue 转人工。KPI-3 口径 = verify 开始 → rollback 完成（历史实测 **6s**，run 42199760587；runbook cicd.md §5 为准） |
| 失败留痕 | 任何失败（guard/migrate/deploy/verify）都开 `[ci-deploy]` Issue（标签 ops + defect；标签兜底防 `--label` 撞不存在标签致整步 exit 1——run 42209038855 历史根因），同 commit 重复失败按标题查重追加评论 |
| 互斥 | `concurrency: prod-deploy`（`cancel-in-progress: false`）——同一时刻仅一个生产部署；CI 在跑时手动 `run.mjs deploy prod` 排队等待，勿强插 |
| action 版本 | 全部第三方 action 按 commit SHA pin（附版本行注释供升级）；升级须人工改，禁 `@vN` 浮动 tag |
| secrets | `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`（repo secrets）；`ANTHROPIC_API_KEY` 供 ci-autofix（CI-6 #79） |

**直推 main 的补偿机制**：Free 档私仓无分支保护/rulesets（实测 403），Git ref 写入无法硬拦。push-main-guard 继续告警；deploy.yml 仍被触发，但缺少确切 merged PR 及本地/云端证据时，在任何迁移或部署前失败并开 Issue。直推仍属违规路径，在门禁定义不变时会被拒绝；拥有 workflow 写权限的主体仍可修改门禁，仓内脚本不是外部不可变的安全边界。
### 6.2 可观测性与诊断

`wrangler.jsonc` 为 Worker 与 Preview 分别开启 Workers Logs、invocation logs、Traces 与 Issues。生产日志 head sampling 配置为 100%，生产自动 trace 为 10%；Preview 两者均为 100%，便于关联分析。实际留存仍受账户配额、平台限制和投递情况影响，全采样不等于无损审计。配置需要随版本部署后才生效；本地 dry-run 通过不能证明远端已开启。`redact_query_string: true` 会遮蔽平台请求 URL 元数据的 query string，不会自动清理应用 `console.*`。`/c/<token>` 的 token 位于 path，仍可能出现在 invocation 元数据中；应用日志只记录路由模板、状态与耗时，不写原始 URL、token、请求头或完整 body。

| 需求 | 工具 | 用法与限制 |
|---|---|---|
| 实时看请求、状态、console 与异常 | `npx wrangler tail keitaro-benchmark-cf --format json` | 当前实时流，不持久化；可用 `--status error --version-id <id>` 缩小范围。高流量可能掉样，最多 10 个并发 tail 客户端；Wrangler tail 当前不支持 Preview。 |
| 事后搜索成功/失败 invocation、日志、异常与 CPU 时间 | Cloudflare Dashboard → Worker → Observability / Logs，或 Workers Observability Query Builder / REST API | 持久化 Workers Logs；Free 当前上限 200,000 events/day、保留 3 天；Paid 当前包含 20 million/month、保留 7 天，超额 `$0.60/million`。Cloudflare 文档说明 2026-12-01 起转用统一 Observability 用量计价，上线前复核实际账户配额与费用。 |
| 按请求检查 D1/KV/DO 调用耗时与错误 | Worker Observability → Traces | 自动关联 handler 与 bindings；生产 10% 抽样、Preview 全采样。Cloudflare 当前标注 early beta，持久化 trace 保留 7 天，2026-12-01 起计入统一 Observability 用量。 |
| 聚合新出现的 Worker 故障 | Worker → Issues | 自动归组 uncaught exception、失败 invocation、5xx 与 `console.error`；只处理启用后的流量，不回溯旧故障。对捕获后返回 fallback 的故障，应显式记录脱敏的错误事件；不要直接输出可能含 SQL、URL 或用户输入的原始 error/message/stack。 |
| 排查 CPU 超限 | Dashboard → Metrics → Errors → Invocation Statuses，或 Workers Logs 按 `$workers.cpuTimeMs` / outcome 筛选 | CPU 超限对应 Error 1102，invocation outcome 为 `exceededCpu`；需要定位 CPU 热点时用 Workers DevTools CPU profiling。 |
| 查看远端 D1 慢查询与读写量 | `npx wrangler d1 insights keitaro-benchmark-db --sort-by time --json` | Wrangler 当前标记为 experimental，需 Account Analytics Read 权限；D1 Dashboard/GraphQL 指标另提供 query volume、latency、storage。 |
| 查看 D1/KV/AE 资源级指标 | Cloudflare Dashboard → Analytics / D1 / KV / Analytics Engine | D1 与 KV 有操作、延迟、存储指标；D1 Audit Logs 记录配置变更。AE 有业务事件数据集与查询配额，不需要额外“Workers Logs”开关。 |

Workers Logs 与实时 tail 是两套能力：前者持久化便于事后查证，后者只看当下。当前 Wrangler 4.157 与 Cloudflare Vite plugin 1.67 已支持 Worker source map 生成/上传；配置显式保留 `upload_source_maps: true`，让异常堆栈可还原到源文件。Preview 的日志/trace 独立显示在各 Preview 的 Observability 页面。

官方文档：[Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)、[Real-time logs](https://developers.cloudflare.com/workers/observability/logs/real-time-logs/)、[Traces](https://developers.cloudflare.com/workers/observability/traces/)、[Workers Issues](https://developers.cloudflare.com/workers/observability/issues/)、[Preview test and debug](https://developers.cloudflare.com/workers/previews/test-and-debug/)、[D1 Insights](https://developers.cloudflare.com/d1/observability/find-expensive-queries/)、[D1 metrics](https://developers.cloudflare.com/d1/observability/metrics-analytics/)、[KV metrics](https://developers.cloudflare.com/kv/observability/metrics-analytics/)、[CPU limits](https://developers.cloudflare.com/workers/platform/limits/)。

#### 6.2.1 本地联调先查看 Local Explorer

当前 Wrangler 4.157 / Cloudflare Vite plugin 1.67 支持自动采集本地调用 trace、console 日志和 binding spans，无需额外开关。启动 `npm run dev` 后，在终端显示的实际开发地址打开 `/cdn-cgi/local/explorer`；断点、CPU profiling 与内存调试使用 `/__debug`。单个 binding 的 `remote: true` 表示本地执行代码、连接远端资源；Explorer 可以追踪这些调用，但资源管理界面不能据此视作远端数据库控制台。

Local Explorer 的 `/cdn-cgi/local/explorer/api/local/observability/query` 接受只读 SQL，可供 agent 验证实际请求与 D1/KV/DO 调用。以实际端口替换下面的 `5173`：

```powershell
$diagnosticQuery = @{ sql = 'SELECT service, name, outcome, duration_ms FROM spans WHERE parent_id IS NULL LIMIT 20' } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:5173/cdn-cgi/local/explorer/api/local/observability/query' -ContentType 'application/json' -Body $diagnosticQuery
```

不要仅用 `outcome != ok` 判断 HTTP 故障。应用正常返回的 401，甚至显式返回的 500，都可能对应 `outcome = ok`。本地可同时按状态与 outcome 汇总（以下 SQL 已在当前依赖版本实测）：

```sql
SELECT json_extract(json(attributes), '$."http.response.status_code"') AS status,
       outcome, COUNT(*) AS requests
FROM spans WHERE parent_id IS NULL
GROUP BY status, outcome;

SELECT name, COUNT(*) AS calls
FROM spans WHERE parent_id IS NOT NULL GROUP BY name;

SELECT level, COUNT(*) AS count FROM logs GROUP BY level;
```

本地诊断接口仅用于回环开发服务。日志或 span 属性仍可能含敏感信息，只查询定位问题必需的列；不要把完整 telemetry、凭据或数据库内容贴入 Issue。不要调用清空日志、清空资源等删除接口，除非已获得该次删除批准。

#### 6.2.2 其他观测入口与上线验收

| 范围 | 是否需要额外开启 | 验证方式 |
|---|---|---|
| D1 / KV | 资源级 Metrics 通常自动提供；D1 Insights 单独查询 | 对照请求 trace 检查 binding 错误和耗时，再查慢查询、rows read/written、存储与缓存指标；不把配置审计日志当作逐行数据写入审计。 |
| Analytics Engine | 业务事件需应用实际写入，不存在统一的“开启 Workers 日志即可入账”开关 | 造一条可识别的测试点击，查询 AE 及后续 D1 汇总确认入账；接收请求成功不能单独证明业务数据已入库。 |
| Cron / 汇总任务 | 云端已有 Cron trigger；本地不会按表达式自动触发 | 云端查看最近 100 次 Cron Events 和结构化 `event=rollup` 日志；对照 `rollup_runs` / 管理侧 rollup status，捕获后的局部失败也要检查。本地通过 Explorer Cron Triggers 主动触发，使用测试绑定。 |
| Durable Objects | Metrics 自动提供；持久化日志依赖定义类的 Worker observability | 查看 namespace Metrics / Observability，按 `$workers.durableObjectId` 关联实例与版本。内存图是 isolate 级，不能直接视为单个对象的精确占用。 |
| WAF / 边缘拦截 | Security Events 无需另开 Worker 日志开关 | 403 / challenge 未到达 Worker 时查 WAF Security Events；它不是全站访问日志，也可能采样。 |
| 浏览器页面 | Workers Logs 不会自动采集 React 异常；RUM beacon 需单独确认 | 浏览器 Console / Network 验证页面和 API；Web Analytics / RUM 用于性能，不能替代 `error` / `unhandledrejection` / ErrorBoundary 的异常采集。 |
| 告警 / 长期留存 | Monitors、Issues automation、通知目的地以及 Logpush / OTel 导出需单独配置 | 开日志不等于开告警；先核实账户计划、权限、支持的数据集和目的地，再验证规则。此次仅配置采集，不创建通知或外发日志。 |

每次发布验收应记录 commit、Worker version ID/tag、deployment ID、验收时间窗口及失败请求的 request/trace ID（不记录跟踪 token）。先核对 `/api/health` 的版本，再在该版本的 Observability 查询成功请求、HTTP 5xx、异常和 CPU 时间；CPU 超限查 `exceededCpu`，并结合 CPU / wall time 区分计算热点与外部等待。必要时使用 DevTools profiling。检查近期 Cron / D1 / AE 结果，避免仅凭 HTTP 冒烟通过就认定汇总链路健康。账户配额、费用和日志保留期须按实际上线时的 Dashboard 复核。

官方依据：[Local Explorer](https://developers.cloudflare.com/workers/local-development/local-explorer/)、[DevTools](https://developers.cloudflare.com/workers/observability/dev-tools/)、[Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)、[DO metrics](https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/)、[WAF Security Events](https://developers.cloudflare.com/waf/analytics/security-events/)、[Issues automations](https://developers.cloudflare.com/workers/observability/issues/automations/)、[Monitors](https://developers.cloudflare.com/notifications/monitors/)、[Web Analytics](https://developers.cloudflare.com/web-analytics/about/)。

**直推 main 的补偿机制**：Free 档私仓无分支保护/rulesets（实测 403），直推 main 无法硬拦。补偿 = `push-main-guard` 直推告警 Issue（cicd.md §3）+ CI 自动部署链的守卫/回滚双保险 + 人工复核。**结论：直推 main 仍属违规路径，仅在明确授权场景使用，且必须走告警 Issue 闭环。**

**回滚演练（三契约：生产系统须有实测回滚路径）**：自动回滚覆盖 `deploy` 成功后的版本记录、active deployment 核验或 `prod-verify` 失败，以及 `deploy` 非零退出后 reconciliation 证明可安全回退的路径；回退目标与版本归属核验遵循 §6。数据正确性硬信号（转化/归因异常）由人工判定后走手动通道。`guard`、`migrate`、`build` 等部署前失败会中止发布，`deploy` 尚未执行，不触发代码回滚；失败留痕 Issue 转人工处理，迁移失败按 cicd.md §4 核实已执行的数据变更。

演练口径：`node ops/scripts/dev/red-path-drill.mjs` 红5 项核对真实触发 run 的 `verify=failure` + `rollback=success`（run 42199760587 历史证据核对）；CI-7 #80 落档。部署前失败与部署后回滚分开核对。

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

**当前契约（2026-11-09，#230）**：管理 report/stats/attribution 与自定义公式先验证管理员 Bearer，HTTP 一律 `no-store`，聚合缓存仅保留在鉴权之后的内部 KV。`wrangler.jsonc` 未开启 Workers Caching；账户级规则需另行只读核实，不能仅从响应头推断。下面的边缘缓存评估只适用于有意公开的内容与静态资源。

**启用前置**
1. Worker 绑定自定义域（高风险操作，需人工确认）：`wrangler.jsonc` 的 `routes` 加 `{ "pattern": "track.example.com", "custom_domain": true }`，部署后验证 HTTPS 与静态资源头。
2. 在已登记的模拟生产资源记录 7 天：边缘命中率、KV 读次数、Worker 请求数、账单。本地混合联调允许读写该模拟数据；删除、purge 和其他不可逆清理仍需用户单独批准。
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

**验证**：只对公开静态资产观察 MISS/HIT。管理 summary/report 的原始 URL 必须匿名 401、有效 Bearer 200，均 `no-store`，不得作为公开缓存命中样本。上线时记录 `Age`、`CF-Cache-Status`、`Cache-Control` 和实际版本；旧 report 的共享新鲜期/SWR 观察窗可达 90s，summary 可达 45s，过窗再复测原 URL，不能只测 cache-buster。浏览器可能仍有已保存的旧响应，需验收原 URL。若共享副本仍返回匿名 200，调查并失效对应 HTTP 缓存；无需清空鉴权后的内部 KV。具体策略见 `docs/api-plan.md` §1.0。

**回滚**：同 API 置 `{"value":"off"}`，或 dashboard → Caching → Tiered Cache 关闭；管理数据仍必须 `no-store`，不能恢复旧公开报表访问策略。

**注意**：Cache API（`caches.default`）与 Tiered Cache 的 `cache.put` 不兼容，本仓不使用 Cache API；报表合并回源由 KV `AE_STATS_CACHE` 承担。

## 10. CI 自动部署通道（CI-5 #78 / CI-7 #80）

`.github/workflows/deploy.yml`：main push 触发后，checkout 该次运行的 `github.sha`；`verify-merge-gate` 必须找到以该 SHA 合并到本仓 main 的确切 PR，验证其 head 的 local/preflight 与最新 cloud verify/drift/preview-e2e 证据，并确认 merge commit 的 tree 与已验证 PR head 的 tree 一致，才进入部署链：

```
checkout@v6 → verify-merge-gate（确切 merged PR + local/preflight + verify/drift/preview-e2e）
→ setup-node → npm ci → active deployment snapshot（split traffic fail-closed）
→ DO lifecycle prepare（实际 service migration_tag + active version + base/candidate SHA/tree）
→ expand-only-guard → d1 migrate staging（远程，经 CLOUDFLARE_API_TOKEN secret）
→ build + check:bundle → artifact hash + 留存 → capture revoke + acknowledged readback
→ DO before-upload（再次核验 artifact / remote baseline）→ wrangler deploy --var ENVIRONMENT:prod --tag gh-<full-sha> --message commit/run-url
→ DO after-upload（实际 migration_tag + exact version tag/message）
→ parse Wrangler version event + verify active deployment version ID → prod-verify（8 项冒烟 + health version ID/tag match）
→ capture register（fresh exact deployment/version/health；不启用 scope）
→ upload/active-version/verify/register failure → DO recovery decision
→ ordinary 同边界且 exact release ownership → before-rollback → capture revoke + readback → rollback <captured-prior-version-id> + assert restored deployment
→ namespace bootstrap / 未知远端状态 → 留存证据，禁止 pre-v3 rollback，独立审查向前恢复
→ deploy/reconcile/verify 失败 → 自动开 [ci-deploy] 部署失败 Issue（指纹查重）
```

- **预授权语义**：merge 到 main = 用户已授权该次部署与远程迁移（CI-5 计划裁决）；任何**不经 PR** 的 main 直推由 push-main-guard 告警（cicd.md §3）。
- **部署互斥与边界**：concurrency `prod-deploy` 使自动和人工派发部署串行执行，`cancel-in-progress: false` 保留正在运行的部署。派发时要求请求 SHA 等于 workflow 的 main SHA；随后发布门禁核对该确切 PR/head/tree 证据。串行执行不保证该 SHA 在排队后仍是最新 main。
- **直推补偿**：main push 仍会触发 workflow，但 `verify-merge-gate` 会在迁移前拒绝无确切 merged PR 或证据不齐的提交；`push-main-guard` 另行告警（cicd.md §3）。
- **KPI-3 计时**：deploy run 日志 issue step 打点「冒烟开始 → rollback 完成」；基线表见 cicd.md §6。
- 本地红线不变：裸 `wrangler deploy` 仍被 hook 硬拦；`node ops/run.mjs deploy prod` 仍 ask。

### 10.1 Durable Object namespace 生命周期边界

`ops/scripts/ci/do-lifecycle.mjs` 在 D1 迁移前读取实际 Cloudflare service 的 `default_environment.script.migration_tag`，同时核对 active deployment/version；不能仅凭旧 Worker 仍活跃就认定 namespace 迁移未发生。该字段使用当前安装 Wrangler 的 `getMigrationsToUpload` 所用 service API。读取失败、split traffic、版本来源不明或 active commit 不是候选 commit 的祖先时均中止上传。

普通发布必须保持 production 与候选源码的 migration chain、root 和 Preview DO bindings 完全相同，实际远端 migration tag 也必须匹配。上传后故障只有在 account、Worker、migration tag、commit tag 和本次 run message 均可证明时，才能回退到记录的上一版本；回滚前再次核实状态，发生漂移则转人工。

首次引入 `ClickContextShard` 分两次 PR：

1. PR-A 只追加 `v3-click-context` SQLite namespace 与 root/Preview bindings，导出无业务入口、alarm 不清理数据的 dormant class；其余源码与配置增量被精确门禁拒绝。已逐文件审查的发布工具修复可随 PR-A 一起进入，不能把整个 `ops/` 当白名单。该发布的 `rollbackAllowed=false`。
2. PR-B 才加入点击上下文业务。其 baseline 必须是**实际已激活且 service migration tag 为 v3** 的 PR-A 版本。这样功能发布可在同一 namespace 边界内回到 dormant 版本；不回退 D1 数据，也不删除 namespace。

PR-A 上传失败时，即使 active version 仍为 v2，service migration tag 也可能已变为 v3。若 version 和 migration tag 均确认保持旧值，记录 `action=none`；其余 bootstrap 状态统一 `action=forward`，禁止 `wrangler rollback` 到 pre-v3。若下一次 `prepare` 发现 **remote v3 / active v2**，写入 blocked evidence 后直接阻断，禁止直接 rerun 或关闭门禁绕过。

这种不一致状态必须保留当前 run 的 artifact、源码身份及远端快照，提交独立的向前恢复 PR：保留已存在的 v3 namespace/绑定，恢复 dormant 兼容行为，并对**接受该精确事故状态所需的 recovery gate 变更**单独审查与验证。现有门禁不会因为只修了 stub 或继续携带 v3 配置就自动放行；本次实现没有通用 retry/resume 后门。直到确认新版本实际激活且 migration tag 一致，才能推进 PR-B。

每次运行留存 30 天的 `do-lifecycle-before-<run>-<attempt>` 与 `do-lifecycle-after-<run>-<attempt>` artifacts：

- `do-lifecycle-plan.json`：account/Worker、base/candidate commit 与 tree、旧 version/deployment、迁移前后 tag、源码生命周期指纹、是否允许回滚。
- `do-lifecycle-artifact.json`：实际 `dist` 全部文件的字节数及 SHA-256、完整 artifact hash、Vite `.wrangler/deploy/config.json` 指向的配置路径。上传前重新计算并与源码生命周期核对，不接受辅助 Worker 或指向 hash 范围外的配置。
- `do-lifecycle-before.json` / `do-lifecycle-after.json`：上传前/后的实际远端迁移与版本快照。
- `do-lifecycle-recovery.json` / `do-lifecycle-blocked.json`：失败后的明确处置结论；未到对应阶段的文件可能不存在。API 完全不可读时不能宣称远端状态已确认。

CI 的 `prod-deploy` 互斥与上传前复核减少并发漂移；它们不是 Cloudflare 端原子事务。证据只证明记录时间点与该构建产物，最终仍需 exact version 的生产冒烟及真实浏览器验收。

## 11. 破坏性操作归类（对全局 CLAUDE.md §4.1 的映射）

| 操作 | 级别 | 处置 |
|---|---|---|
| `node ops/run.mjs deploy staging` | 高（共享生产） | prod兼容别名；prod-ok、exact main和PR证据、同一GHA验收/回滚 |
| `node ops/run.mjs d1 migrate staging` | 中风险（共享生产远程写） | 已授权范围内执行；入口强制真实expand-only守卫，禁mock证据 |
| `node ops/run.mjs deploy prod` | 高 | settings ask + 交互 prod-ok |
| `node ops/run.mjs d1 migrate prod` | 高 | 已授权范围内执行；同一expand-only守卫，收缩另走备份与明确授权 |
| `wrangler secret put` / 自定义域绑定 / `git push` | 高/问询 | 均 ask，需人工确认 |
| `git push origin main`（触发 CI 自动部署链，§6.1） | 高 | 一次性预授权仅覆盖 CI 全绿路径；仍须 ask + 直推告警闭环，禁在守卫拦截下强行 apply |
| `wrangler rollback <version-id> --yes`（CI 失败自动执行 / 手动回退） | 高（生产版本切换） | CI 内回退到 deployment snapshot 的明确 version ID 并验收；手动执行走 ask |
| `wrangler d1 migrations apply <db> --remote`（收缩段 0022 等） | 高（含 RENAME/DROP，守卫按设计拦截） | 人工通道：备份先行（`d1 export`）→ 审阅 → apply → 核对，见 cicd.md §4 |
