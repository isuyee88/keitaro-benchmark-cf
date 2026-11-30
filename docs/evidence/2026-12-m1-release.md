# M1 发布证据（#665 零风险省钱批次）

- 发布时间：2026-11-30T17:43:05Z（Cloudflare version timestamp）
- PR：#674，merge commit `36d977c7d38e56e3385eb7fd4786a27da620ea3f`
- 入口：`node ops/run.mjs deploy prod --yes --bypass`，在干净的 exact-main 独立 worktree 中执行
- 结果：`[deploy] BYPASS 发布通过`，version `99c42d42-69e7-4531-aed9-4b94493137dc`，release `2e874508-933b-4644-b8dd-b1673d52c43a`，tag `gh-36d977c7…`
- release.json：`status=success`，`evidenceMode=bypass`

## 为什么用 bypass

strict 入口被拦，原因是 `Release blocked: one successful exact-head local/preflight status is required`。preflight 无法写入收据，是因为 #673 记录的 4 个 Flow 路由测试失败；它们在 base 09c16cbf 上同样失败，本批次没有改动 Flow 路由。其余门禁结果：

- lint、typecheck：PASS
- ops 测试：1096/1096
- `check:codex`：exit 0
- 单元测试：5772 passed，4 failed（即 #673）

按 AGENTS.md 2026-11-28 的项目授权使用 bypass。DO 生命周期仍完整执行，输出为 `ordinary; rollbackAllowed=true`，artifact、baseline、upload 均已确认。本次发布不能作为后续 strict 发布的 reader floor。

## 上线核验（只读，直连，2026-11-30T17:45Z）

脚本 `tmp/m1/post-deploy-checks.mjs` 不入仓，共 10 项检查，全部通过。

| 检查 | 结果 |
|---|---|
| `GET https://p.isuyee.com/api/health` | 200；`cloudflareVersion.id` = `99c42d42-…`，与本次发布一致 |
| `GET /assets/index-CMQtOoN9.js`（hashed asset） | 200，**无 `Server-Timing`**，说明 Worker 未被调用；`cache-control: public, max-age=31556952, immutable` |
| `GET /assets/m1-missing-<ts>.js` | 200 `text/html`（资产层 SPA 回退），不是 5xx |
| 管理域 `GET /` | 200 SPA 外壳（仍经过 Worker，`Server-Timing: total`） |
| 跟踪域 `diy` / `t3` / `top.isuyee.com` 的 `/` | 404 `application/json`，`admin panel is not enabled on this domain` |
| 上述三个跟踪域的 `/campaigns` | 404 `application/json` |

### 302 时延（与 M0 同命令、同探测点）

命令：`NODE_USE_ENV_PROXY=0 node ops/scripts/dev/latency-probe.mjs https://p.isuyee.com/c/41 200 20000 https://example.com/audit-r2-offer`，200 次请求均返回 302，失败 0。

| 指标 | M0 | M1 | 判据 |
|---|---|---|---|
| Worker 侧 `worker;dur` P50 | 217ms | 202ms | — |
| Worker 侧 P95 | 279ms | **272ms** | ≤ 279ms ✅ 未回退 |
| Worker 侧 P99 | 341ms | 335ms | — |
| 客户端首跳 TTFB P95 | 2825ms | 1147ms | 严格 200ms ❌（探测点在中国大陆，由网络往返主导，同 M0 结论，归入 #443） |
| 温度分布（hot / cold） | — | 153 / 47 | 冷击由 cfg/cap 两项 D1 来源判定 |

探测脚本退出码为 1，原因是客户端严格验收（P95 < 200ms）未通过。这是预期结果：M1 的判据是 Worker 侧不回退，不是客户端达标。

## 未完成或未验证项

- [未验证] 报表缓存命中：同一报表请求两次，第二次应返回 `Server-Timing: rc;desc=hit`。需要生产管理员凭据，本机环境变量中没有，下一次带登录态的核验时补做。
- [待测] 次日（2026-12-02）运行 `node --use-env-proxy ops/scripts/dev/cf-usage-baseline.mjs --days 1`，与 M0 对比 KV 写入量和 Worker 请求量。预期：KV 写入明显下降（报表缓存与游标都已不再写 KV）；`/assets/*` 不再计入 Worker 请求。
- [待观察] Workers Issues 是否受 0.05 head sampling 影响。如果错误漏报明显，把 `logs.head_sampling_rate` 提高到 0.2。
- 花费告警：账户已有自动创建的总花费预算告警（`billing_budget_alert`，阈值 $10）；M0 估算的超额为 $0。按产品设置的 `billing_usage_alert` 需要的产品 filter 键无法从 API 元数据中确认，本次不新建，保持只告警、不设 spending limit。

## 回滚

- `wrangler rollback`，或在受控入口按 runbook 回到上一版本。
- 配置可以逐项还原。
- `ae-stats-cache` 两个 KV 命名空间只解绑、未删除，可以重新绑定。
