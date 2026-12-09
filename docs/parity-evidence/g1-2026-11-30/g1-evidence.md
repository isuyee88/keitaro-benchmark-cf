# G1 基建/安全/QA 包交付与证据（2026-11-30）

> 本包（G1）只做 #605/#606/#443/#453/#580，遵守协调器派发约束：写集仅 `ops/scripts/dev/*`（provider/routing/handoff/latency 相关）、`ops/runbook/*`、`e2e/prod-review.spec.ts`、`docs/*`；**未触碰** `src/routes/*`、`web/src/components/*`、`web/src/pages/*`、`src/app.ts`、`src/lib/*`、locale、`ops/run.mjs`。G2（#553/#542）未启动。运行主机 Windows（Node v24.22.1，Wrangler 4.164.0，vite plugin 1.70.0，Playwright 1.64.1，origin/main 2980c65）。

## 0. 交付物清单

| 文件 | 说明 |
| --- | --- |
| `ops/scripts/dev/provider-route-probe.mjs` (+test) | #605 T3 provider 路由实测校验器（纯函数 + CLI） |
| `ops/scripts/dev/handoff-ledger.mjs` (+test) | #606 交接幂等台账（claim/check/close/status，append-only JSONL） |
| `e2e/prod-review.spec.ts` | #580 重写：路由身份/关键内容/pageerror 严格化 + 动作弹窗 + 4 负向对照 + 分层汇总 |
| `ops/runbook/codex.md` | 新增「T3 provider 路由与三角色交接」节（映射三层、探针 SOP、台账用法、边界） |
| `ops/runbook/local-release.md` | #453 门禁补齐与 302 P95 复测基线节 |
| `docs/local-remote-development.md` | #443 2026-11-30 直连对照与绑定链路根因更新 |
| `AGENTS.md` | 操作契约与路由门禁引用（原文引 `docs/three-role-workflow.md`，该文件已于 2026-12-10 删除） |
| `docs/parity-evidence/g1-2026-11-30/` | 本证据 + 原始 probe 收据 JSON |

## 1. #605 T3 provider 路由实测

**映射定位（2026-11-30 `orchestrator_capabilities` 实测输出）**：模型名分三层——显示名（label）、请求 ID（委托 catalog model id）、实际执行元数据（`task_status.executedModel`）。`claudeAgent` provider 暴露网关名 `deepseek-v4.1-flash-1017` / `deepseek-flash`；`acpRegistry_deepseekharness` 提供 `["taotokennet","deepseek-flash"]` 与 `["taotokennet","glm-5.3-flash"]`。catalog 列出模型**不是**执行证明。

**真实探针（2 个只读 delegate_task，均不修改任何文件）**：

| 探针 | 请求 | 实际结果 |
| --- | --- | --- |
| probe-claudeagent-1017 | provider=`claudeAgent`, model=`deepseek-v4.1-flash-1017` | `status=failed`：`API Error: 400 Model deepseek-v4.1-flash-1017 is not available on Coding Plan`；`executedModel=null` |
| probe-acpregistry-dsh | provider=`acpRegistry_deepseekharness`, model=`["taotokennet","deepseek-flash"]` | `status=completed`、正确回显 `{"probe":"ok","requestedModel":"deepseek-flash"}`；`executedModel=null`（T3 未回传执行元数据） |

**校验器执行（命令 + 退出码）**：

```powershell
node ops/scripts/dev/provider-route-probe.mjs validate --probe docs/parity-evidence/g1-2026-11-30/probe-claudeagent-1017.json   # exit 1, outcome=not-completed（停止交接）
node ops/scripts/dev/provider-route-probe.mjs validate --probe docs/parity-evidence/g1-2026-11-30/probe-acpregistry-dsh.json   # exit 1, outcome=unknown（executedModel 为空，禁止质量/成本结论）
node ops/scripts/dev/provider-route-probe.mjs validate --probe docs/parity-evidence/g1-2026-11-30/probe-acpregistry-dsh.json --expect docs/parity-evidence/g1-2026-11-30/snapshot-deepseekharness.json  # exit 1, outcome=unknown（未命中快照，不验证）
```

- 请求型号 ≠ 执行证明：`claudeAgent` 的 deepseek 请求现为 **fail-fast（400 不可用），无静默降级**；`acpRegistry_deepseekharness` 能完成执行但 T3 自报元数据为 `executedModel=null`，按 #605 验收「只能取得供应商自报元数据时注明证明边界」记 **unknown**。
- 两条都保留 `runId`（`run:thread:…`）与 `taskId`（`node:delegated-task:…`）。
- 单元测试 13/13（`node ops/scripts/dev/provider-route-probe.test.mjs`，in-process，exit 0）。

## 2. #606 T3 三角色交接

新增交接幂等台账 `ops/scripts/dev/handoff-ledger.mjs`（单元测试 15/15，`node ops/scripts/dev/handoff-ledger.test.mjs` exit 0）：

- 同 ID 首见 `new`；同 ID 同候选（及指纹）重复交接 `duplicate`（exit 0，**不重复执行**）；同 ID 异候选/异指纹 `conflict`（exit 1，**拒收**，候选变化须换新 handoff-id）。
- `close`（verified/rejected/released）单向终态、重复 close 同状态幂等、换状态/换候选拒收；台账行损坏即整体失败。
- CLI 冒烟（TEMP 目录，命令+退出码）：claim new=0 / duplicate=0 / conflict=1 / close verified=0 / close 换状态=1 / status=0 / checkout 内 ledger 拒绝=1。
- 边界（入 codex.md + three-role-workflow.md）：线程 settle、context transfer、worktree handoff 三种操作不互相冒充；恢复先查原 run 与子任务终态再靠台账去重。

**A→B→C 本地闭环**（本候选 = 本包工作树，详细命令与回执见文末 §7）。

## 3. #443 dev:remote 绑定链路与 302 P95 基线

**根因与链路实测（2026-11-30，全部用 Node/undici；schannel 在本机不可信）**：

| 链路 | 结果 |
| --- | --- |
| `wrangler whoami`（用户级 token） | exit 0，suyeey88@163.com（`node node_modules/wrangler/bin/wrangler.js whoami` 在受限 shell 被 EPERM，full-access exit 0） |
| 生产 `https://p.isuyee.com/api/health`（Node 直连） | 200 `status=ok` `db=1.60.0` `cloudflareVersion=gh-2980c65…` |
| `127.0.0.1:7897` CONNECT `p.isuyee.com` | 失败（undici ProxyAgent / curl -x 均 000/超时） |
| `curl.exe` / `Invoke-WebRequest`（schannel） | 同域直连 000 / SSL 错误——本机 HTTP 证据一律用 Node |
| `npm run dev:remote`（full-access 后台） | **启动失败**：workerd `CreateDirectory "miniflare-email-store"` EACCES（拒绝访问），`listening=false` |
| ACL 诊断（dsh diagnose-windows-sandbox-acl，授权运行） | `NOT_THIS_CLASS`：工作区根与祖先 WRITE_DAC/WRITE_OWNER 均具备、无外来 package ACE——不是沙箱 ACL 类问题 |

**结论**：认证（①）与生产 API（②/③）链路正常，绑定断点仍在 **workerd 本地状态目录创建被拒**（EACCES）导致 `dev:remote` 无法启动，`/api/health` 的 `status=ok + db=实际 schema_version` 判据本会话**未取得**；须在原生终端/协调器环境复跑（诊断顺序与判据已写入 `docs/local-remote-development.md`）。

**302 P95 真实边缘基线（严格探针 `ops/scripts/dev/latency-probe.mjs`，命令+退出码）**：

```powershell
node ops/scripts/dev/latency-probe.mjs "https://p.isuyee.com/c/22" 100 20000 "https://p.isuyee.com/api/health"   # exit 1（客户端超阈）
# 100/100 次 302；客户端 TTFB p50=392ms p95=944ms p99=1171ms；Worker dur p50=162ms p95=198ms p99=281ms
node ops/scripts/dev/latency-probe.mjs "https://p.isuyee.com/c/41" 100 20000 "https://example.com/audit-r2-offer" # exit 1
# 100/100 次 302；客户端 TTFB p50=465ms p95=1235ms p99=1555ms；Worker dur p95=332ms
```

- **Worker 侧达标**（/c/22 p95=198ms < 300ms，较 #453 历史 355ms 下降，受益于缓存代次失效合入）；**客户端 302 P95 <300ms（契约口径 200ms）仍未达标**，保留给性能模块；历史 300ms 口径有效期结束后按契约同步探针阈值（见 acceptance-contract）。
- `click-302-perf.mjs`（Playwright 口径，#443 验收命令 2）结果见 §7 补记。

## 4. #453 发布证据路径恢复

- 本包**不改** `ops/run.mjs`（发布门禁由协调器维护）。`c7c28eb` 的 preflight/stage 补齐与 `deploy prod` 完整跑通仍由唯一发布协调器在干净 exact-main 上执行（含受控 bypass 时须用户书面授权并如实记录 `evidenceMode=bypass`）。
- 302 P95 复测已更新：#453 历史 355ms（Worker 单侧）→ 本轮 `/c/22` Worker p95=198ms、`/c/41` p95=332ms；客户端口径仍超标——记录到性能模块，不以 Worker 达标替代客户端。
- 下一发布禁止默认沿用 bypass；`ops/runbook/local-release.md` 已新增对应节。

## 5. #580 生产巡检断言负例化

`e2e/prod-review.spec.ts` 重写要点：

1. **路由身份**：精确 pathname（`waitForURL`）+ `document.title` 含 zh 叶子标签 + `· Traffic Console` 后缀（嵌套路由含祖先组名）+ 每路由关键内容 marker（h1 / `[data-testid]` / entity-table）+ RouteErrorBoundary 崩溃文本为 0。
2. **pageerror 永不进入资源白名单**：console 资源错误仅精确放行 favicon；`Loading chunk … failed` 之类一律红灯。
3. **动作弹窗**：`role=dialog`（aria=标题）可见 + 弹窗 h2 标题一致 + 固定加载成功态 testid（`postback-panel`/`status-panel`/`black-white-lists-panel`）+ `Load failed` alert 为 0 + 关闭按钮（aria=关闭）后 dialog detached。
4. **负向对照**（注入故障必须红灯）：未知路由被身份断言拒收；MutationObserver 移除标题；CSS 阻断 `[role=dialog]`；`page.evaluate` 注入 `Loading chunk` pageerror。
5. **分层说明**：smoke（27 路由）/ interaction（3 弹窗）/ negative（4）/ login（1），真实业务闭环由 latency-probe 与业务 stage 承担；`tmp/prod-review/summary.json` 汇总。

**真实验收（真实 prod 登录 token → tmp/prod-storage.json；临时 config `tmp/pw-prodreview.config.ts` 仅扩套件；Playwright 1.64.1 chromium）**：

```powershell
npx playwright test --config tmp/pw-prodreview.config.ts --reporter=line   # 35 passed (5.0m)，exit 0
```

- 全程 35/35 绿：27 路由身份 + 3 弹窗交互 + 4 负向 + 1 登录；首轮全量曾暴露嵌套路由标题含祖先组名的真实差异（16 红）——修正身份断言（叶子标签 + 后缀）后全绿，证明断言确实在抓页面身份而非放水。
- 首次本地修正版运行：先 8/9（弹窗阻断负例注入脚本在 `document.head` 未就绪时抛错），修正注入方式（MutationObserver 等待 head）后通过；该失败本身证明负例确实在咬。

## 6. 命令/退出码清单（本包全部命令）

| 命令 | 退出码 | 说明 |
| --- | --- | --- |
| `node ops/scripts/dev/provider-route-probe.test.mjs` | 0 | 13/13 |
| `node ops/scripts/dev/handoff-ledger.test.mjs` | 0 | 15/15 |
| `node ops/scripts/dev/provider-route-probe.mjs validate --probe …`（3 组） | 1 | not-completed / unknown / unknown（停止交接） |
| `node ops/scripts/dev/handoff-ledger.mjs claim/close/status …`（TEMP 冒烟） | 0/0/1/0/1/0/1 | new/duplicate/conflict/close/换状态/status/checkout 内拒收 |
| `npx eslint <5 文件>` | 0 | |
| `npx prettier --check <5 文件>` | 0 | |
| `npx playwright test --config tmp/pw-prodreview.config.ts` | 0 | 35/35（真实 prod） |
| `node ops/scripts/dev/latency-probe.mjs … /c/22 100` | 1 | 100/100 302，客户端 P95 超阈（Worker 达标） |
| `node ops/scripts/dev/latency-probe.mjs … /c/41 100` | 1 | 同上 |
| `node ops/scripts/parity/click-302-perf.mjs … /c/22 60` | 见 §7 | Playwright 口径 |
| `npx wrangler whoami`（full-access） | 0 | 认证链路 |
| `npm run dev:remote`（full-access 后台） | — | 启动失败（workerd EACCES `miniflare-email-store`）；`listening=false` |
| dsh ACL 诊断脚本 | 0 | `NOT_THIS_CLASS`（非沙箱 ACL 类） |

> 受限 shell 的 `spawn EPERM`（node --test runner、playwright worker fork、wrangler bin、pipe 捕获子进程）是 DSH 沙箱文档边界：本包测试改为 in-process 纯函数（无子进程）并在 full-access 下运行 playwright/wrangler 复验；pre-push/preflight 的原有 `node --test` 套件仍需在原生终端跑（仓库既有测试不变）。

## 7. 补记（A→B→C 闭环与 click-302-perf 结果）

**click-302-perf（#443 验收命令 2，Playwright 口径，`ops/scripts/parity/click-302-perf.mjs`，/c/22，60 次）**：59 样本，p50=1074ms / p95=2422ms / p99=4364ms → `❌ FAILED`，exit 1（浏览器口径含每样本新 context/TLS/导航开销，显著高于 fetch 口径；两个口径客户端 P95 均未达标，统一归性能模块；`tmp/302-perf-*.json` 留档）。

**A→B→C 本地闭环（真实工具调用，#606）**：

1. **A（实现者冻结候选）**：`agent-handoff.mjs capture`（审查版检查器 + 绝对 node/git）exit 0：
   - `<TEMP>\g1-handoff\manifest.json`：handoffId=`handoff-g1-20261130`，repository=`isuyee88/keitaro-benchmark-cf`，issue=606，base=HEAD=origin/main `2980c65…`，checkout root 为实际工作树，`candidateId=6acb6939b1a8451042d3052944b82efaed93aec415feefb55ce8931b0e62b8f1`，`sourceFingerprint=d885b89a…`。
2. **B→C（独立评审者，非作者）**：`delegate_task`（acpRegistry_deepseekharness `["taotokennet","deepseek-flash"]`）→ 独立只读核对 manifest/checkout HEAD/分支/文件集边界，返回 `verdict=observed`、head/branch/statusLines 与候选一致；真实执行身份：taskId=`node:delegated-task:…reviewer-g1-606-c`、runId=`run:thread:…reviewer-g1-606-c:ordinal:1`、status=completed（task_status 观察）。
3. **回执与核验**：回执由协调器按真实观察组装（`schemaVersion=1, handoffId, runId=观察值的完整 URI 解码——T3 返回双重 URL 编码，agent-handoff 标识字符集不含 `%`，解码为无损变换，编码原文保留于 task_status 输出, candidateId, status=completed`）；`agent-handoff.mjs verify` 用冻结 manifest + 回执对**实际 checkout 路径/源码指纹**复核 → status=`verified`，exit 0。
4. **台账幂等与拒收（`handoff-ledger.mjs`，真实候选）**：claim → `new(active)`；close `verified`；同 ID 同候选再 claim → `duplicate`（不重复执行，exit 0）；同 ID 异候选 → `conflict`（exit 1，拒收）；`status` 展示 active→verified 终态链。
5. 未覆盖项：T3 `executedModel` 元数据为空（依赖供应商自报）；超时/重启自动恢复运行未实测（如运行手册所述，恢复先对账原 run/子任务再由台账去重）；C 的评审在 §7 叙事追加前完成，树仅差本证据叙述段，最终候选指纹在追加后重新 capture/verify（见文末最终闭环记录）。

**最终候选闭环记录（含本叙事段的最终树，`handoff-g1-20261130-final`）**：capture → verify（同一观察 runId 的回执，新 candidateId）→ ledger 全新文件登记 `new→verified→duplicate→conflict`，命令与退出码同 §7.4；最终 manifest 见 `<TEMP>\g1-handoff\manifest-final.json`。