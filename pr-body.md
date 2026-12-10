## 背景

Issue #1196 (D10 F4-P1) 的旧尝试把 `test:ops` 改成全量 glob `ops/**/*.test.mjs`，把需要**真实发布机 / 已装 IPDB-ASN 分类器环境**的深度证据测试也带进 CI，导致 ops-gate 阻塞门禁 5 个失败，PR 已关闭。

本 PR 改用**精选白名单补充**的正确方式：保持显式白名单（不 glob），只把「CI 可跑」的确定性守卫测试补进 `test:ops`，同时显式排除需要真实环境的深度证据测试（保持发布机执行，不进 CI）。

**硬约束遵守**：不删除/不放宽任何既有 ops 测试；不改 `.github` 门禁（`ci.yml` ops-gate 仍调 `npm run test:ops`）；不 glob。

## 改动

仅 `package.json` 的 `scripts["test:ops"]` 白名单扩展（1 行）。

- 改前：**20** 个测试文件
- 改后：**74** 个测试文件（新增 **54** 个 CI 可跑守卫，其余 20 个原样保留）
- 排除（**不进 CI**，保持发布机执行）：`local-reader-floor-*`、`*asn*evidence*`、`*-cloud*`、`prod-*`、`*-evidence*` 等深度证据测试，以及 `ops/scripts/prod/reconciliation.test.mjs`。

新增 54 个文件的**逐文件 CI 可跑理由**见下方分组。

## 新增白名单（54 个）

### A. 纯逻辑 / 内存自测（无网络、无真实产物）

| 文件 | CI 可跑理由 |
|---|---|
| `ci/cf-bindings-audit.test.mjs` | 读仓库内 `wrangler.jsonc` + `migrations/` 做模块审计，纯本地 |
| `ci/release-record.test.mjs` | 纯函数单测（release/activeDeployment/healthyRelease 判定），无 I/O |
| `ci/verify-issue.test.mjs` | issue-checks 清单结构 + renderMarkdown 纯逻辑自检 |
| `dev/build-bot-ua-seed.test.mjs` | 纯函数（UA 字面量平移/seed 构建） |
| `dev/bundle-copy.test.mjs` | 纯函数（copy 泄漏检测） |
| `dev/cf-usage-pricing.test.mjs` | 纯价格表/计费计算单测 |
| `dev/codex-mcp-smoke.test.mjs` | fetch 全程 mock，零网络请求；验证脱敏/超时/退出码 |
| `dev/codex-preflight.test.mjs` | 内存文件 Map + smol-toml，纯配置校验 |
| `dev/deploy-cli.test.mjs` | 纯 CLI 参数解析 |
| `dev/latency-probe.test.mjs` | 本地 127.0.0.1 http server + 探测子进程，无外部依赖 |
| `dev/net-env.test.mjs` | 纯路径/代理/参数解析（test:cloudflare 已在跑） |
| `dev/perf-admin-list.test.mjs` | 纯 Server-Timing / p50 计算 |
| `dev/provider-route-probe.test.mjs` | 纯校验器判定，无网络无子进程 |
| `dev/worker-domain-reconcile.test.mjs` | fetch mock，域名对账纯逻辑 |
| `dev/worktree-hygiene.test.mjs` | 纯解析/分类/只读守卫 |

### B. 本地 127.0.0.1 服务 / 临时目录（不读真实 local-releases、不连生产）

| 文件 | CI 可跑理由 |
|---|---|
| `dev/acceptance-harness.test.mjs` | 临时目录 checkpoint/journal，无网络 |
| `dev/acceptance-receiver.test.mjs` | 内存 receiver，无网络 |
| `dev/admin-session.test.mjs` | 本地 http server + ProxyAgent 隧道限 127.0.0.1，认证守卫；`.ts` import 与既有 prod-smoke/prod-verify 一致 |
| `dev/bot-ua-stage.test.mjs` | mock io + mock fetcher，无网络 |
| `dev/check-bundle.test.mjs` | 临时 dist + 子进程跑 bundle 守卫 |
| `dev/domain-api-forward.test.mjs` | 本地 http server + mock upstream |
| `dev/domain-vite-config.test.mjs` | 用已装 vite 解析仓库配置，纯本地（拒绝私有路径守卫） |
| `dev/expand-only-guard.test.mjs` | EOG_MOCK_APPLIED + wrangler shim，本地 |
| `dev/expand-only-guard-tokenization.test.mjs` | EOG_MOCK_APPLIED，本地 |
| `dev/extract-decls.test.mjs` | 临时文件 + CLI，本地 |
| `dev/handoff-ledger.test.mjs` | 临时台账文件，hermetic |
| `dev/landing-qa-browser-storage.test.mjs` | browser mock，纯断言 |
| `dev/logs-stage.test.mjs` | 纯逻辑 + 参数校验子进程，本地 |
| `dev/mobile-search-stage.test.mjs` | 纯逻辑 + mock browser/io |
| `dev/shared-flow-stage.test.mjs` | 临时 journal + mock，本地 |
| `dev/shared-flow-stage-journey.test.mjs` | mock browser/readback，本地 |
| `dev/shared-flow-stage-transport.test.mjs` | mock fetch transport，本地 |
| `dev/workbench-stage.test.mjs` | mock browser/io + 纯逻辑契约 |
| `dev/reader-floor-business.test.mjs` | 临时目录 + mock collect（账号不匹配即拒绝，不发请求） |
| `dev/reader-floor-landing.test.mjs` | 纯逻辑 + 临时目录 |
| `dev/reader-floor-asn-contract.test.mjs` | 临时目录；collect 在读取前即因账号不匹配拒绝，不需已装 classifier |
| `dev/reader-floor-stage.test.mjs` | `recoveryFixture` 全部落在临时目录，fetch/start 全 mock，不读真实 local-releases |

### C. 真实 git / 迁移链 / 工作流文件但全本地、确定性

| 文件 | CI 可跑理由 |
|---|---|
| `dev/agent-handoff.test.mjs` | 临时 git 仓库 + 本地 git 二进制，无网络 |
| `dev/campaign-flows-migration-report.test.mjs` | CFR_MOCK_ROWS 注入，重对账判据，本地 |
| `dev/campaign-flows-rollback-drill.test.mjs` | 内存 `node:sqlite` + 仓库迁移链，无远程 |
| `dev/conversion-history-stage.test.mjs` | 本地 journal + mock，无网络 |
| `dev/fixture-stage.test.mjs` | 临时 git 仓库 + mock io + 仓库文件，确定性 |
| `dev/local-fixture.test.mjs` | 内存 `node:sqlite` + 仓库迁移/fixture，本地 |
| `dev/pre-push-fast.test.mjs` | 临时 git + 收据 mock，本地 |
| `dev/preflight-push.test.mjs` | 临时 git + 读 `.github/workflows/deploy.yml`，确定性守卫 |
| `dev/recover-rollback.test.mjs` | 临时目录 + mock fetch/invoke，确定性 |
| `dev/release-verification-profile.test.mjs` | 纯函数 + 快照，无网络 |
| `dev/remote-contract.test.mjs` | fetcher/curl 全部 mock，零网络 |
| `dev/remote-preview-ready.test.mjs` | EventEmitter 纯逻辑 |
| `dev/remote-preview-stage.test.mjs` | 本地 http server + 临时目录 + mock git |
| `dev/landing-qa-release.test.mjs` | io 全 mock，判定逻辑单测 |
| `dev/landing-qa-stage.test.mjs` | 临时目录 + invoke mock + 仓库 JSONC，本地 |

### D. CI 门禁直读相关（确定性守卫）

| 文件 | CI 可跑理由 |
|---|---|
| `ci/verify-local-preflight.test.mjs` | gh spawnSync 全 mock，无网络 |

## 排除项（明确不进 CI，保持发布机执行）

- `ops/scripts/dev/local-reader-floor-asn-evidence.test.mjs`、`local-reader-floor-recovery-adapter.test.mjs`、`local-reader-floor-recovery.test.mjs`（`local-reader-floor-*`）
- `*asn*evidence*`：`local-reader-floor-asn-evidence.test.mjs`
- `*-cloud*`：`dev/cloudflare-dev.test.mjs`、`dev/cloudflare-doctor.test.mjs`、`dev/cloudflare-readonly.test.mjs`
- `*-evidence*`：`ci/release-evidence.test.mjs`、`dev/latency-probe-evidence.test.mjs`、`dev/local-upload-confirmation-evidence.test.mjs`、`dev/preflight-evidence.test.mjs`、`dev/local-reader-floor-asn-evidence.test.mjs`
- `prod-*`：`dev/prod-smoke.test.mjs`、`dev/prod-verify.test.mjs`（已存在白名单，原样保留）、`ops/scripts/prod/reconciliation.test.mjs`
- 外加不 glob 保持显式挑选；不评审在 CI 里重跑深度证据。

> 注：`local-reader-floor-asn-evidence.test.mjs` 等因需要**已装 IPDB-ASN 分类器 / 真实 installed 产物**，必须留在发布机执行，故按任务列明的 `local-reader-floor-*` / `*asn*evidence*` 排除，不进 CI。

## 一处小改（测试可跑性修复，非放宽守卫）

`dev/shared-flow-stage.test.mjs` 中两处 `spawnSync` 的 `timeout: 5000 → 20000`。这两个用例要用子进程 `import` 重模块 `shared-flow-stage.mjs`（再叠加并行套件负载），5s 墙钟预算太紧，实测 5072ms 触发 `ETIMEDOUT`（全量跑 1082 用例仅此 1 例 flake）。提升为 20s 只增大装载预算，**断言本身不变**（仍验证 CLI 在 `setInterval` 持有句柄时主动退出、失败时脱敏），属「小改测试使其 CI 可跑」的合理修复。

## 验证

- 本地 `npm run test:ops` exit 0，74 文件 / 1082 用例全部执行（最后一轮复跑 1082/1082 通过）；覆盖数 1082 > 原 624。
- 未触碰 `.github` 门禁定义；`ci.yml` ops-gate 仍调用 `npm run test:ops`，白名单扩展即让这些守卫在 CI 中被强制执行。