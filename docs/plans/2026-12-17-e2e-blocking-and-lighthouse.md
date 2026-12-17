# E2E 门禁化与登录态 Lighthouse 方案（T3.3 / #1185 阶段 3）—— 待 owner 决策，尚未实施

> 状态：**设计草案，等待 owner 决策**（T3.3 明确要求先撤销 2026-12-15「E2E 非阻塞」决策）。基线：`origin/main` `04fdf49f`（2026-12-17 核对）。
> 目标：把「E2E 清零 → 核心金路径阻塞化」与「已登录页面 Lighthouse 采样」落成可执行、可回滚的方案。

## 1. 现状（源码核验）

- **2026-12-15 决策**：主 `ci.yml` 不再包含 E2E；E2E 迁到独立异步 `e2e-report.yml`，只产出报告，不阻塞合并/部署（`ops/scripts/dev/delivery-gates.mjs:16-24`；`.github/workflows/e2e-report.yml:1-9`）。`delivery-gates.mjs` 的 `NON_BLOCKING = ["e2e","perf","codex"]`，`REQUIRED_GATES = ["quality","ops","qa","unit","cloudflare"]`。
- **触发现状**：`e2e-report.yml` 仅 `push(main)` + `workflow_dispatch`（`.github/workflows/e2e-report.yml:15-24`）；PR 阶段的异步 E2E 由 `Agent CI Router`（`fast-gate`）承载，同样非阻塞。
- **当前红测**（`ca6e4280` 的 e2e-report run `49975531984`）：core 3 例（`country-contract.spec.ts:191`、`flow-association-cache.spec.ts:136,167`）+ audit 2 例（`overlay-contract.spec.ts:367,578`）；peripheral 另有 `filter-builder`、`log-details` 存量问题（#1645）。Wave 4（task-12）正在清零；`shared-flow-stage-fixture` 的 `reject-detach` 也在修。
- **性能门禁现状**：
  - **阻塞** `perf gate`：hermetic fixture 上 `perf-telemetry.mjs --skip-lighthouse --strict --iterations 100`（302 P95 + cache-hit ≥99.5%，`.github/workflows/ci.yml:222-240`）。
  - **非阻塞** `perf telemetry`：`--base 127.0.0.1:8811 --lh-base 127.0.0.1:8812`，**Lighthouse 只测 `/login`**（`ops/scripts/ci/perf-telemetry.mjs:284-295`，targetUrl=`${base}/login`），未覆盖登录后的 Dashboard/Campaigns/Reports 等核心页（`#1195` 承诺项）。
  - 生产 302 P95 基线约 400ms（`ci.yml:196` 附近注释），未达 200ms 目标；单地域 warm n=400 P95 41.38ms 已归档（`docs/evidence/2026-12-17-overseas-perf-400.md`），多地域未测。
- **E2E 规模**：core 4 shard（`e2e-report.yml` 注释：全量 ~992 test，单 job 2 worker 超 30 分钟被 cancelled）。

## 2. 为什么现在不能直接阻塞

1. **存量红测**：5 例（core 3 + audit 2）未清零前阻塞化会卡住所有 PR/部署。Wave 4 完成后预计只剩 audit/peripheral 长尾。
2. **flakiness**：历史 flaky 集中在并发/布局/冷启动（`log-details` 并发、`campaign-flow-modal` 几何、`shared-flow` 冷启动）。阻塞化必须配套：`--retries=1`、固定 `workers=1`/受控并发、明确 quarantine 列表与到期时间、失败 artifacts（trace/video）保留策略。
3. **耗时**：core 4 shard ~7–9 分钟；放进主 `ci.yml` 会拉长合并路径；更现实的是**新增独立 blocking workflow**（`e2e-core.yml`），作为 required check，与主 ci 并行触发。

## 3. 推荐方案（需 owner 拍板）

### A. E2E 门禁化（分两步，可回滚）
- **Step 1（Wave 4 后立即）**：把 **core 金路径**（auth / click-&conversion-log / campaign-&flow 创建与编辑 / 报表与导出 / maintenance / overlay 核心）做成 required check：
  - 新 workflow `e2e-core.yml`：`pull_request` + `push(main)`，4 shard，`--retries=1 --workers=1`，单 shard 超时 25 分钟；仅跑 `--project=core` 的**金路径清单**（显式 spec 列表，先 8–12 个 spec，不全量）。
  - `delivery-gates.mjs`：`REQUIRED_GATES` 增加 `e2e-core`；`pr-auto-merge-gate.mjs` / `deploy.yml` 自动继承（同一真源）；`ci-summary` 或该 workflow 自带 gate job 负责收敛。
  - `audit`（a11y/contrast/theme/mobile/keyboard/overlay/design-system）与 `peripheral` 保持**异步非阻塞**（继续 `e2e-report.yml` 报告），设每周清零 SLA。
  - 回滚：owner 可一键把 `e2e-core` 移回 `NON_BLOCKING`（`delivery-gates.mjs` 单点修改 + required checks 调整），5 分钟内生效。
- **Step 2（稳定 1–2 周后）**：扩大金路径清单、评估全量 `core` 阻塞化；audit 高频项（overlay/keyboard）可升 blocking。
- **决策点**：是否同意「先金路径子集阻塞，而非全量 core」？可接受的 flaky 预算（`--retries=1` + 0 容忍持续失败）？quarantine 流程与负责人？

### B. 登录态 Lighthouse（#1195 / RUM 补充）
- 现状只测 `/login`（未登录壳）。计划：
  1. `perf-telemetry.mjs` 增加 `--auth` 模式：在本地/预览用 fixture 管理员登录拿 token（已有登录接口调用 `perf-telemetry.mjs:197-204`），用 Playwright `storageState`（或注入 `localStorage` token）访问登录后路由。
  2. 采样页：`/dashboard`、`/campaigns`、`/reports`、`/settings`（可配置；每页移动/桌面各一次，CI 耗时可控）。
  3. 阈值：Lighthouse ≥90（`BENCHMARKS.lighthouseMinScore`）先**非阻塞**观察 2 周（记录 baseline 到 `perf-telemetry.json` artifact + Summary），达标后把核心 2 页升为阻塞；CWV（LCP/INP/CLS）用现有 RUM 数据交叉验证（`rum_vitals_hourly`）。
  4. 失败证据：保留 JSON artifact + LH report（html/json）14 天。
- **决策点**：是否同意先观察后阻塞？核心页名单与阈值（≥90？）、是否纳入 `/settings`？

### C. 多地域性能证据（T3.1 遗留）
- 当前 `overseas-perf-probe.yml` 单地域、Cold n=5；多地域（US/EU/APAC）与冷启动达标需要探测点/预算。**需 owner 决定**：是否启用多地域探测点（成本/额度）、目标地域与 P95 目标（统一 200ms 还是分地域）。

## 4. 需要 owner 回答

1. 是否撤销 2026-12-15「E2E 非阻塞」决策？若同意，按 §3.A Step 1（金路径子集阻塞）还是全量 core？
2. 可接受的 E2E 阻塞化额外耗时（约 +7–9 分钟并行）与 flaky 处置流程（quarantine 有效期、谁批准）？
3. 登录态 Lighthouse：先观察还是直接阻塞？核心页清单与阈值？
4. 多地域探测点/预算与目标地域？
5. `perf-gate` 的 200ms 目标：继续以 fixture 阻塞 + 生产非阻塞，还是把生产 P95（当前 ~400ms）纳入阻塞（会持续红，不推荐）？

## 5. 未决与证据边界

- 本文件不构成实施批准；在 owner 回答 §4 前不新增 blocking workflow、不改 `delivery-gates.mjs` 的 `REQUIRED_GATES`。
- 证据：`delivery-gates.mjs:16-24`；`.github/workflows/e2e-report.yml:1-24`；`.github/workflows/ci.yml:168-240`；`ops/scripts/ci/perf-telemetry.mjs:284-295`；`docs/evidence/2026-12-17-overseas-perf-400.md`；`ca6e4280` e2e-report run `49975531984`。
- 未核验：登录后页面的真实 Lighthouse 分数（需实现采样后测）、多地域延迟、Wave 4 清零后的剩余 red 数。
