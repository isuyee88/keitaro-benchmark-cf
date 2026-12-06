# AGENTS.md — 本仓库操作契约

> keitaro-benchmark-cf：跟踪平台对标基准仓（公开仓）。全局《协作准则》见全局 CLAUDE.md；平台仓（isuyee88/affiliate-cloudflare-stack，本机 cloudflare 工作副本）另有其根 AGENTS.md。

## mem0 记忆写入约定（2026-11-07 起）

mem0 插件仅在已安装并启用它的客户端会话边界自动抽取记忆（PreCompact/SessionEnd flush）。Codex 接入的通用 `memory` 图服务不等同 mem0，也不保证自动抽取；检索须按实际 adapter 支持的 category/entityTypes 精确过滤，不能用全图读取冒充精确检索。能力不可用时以仓库文档为准并说明缺口。记忆写入还须遵循当前会话的用户授权。

| mem0 类目 | 本仓记什么 |
|---|---|
| `project_knowledge` | D1 表结构演进（迁移文件链）、Cron 唯一落点约定、KV 语义（含墓碑坑）、Workers Builds 行为 |
| `decisions_and_constraints` | 已定案的取舍及理由（expand-only 迁移守卫、禁裸 `wrangler deploy`、本地只判通断/T02 硬门槛留云端） |
| `workflows` | CI 红绿判据、PR 收敛路径、MaxConv 同步流程、里程碑三要素评审 |
| `problems_and_fixes` | 根因+修法成对的条目（0020 两段式拦截、lint-staged 8191、secrets 禁 job-if 等）；无修法的悬案不记 |
| `results` | 验收数字带命令与退出码出处（e2e 绿数/耗时、TTFB 阈值） |

不记：可从 git history / 计划文档 / GitHub Issue 直接恢复的事实、一次性调试过程、Issue 已跟踪的内容。

## Codex CLI 工作流（2026-11-08 起）

- 三角色能力与验收加载 `track-quality`，遵循 `docs/three-role-quality-contract.md`：客户端302 P95 < 200ms，模块全检、相关依赖抽检、全部模块完成后一次全盘验收。旧300ms记录保留历史口径，不当作新目标达标。

- 阶段入口：项目 Skills 在 `.agents/skills/`，规范正文在 `.codex/.agents/skills/`；`codex-lifecycle` 路由工具、记忆、计划、执行、验证与评审，`track-delivery` 约束完整交付，`d1-migrations` 约束 D1 变更。
- 项目 MCP：`.codex/config.toml` 启用 Cloudflare API MCP（仅 search/docs，OAuth）、OpenAI/Cloudflare 官方文档、Context7 和只读 GitHub 工具；GitHub 写操作继续走已认证 `gh` CLI。不得向账户 MCP 注入宽权限 Cloudflare token，也不得绕过迁移、本地阶段验证和发布门禁。
- 项目审查角色 `.codex/agents/` 为只读。实现后使用 `reviewer`；Worker/D1、CI/发布变更分别加入对应只读专项审查。
- 三角色协作按 [发现、修复与交付规程](docs/three-role-workflow.md)：Codex parity-discovery 只读发现，T3 DeepSeek Harness 按模块实现，Codex deployment-reviewer 独立只读验收；Codex module-engineer 默认负责汇总分类、派发与交接，业务实现仅作为明确启用的备用。最多两个源码/契约/测试数据写集不冲突的模块并行，独立会话与worktree；共享资源验收和发布排队。协调器唯一执行已授权的发布/关闭写操作；T3 Issue 读取、模型实路由和权限边界须先由实际工具调用证明。实际工作树、源码指纹与运行终态先核验，交接检查不替代发布门禁。
- Codex 配置检查与负向测试由 `npm run check:codex`、`npm run test:codex` 执行；二者纳入精确 HEAD 的 `local/preflight` 收据，本地发布入口核验归档收据及真实联调记录。有效合并配置检查为 `npm run check:codex:effective`，实际只读端点烟测为 `npm run smoke:codex`。
- 配置检查通过仅证明配置策略；工具发现、实际调用、真实远程联调与生产验收分别记录，不互相替代。Windows 用户配置变更先备份。

## 模拟生产资源联调授权（2026-11-10 起）

当前生产绑定内的数据是开发测试用的模拟生产数据。用户已授权本地开发服务器直接读写现有生产 Worker/D1/AE 资源，包括新增和更新测试数据；无需逐次申请写入批准，也无需改连 Preview 资源。staging 与生产共享 Worker/D1 是资源拓扑事实，不构成联调写入禁令。删除数据、purge 和其他不可逆清理仍须单独取得用户明确批准；自动化验证不得自动删除远端测试数据。迁移守卫、PR、本地证据与发布验收门禁继续生效。开发入口见 [本地远程联调](docs/local-remote-development.md)。

## 本地验证、PR 与 Cloudflare 发布（2026-11-14 用户修订）

husky pre-commit 仅运行 lint-staged；pre-push 仅运行快速 `npm run lint`（2026-12-03 修订：全量测试不在本地跑）。全量矩阵（lint/typecheck/unit/qa/e2e/cloudflare）由 GitHub Actions `ci.yml` 在 PR/push 时执行。`preflight-push.mjs` / common-dir 收据仍用于 deploy 验收门禁与发布证据，但不是本地测试的主载体；发布门禁校验 PR、收据与产物时仍按既有路径执行。

GitHub Actions 恢复为日常主 CI（2026-12-03 用户修订：仓库已公开、Actions 配额取消，故推翻此前“Actions 已停用”的历史决策）。`.github/workflows/ci.yml` 在 PR / push 到 main 时跑全量测试矩阵——lint、typecheck、unit(vitest)、qa receiver、cloudflare-ops+bundle、e2e(Playwright，CI 用 hermetic `FLOW_LOCAL_FIXTURE=1` workerd+本地 fixture，不使用依赖本机 7897 代理的 preview 模式)、codex 配置自检——并把绿/红写到 PR 状态。**本地不再跑全量 unit/e2e/qa**，只留编辑器式调试与 lint-staged 快检，把本地时间让给代码优化与修复。`preflight-push.mjs` / common-dir 收据仍保留用于 deploy 验收门禁，但不是本地测试的主载体。

剩余差异按完整业务模块归并，同模块的页面、API、存储和运行消费者统一设计、实现及验收，不按单个 Issue、字段或节点逐次发布。使用 `npm run dev:remote` 连接模拟生产资源，集中完成创建/保存/重开、实际投放、回传及查询的模块业务链。`stage-verify.mjs` 记录 build/bundle、真实联调、源树、验收脚本与产物哈希；相同 HEAD/tree、环境、脚本、产物且归档证据匹配时复用，不反复运行全量浏览器。浏览器/E2E 验证默认由 GitHub Actions `ci.yml` 的 e2e job 承担（hermetic workerd+fixture），本地不再反复跑。mock 与真实远端、代码测试与发布核验分别记账。模块归属及交接见 [模块交付契约](docs/module-delivery-plan.md)。

2026-11-27 补充：`npm run dev:local` 一键运行完整迁移链、合成关联 fixture 与真实 Vite/workerd，使用本 worktree 下新的哈希隔离持久化目录、专用本地凭据和外发阻断，不重置已有 `.wrangler/state`。严格 stage 增加 `local-fixture+remote-contract`，本次仅用于 `development-tooling` 范围：本地 CRUD/保存/重开/关联/浏览器及本地 D1 batch/session 验证，与固定 `https://p.isuyee.com` 只读 API 契约分别归档。远端记录 `transport=http-api`、实际部署 tag/version/schema；不声称执行了待发布后端。脚本、fixture、迁移链、Git tree、产物变化使对应证据失效；网络失败撤销当前 stage 成功证书，但可复用未变的 build 和本地业务结果。业务 Worker/迁移/云端 AE、DO、边缘及真实 D1 会话一致性不在该工具 profile 的认证范围，相关模块继续使用完整远端业务证据或另经审查落实对应能力的 profile。旧 `local-remote` 收据兼容；不能编辑 JSON 冒充 `remoteBindings=true`。详见 [分层验证](docs/local-fixture-development.md)。

2026-11-28 补充：Bot UA 模块可使用受约束 `remote-preview` stage。固定运行器用确切构建产物、`p.isuyee.com` edge preview 和根配置真实资源，DO 显式使用现役类；归档候选产物/配置、资源、安装版本、源码差异范围和真实保存/Flow/AE 证据。只允许已核对兼容的 Bot UA 源码范围，DO、迁移、协议、依赖锁文件及其他业务变更拒绝该 profile。原 Vite `local-remote` 与 fixture 语义不变，现役 bypass 部署的 reader-floor authority 继续按精确部署校验。操作见 [本地远程联调](docs/local-remote-development.md#域名查询与候选远程预览)。

经独立审查的模块 PR 正常合并后，在干净且等于远端 main 的 checkout 运行 `node ops/run.mjs deploy prod --yes`。该唯一入口核验 merged PR、PR head/merge tree、收据和产物，执行真实 D1 drift、expand-only 迁移、DO 生命周期、capture 撤销/注册、单次上传和必要的安全回滚。每次上线只做真实版本/健康/关键绑定的最小只读核验，不重复运行已在本地远程阶段通过的业务矩阵；全部模块完成后，对照原 HTML 和业务任务做一次全系统线上验收。历史 strict 8/0/0 证据保留原样，新的最小核验不得伪称执行了点击、转化或全流程。`--yes` 只免交互，不免门禁；禁止裸 `wrangler deploy`、直推 main、伪造证据和自动删除远端数据。阻塞/事故场景可显式使用 `deploy prod --yes --bypass`（须用户书面授权）：跳过 preflight/stage/reader-floor 证据门禁，但仍要求干净 exact-main、已合并 PR 的 head tree 一致、本地 build/bundle、标准 `gh-<sha>` tag 与可解析 release message，并完整执行 D1、DO、capture、单次上传与健康核验；release.json 记录 `evidenceMode=bypass`，且该发布不得作为后续 strict 模式的 reader floor。

2026-11-28 用户明确授权：“当前项目授权绕过这个要求，因为你老是卡在这个地方”。在本项目已授权的模块迭代中，遇到 preflight/stage/reader-floor 证据门禁阻塞可继续使用既有受控 `deploy prod --yes --bypass`，无需每批再次询问。仍先完成与改动匹配的测试和独立审查，如实记录未通过或缺失的证据与 bypass 发布身份；本授权不豁免正常 PR、干净 exact-main、构建、D1/DO/capture、单次上传和上线健康核验，也不包含远端删除或 purge。

当前只允许本机作为发布主机；Git common directory 排他锁覆盖所有 worktree，残留锁不自动抢占。远端状态重读不是跨机器原子锁，启用第二发布主机前必须设计共享租约。按可独立回退的完整模块批次发布；仅协议读写兼容、不可逆迁移或实际依赖需要时拆批，并写明原因。发布脚本必须在审查后落实上述核验策略才能使用，不能用手工跳过旧门禁代替改代码。当前操作源见 [本地发布手册](ops/runbook/local-release.md)；GitHub Actions 已恢复为主 CI（见 `.github/workflows/ci.yml`），旧 Actions runbook 仅作历史参考。

2026-11-27 #453 独立 authority 契约：经独立审查合入的 `verify-reader-floor <original-release-UUID> --yes` 只可为 release `e517e6f1-b89e-4125-8595-64067be7d82c`、version `08cf8f61-8845-44d9-a1cc-1bb5e7bb0fbc`、deployment `0f1e3d9e-ec98-4e2e-8fbe-02bf7dab7ecc` 建立 `verified-installed-floor`。原 success+bypass 归档保持原字节、原身份；新的独立证明才是 authority。入口须在干净 exact-main 上持现有 common-dir 锁，只读远端，重验原 PR/source/产物字节、同版本 ETag、协议/DO/资源、迁移与 capture，以及固定受审采集器产生的真实业务原始观察；health、fixture、成功标签均不能补业务缺口。产物 manifest 与 ETag 不能互作 SHA-256。真实业务采集在入口外，未证明则不得发索引。同版本新 deployment、secret successor、restoration 不继承该 authority；首版禁止使用它自动回滚并创建新 deployment，下一发布失败须留人工对账。下一次 strict 成功后仍按既有 strict 路径处理。详细输入、存档和幂等规则见本地发布手册。

隔离的 Landing QA 接收器使用固定辅助入口 `node ops/scripts/dev/landing-qa-release.mjs --yes`，只允许 `keitaro-landing-qa` / `landing-qa.isuyee.com` 和单个 SQLite DO，共用上述发布锁及 PR/preflight 门禁。其独立本地 workerd/浏览器 stage 不代表跟踪平台远程业务验收；不得通过该入口发布跟踪 Worker、绑定其数据资源或执行删除。完整约束见本地发布手册第 7 节。

## 清理与替代（2026-11-12 起）

### 🚫 清理硬约束（2026-12-04 用户明令，最高优先级）

**清理代码时不得丢失功能、不得降级能力、不得影响性能与用户体验。** 违反即回滚。

- 判据从紧：必须**多挖、深挖**，确认目标确实是「应丢弃的 / 多余的 / 冗余且无意义的」，才可以清理。
  拿不准 → **不清理**，先报告。
- 明确**不得清理**的类别（用户点名的例子）：**参数别名（inbound parameter aliases）**，以及任何用户可见、可配置、影响投放效果的功能面。
- 清理前必须回答三问并留下证据：
  1. 全仓引用检索结果（含动态键、字符串拼接、配置/数据里的键名）；
  2. 该能力是否有**存量数据**依赖（表列、KV 值、AE 投影、用户配置）；
  3. 是否有测试/文档/Issue 仍在承诺它。
- **往返契约**：任何「写入宽松、读取严格」的不对称校验都算潜在功能丢失源。
  写入端接受的输入，读取端必须能解析；反之亦然。新增/修改此类校验必须补往返测试。
- 清理 PR 必须声明：删了什么、为什么可删、引用检索证据、回归测试结果。
  不允许以「重构 / 精简 / 瘦身」为名顺带删除用户可见能力而不声明。

**历史教训（不得重犯）**：2026-12-04，用户在生产把 `source` 别名写成 `source, utm_source，sid`（中文输入法的全角逗号）。
写入端只校验长度，读取端按 ASCII 逗号切分并要求每个 token 合法 → 一个全角逗号使**整份**别名映射被判无效，
17 个槽位全部静默失效数小时，只有一条 `console.warn`。修复方式为读写两侧 NFKC 归一化 + 补充往返测试。


- 无用即删：孤立/无引用/已被后继覆盖的代码、脚本、文档、分支、Issue 直接清理，交付说明附清理清单与判定证据（引用检索、PR 合并记录、Issue 覆盖关系）。
- 落后即换：确认存在能完整替代现有功能逻辑的更优方案时，先报告（旧→新、范围、迁移与回滚路径）再替换。
- 目标是**完整替代 Keitaro**，不止对齐：优先用 Cloudflare 原生能力做 Keitaro 做不到的事（账户域名/三级域名管理、`request.cf` 全字段 Bot 判定、Workers 原生性能），并按需配置 MCP/工具提升效率。

## 零等待异步交付与 GitHub Actions 自动部署（2026-12-04 起）

为消除「本地等待 CI / 部署」的阻塞，全仓交付与部署统一走以下零等待闭环：

1. **零等待交付入口**：完成编码后，一律调用 `node ops/scripts/dev/module-deliver.mjs autopilot`：
   ```bash
   node ops/scripts/dev/module-deliver.mjs autopilot \
     --branch <branch> --title "<title>" --body <pr-body-file> \
     [--dir <worktree>] [--tests a.test.ts,b.test.ts] --no-wait --auto-merge
   ```
   - **本地失败即告警**：先运行 `--tests` 与 `verify`（双 `tsc` + 全仓 `eslint` + `prettier`）；任一失败立即向 `http://127.0.0.1:8788/local`（带 `x-local-token` 校验）推送失败事件并退出 `1`，不污染远端。
   - **本地通过即异步**：自动 `commit` → 经 `gh-git.mjs` `push`（支持新分支 `.github/workflows/` 检测）→ 开 PR → 开启 `gh pr merge --auto --merge`（仓库已开启 `allow_auto_merge`），**不等 CI 立即返回**，立刻推进下一项工作。
2. **GitHub Actions 自动测试与自动部署**：
   - `ci.yml` 执行阻塞门禁（`quality`、`ops-gate`、`unit`、`qa`、`cloudflare`）；`e2e` / `perf` / `codex` 非阻塞。阻塞门禁全绿后 GitHub 自动合并 PR。
   - `.github/workflows/deploy.yml` 监听 `main` 上 `ci` 成功 → 使用 `./.github/actions/setup-workspace`（`.node-version` = 24）生成并发布 `local/preflight` 精确 HEAD 状态 → 调用仓库唯一发布入口 `node ops/run.mjs deploy prod --yes`（strict 门禁合法通过，禁止裸 `wrangler deploy`）→ 完成后校验 `/api/health`。
3. **实时事件回推到 Agent（`agent-inbox`，2026-12-06 起）**：
   - Cloudflare Tunnel `dsh-webhooks`（`https://hooks.isuyee.com`）将 GitHub `workflow_run` / `pull_request` Webhook 实时转发至本机 `ops/scripts/dev/webhook-receiver.mjs`（仅绑 `127.0.0.1:8788`，强制 `HMAC-SHA256` / `x-local-token` 常量时间校验）。
   - 所有事件（本地脚本、CI、合并、部署）统一写入 `.agent-inbox/queue/<ts>-<id>.json`（一个事件一个文件、原子 rename、`.gitignore`）；`notify.mjs` / `run-report.mjs` / `module-deliver.mjs` / `webhook-receiver.mjs` 都是「先写收件箱、再走 HTTP」，receiver 挂掉不丢本地事件。
   - **Agent 用法**：把 `node ops/scripts/dev/agent-inbox.mjs wait --timeout 900` 作为后台 job 启动 → 有新事件时进程退出并输出 JSON（DSH job 完成通知带回会话）→ 处理完 `ack --id <id>`（或 `ack --all`）→ 需要时再重启 watcher。`wait` 退出码 3 = idle。
   - 兜底：`node ops/scripts/dev/agent-inbox.mjs reconcile --since 120` 用 `gh run list` / `gh pr list --state merged` 补齐 receiver 漏掉的事件（id 稳定 `reconcile:run:<id>:<conclusion>` / `reconcile:pr:<n>`，重复执行不产生重复事件）；`prune --days 30` 清理。
   - 事件 schema v1：`source/kind/project/branch/pr/sha/runId/stage/ok/summary/error/durationMs/artifact`；错误截断 4KB，**不得**写入 secret/token/完整请求体。
   - **合并安全**：main 尚未启用分支保护时，`autopilot --auto-merge` **不会** arm GitHub auto-merge（否则会在 CI 完成前合并），改为后台 `merge-when-ready --early`；required 门禁 = `quality`（`lint + typecheck`）、`ops`（`ops release-gate self-tests`）、`unit`（`unit (vitest)`）、`qa`（`unit (qa receiver)`）、`cloudflare`（`cloudflare-ops + bundle`），映射见 `ops/scripts/dev/delivery-gates.mjs`。
   - **D1 用量归因（opt-in）**：请求头 `x-d1-usage` 与 secret `D1_USAGE_TOKEN` 完全一致时，服务端包装本次请求的 DB 绑定并回 `x-d1-usage: q=.. r=.. w=..`（`first()` 无 meta，`rows_read` 为下限）；探针 `ops/scripts/dev/io-attribution.mjs`。未配置 secret 即完全关闭。
4. **基础设施单一入口约束（#719 / #753）**：
   - 新增或重构后端 D1 访问一律使用 `src/infra/db/`（`queryAll` / `queryOne` / `executeSql` / `executeBatch` / `prepareStmt` / `chunkedInQuery` / `dbSession`），禁止在路由与业务模块中新增裸 `.prepare(...)`。
   - 新增或重构缓存与 KV 访问一律使用 `src/infra/cache/`（`readThroughKvJson` / `writeThroughKvJson` / `invalidateKvKey` / `readThroughEdgeJson` / `TieredCache` / `CACHE_TTL`）。

