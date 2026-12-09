# Host 策略上线事故与门禁扩展记录（2026-11-16）

> 📦 **已归档**：历史快照，保留原文与当时证据，不再维护、不再作为当前事实来源。归档策略与旧→新映射见 [archive/README.md](README.md)。

本文记录一次**已上线却完全无效**的功能，以及它在真实发布中暴露的两类门禁缺口。保留原始证据与裁决理由，供后续同类改动复用。

## 1. 事故 A：Host 策略是死代码（生产无效，非新增暴露）

**现象**：#147 的 Host 策略（`admin_dashboard` 管理入口 gate、`catch_not_found` 兜底、`robots.txt`、`X-Robots-Tag`、`https_only`）合入并上线后，行为与上线前完全一致。QA 审查发现中间件在生产**从不执行**。

**根因**：两条事实的交集为空。
- `wrangler.jsonc` 的 `assets.not_found_handling = "single-page-application"` 配合 `run_worker_first` 白名单（`/c/*`、`/cta/*`、`/lp-redirect/*`、`/api/*`、`/click_api/*`）时，**非白名单路径由静态资产层直接响应**（命中资产或 SPA fallback），Worker 不执行。
- `host-policy` 中间件为保护点击热路径，对 `isServicePath()` 命中路径直接 `return next()`，而这组路径恰好就是白名单那五类。

⇒ 中间件唯一能看到的路径全是它自己跳过的路径；单测直接在 Hono 实例上驱动，绕过了资产层，因此全绿也无法发现。

**裁决（方案 c）**：`run_worker_first: true` + `assets.binding: "ASSETS"`，由 Worker 通过 `env.ASSETS.fetch()` 显式服务静态资产与 SPA fallback。理由：只有 Worker 能看到这些请求，Host 策略才可能生效；代价是资产请求多一次 Worker hop（本系统资产流量 ≪1M/月，成本 <$1/月，点击/postback 主流量零增量）。

**实现要点**：
- `src/app.ts` 的 `notFound` 分流：service/API 路径返回 JSON 404，其余走 `env.ASSETS.fetch`。
- Host 策略设置的 `X-Robots-Tag` **不会自动继承**到 ASSETS 响应，必须显式复制到重建的响应头。
- 服务态域在 `admin_dashboard=0` 时，未知路径**不得回落管理 SPA**（否则深链绕过 gate），必须显式 404。
- 策略中间件跳过 `isServicePath()` 路径（避免点击热路径与无凭证请求多读 D1），并加 60s KV 缓存；缓存 key `hostpolicy:v1:{host}` 在 domain 创建/更新（含改名双向）/归档/attach/detach/reattach 后主动失效。

## 2. 事故 B：`env.ASSETS` 响应头不可变导致全站 500

**现象**：方案 c 首版上线后，所有非 API 路径返回 500（SPA 与静态资产全挂）。已立即回滚到上一版本止血。

**根因**：`env.ASSETS.fetch()` 返回的 `Response` 头是 immutable。随后 Hono 的 `timing()` 中间件写入 `Server-Timing` 时抛 `TypeError: Can't modify immutable headers`。

**修复**：始终用 `new Response(body, { status, statusText, headers: new Headers(response.headers) })` 重建资产响应，使下游中间件可写；noindex 在同一处按策略注入。

**教训**：把外部 `Response` 直接返回给带响应头中间件的框架时，必须先重建。生产验证必须在**真实边缘**做（本地 vite dev 与 Miniflare 的资产/中间件路径与生产不完全一致）。

## 3. 门禁缺口 A：手工回滚到「成功版本」不可表达

**现象**：为事故 B 止血而手工回滚后，新发布报 `Landing reader floor deployment has no verified rollback archive`。门禁只承认「失败发布 + 已确认回滚」的恢复形状；而回滚到**从未失败的成功版本**没有该形状，形成死锁。

**扩展**：新增 `local-release-restorations/<deploymentId>.json` 的 `kind: "success-release-restore"` 分支。它不要求失败/recovery 证据（该版本从未失败），改为等价核验：`restored` 精确等于当前 active、deployment 与 health 快照哈希自洽、版本 tag/message/migration 一致、`successfulFloorSha256` 与叶子口径一致。

**叶子口径陷阱**：`acceptedLeaf` 断言 `provenance.sha === plan.baseSha`。计算「该成功版本自身」的 floor 时必须使用合成 plan（`base=candidate=release.sha` 与对应 tree、`previousMigrationTag=candidateMigrationTag`），并以 `release.sha` 处的交付协议作为 source；否则会报 `lacks a guarded local release`。

## 4. 门禁缺口 B：capture-register 失败归档无法续验

`confirm-upload` 原先只认 upload 阶段失败的八文件归档；capture-register 失败是十三文件（多 `cloudflare-release.json`、`do-lifecycle-after.json`、`local-source-evidence.json`、`verification.json`、`verification-output.txt`），且 `verification-output.txt` 是文本日志不能当 JSON 解析。两处已修正（`CAPTURE_FAIL_FILES`、仅 `.json` 进记录）。

## 5. 复现与验证命令

```powershell
# 本地复现资产 500 的关键路径
npm run dev -- --host 127.0.0.1 --port 8820
curl http://127.0.0.1:8820/            # 事故 B 时为 500
# 生产 smoke（部署后必须执行）
curl -I https://p.isuyee.com/          # 200 text/html
curl -I https://p.isuyee.com/assets/index-*.js  # 200 text/javascript
curl -I https://p.isuyee.com/api/health         # 200 application/json
```

## 6. 结论

- 「已实现 + 单测绿」不等于「生产生效」。凡是依赖边缘/资产层/路由顺序的行为，必须有**部署后真实边缘 smoke**。
- 门禁的每种真实故障形态都应可表达；缺失一条路径会直接死锁后续发布。扩展门禁时不得降低严格度，只能增加等价核验。
