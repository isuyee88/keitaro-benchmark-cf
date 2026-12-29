# 文档索引（docs/README.md）

本索引列出 `docs/` 下**全部有效文档**：共 **167 篇** `.md`（不含本文件；其中 `docs/archive/` 13 篇历史归档、`docs/reviews/` 30 篇评审、`docs/superpowers/` 12 篇 v2.1 架构决策/计划；运维 runbook 见「运维手册」分组与 `ops/runbook/`）。
**最后核对**：2026-12-25 · **基线**：`29a7a86c` · 计数口径：排除本文件自身，含 `docs/archive/` 归档。

> **维护规则**（权威来源：[AGENTS.md](../AGENTS.md) §9）
> 1. 新增文档必须在本索引对应分组登记；
> 2. 删除 / 重命名文档必须同步清链（本文件、其他文档、AGENTS.md、Issue 正文）；
> 3. 引用具体文件前先确认路径存在；
> 4. 验收类文档必须带基线 commit、核对日期、观测口径、样本量。
> 5. 站内链接失效时改指本文件「已移除条目」并保留原文表述，不新增死链（2026-12-10 按此修复 17 处历史死链）。

## 建议入口

新接手先读这 7 篇，其余按需检索：

| 文档 | 为什么先读 |
|---|---|
| [../README.md](../README.md) | 仓库是什么 / 不是什么、双 Worker 技术栈、快速开始 |
| [dual-worker-hot-path-architecture.md](dual-worker-hot-path-architecture.md) | **双 Worker 拓扑、`livecfg:v3` 单轨共享块、`ipdb:flat:v4`、参数/Secret 归属与防错配清单（权威真源）** |
| [../AGENTS.md](../AGENTS.md) | 操作契约；**硬边界、验证与发布门禁** 必须先读 |
| [acceptance-contract.md](acceptance-contract.md) | 验收口径（302 P95、缓存精确失效、Flow 过滤、转化对账、CWV） |
| [industry-benchmark.md](industry-benchmark.md) | 行业对标与平台预期 |
| [reviews/audit-2026-12-10/SUMMARY.md](reviews/audit-2026-12-10/SUMMARY.md) | 最近一次全平台评审：7×P0 + 38×P1 + 四波路线 |
| [module-delivery-plan.md](module-delivery-plan.md) | 模块归属、交付粒度与交接 |
| [../ops/runbook/backup-restore-drill.md](../ops/runbook/backup-restore-drill.md) | D1 周期 R2 备份、恢复演练与 owner 账户准备（#1185） |

## 分区统计

| 区域 | 篇数 | 用途 |
|---|---|---|
| `docs/*.md` | 75 | 顶层：设计、契约、计划、审计记录（含本文件时 76） |
| `docs/briefs/` | 3 | 任务简报 |
| `docs/evidence/` | 8 | 运行期证据快照 |
| `docs/parity/` | 20 | Keitaro 对标契约与验收卡片 |
| `docs/parity-evidence/` | 1 | 对标采集证据 |
| `docs/plans/` | 5 | 实施计划（含 3 篇 #1185 待决策设计草案） |
| `docs/superpowers/` | 12 | v2.1 架构决策书、全链路可观测性与归因规范、Next-Gen 目标态演进蓝图、演进实施计划与回写、跨仓接线契约与 Phase 1 实施计划 |
| `docs/reviews/` | 30 | 评审报告（按日期） |
| `docs/archive/` | 13 | 历史归档（12 篇快照 + 1 归档索引，不参与活文档维护） |

---

## 评审报告（`docs/reviews/`，最新优先，30 篇）

> 2026-12-16 issue 全量分类、状态核对与优先级矩阵：[SUMMARY.md](reviews/2026-12-16-issue-triage/SUMMARY.md)
> （配套机器可读 `matrix.json`；覆盖 49 个 open issue 的分类/影响/难度/处置）。
>
> 2026-12-15 管理端前端全面评审（逐页面/逐元素/逐交互，桌面/移动/明暗主题/浮层）：
> 总报告为 [SUMMARY.md](reviews/2026-12-15-frontend-review/SUMMARY.md)，GitHub Issue 父项
> [#1536](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1536)，原子子 issue #1537–#1550。
>
> 2026-12-10 全平台评审：总报告为 [SUMMARY.md](reviews/audit-2026-12-10/SUMMARY.md)，
> 并已建成 GitHub Issue 体系——父 [#1185](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1185)，
> 子项 #1186–#1198 通过 Sub-issues 嵌套（BRIEF + D1–D12）。

- [reviews/2026-12-17-arch-monolith-comments/README.md](reviews/2026-12-17-arch-monolith-comments/README.md)
- [reviews/2026-12-16-issue-triage/SUMMARY.md](reviews/2026-12-16-issue-triage/SUMMARY.md)
- [reviews/2026-12-15-frontend-review/SUMMARY.md](reviews/2026-12-15-frontend-review/SUMMARY.md)
- [reviews/2026-12-15-frontend-review/findings-dashboard-reports.md](reviews/2026-12-15-frontend-review/findings-dashboard-reports.md)
- [reviews/2026-12-15-frontend-review/findings-logs.md](reviews/2026-12-15-frontend-review/findings-logs.md)
- [reviews/2026-12-15-frontend-review/findings-entity-lists.md](reviews/2026-12-15-frontend-review/findings-entity-lists.md)
- [reviews/2026-12-15-frontend-review/findings-editor-modals.md](reviews/2026-12-15-frontend-review/findings-editor-modals.md)
- [reviews/2026-12-15-frontend-review/findings-shell-settings.md](reviews/2026-12-15-frontend-review/findings-shell-settings.md)
- [reviews/2026-12-15-frontend-review/findings-cross-cutting.md](reviews/2026-12-15-frontend-review/findings-cross-cutting.md)
- [reviews/2026-12-15-frontend-review/open-source-review-methods.md](reviews/2026-12-15-frontend-review/open-source-review-methods.md)
- [reviews/2026-12-15-frontend-review/industry-standards.md](reviews/2026-12-15-frontend-review/industry-standards.md)
- [reviews/audit-2026-12-10/SUMMARY.md](reviews/audit-2026-12-10/SUMMARY.md)
- [reviews/audit-2026-12-10/EXECUTION-PLAN.md](reviews/audit-2026-12-10/EXECUTION-PLAN.md)
- [reviews/audit-2026-12-10/D9.md](reviews/audit-2026-12-10/D9.md)
- [reviews/audit-2026-12-10/D8.md](reviews/audit-2026-12-10/D8.md)
- [reviews/audit-2026-12-10/D7.md](reviews/audit-2026-12-10/D7.md)
- [reviews/audit-2026-12-10/D6.md](reviews/audit-2026-12-10/D6.md)
- [reviews/audit-2026-12-10/D5.md](reviews/audit-2026-12-10/D5.md)
- [reviews/audit-2026-12-10/D4.md](reviews/audit-2026-12-10/D4.md)
- [reviews/audit-2026-12-10/D3.md](reviews/audit-2026-12-10/D3.md)
- [reviews/audit-2026-12-10/D2.md](reviews/audit-2026-12-10/D2.md)
- [reviews/audit-2026-12-10/D12.md](reviews/audit-2026-12-10/D12.md)
- [reviews/audit-2026-12-10/D11.md](reviews/audit-2026-12-10/D11.md)
- [reviews/audit-2026-12-10/D10.md](reviews/audit-2026-12-10/D10.md)
- [reviews/audit-2026-12-10/D1.md](reviews/audit-2026-12-10/D1.md)
- [reviews/audit-2026-12-10/BRIEF.md](reviews/audit-2026-12-10/BRIEF.md)
- [reviews/2026-12-06-automation-ai-strategy-review.md](reviews/2026-12-06-automation-ai-strategy-review.md)
- [reviews/2026-11-28-uncommitted-and-issue-audit.md](reviews/2026-11-28-uncommitted-and-issue-audit.md)

## 对标契约（`docs/parity/`，20 篇）

> 定义与 Keitaro 的逐项契约：跟踪入口、Flow schema/filters/monitoring、Landing 交付、S2S 日志、运行时版本。
> 卡片（`parity/cards/`）是 M6 各线的验收卡。

- [parity/campaign-transfer-contract.md](parity/campaign-transfer-contract.md)
- [parity/entity-display-labels-contract.md](parity/entity-display-labels-contract.md)
- [parity/flow-click-ledger-contract.md](parity/flow-click-ledger-contract.md)
- [parity/flow-failure-boundaries.md](parity/flow-failure-boundaries.md)
- [parity/flow-filters-contract.md](parity/flow-filters-contract.md)
- [parity/flow-monitoring-contract.md](parity/flow-monitoring-contract.md)
- [parity/flow-schema-contract.md](parity/flow-schema-contract.md)
- [parity/landing-delivery-contract.md](parity/landing-delivery-contract.md)
- [parity/landing-qa-acceptance.md](parity/landing-qa-acceptance.md)
- [parity/network-offer-contract.md](parity/network-offer-contract.md)
- [parity/reference-baseline.md](parity/reference-baseline.md)
- [parity/runtime-version-contract.md](parity/runtime-version-contract.md)
- [parity/s2s-log-contract.md](parity/s2s-log-contract.md)
- [parity/tracking-entry-contract.md](parity/tracking-entry-contract.md)
- [parity/ui-tokens.md](parity/ui-tokens.md)
- [parity/user-tasks.md](parity/user-tasks.md)

### 验收卡片（`parity/cards/`）

- [parity/cards/m6.1-shell.md](parity/cards/m6.1-shell.md)
- [parity/cards/m6.2-reports.md](parity/cards/m6.2-reports.md)
- [parity/cards/m6.3-objects.md](parity/cards/m6.3-objects.md)
- [parity/cards/m6.4-settings-users.md](parity/cards/m6.4-settings-users.md)

## 证据快照（`docs/evidence/` 8 篇 + `docs/parity-evidence/` 1 篇）

> 运行期/采集期原始证据。数字若缺「基线 commit + 核对日期 + 观测口径 + 样本量」，不可直接引用（见 AGENTS.md §9）。

- [evidence/2026-12-17-overseas-perf-400.md](evidence/2026-12-17-overseas-perf-400.md) — 海外单地域 400 样本 302 首跳 P95（US runner Warm 41.38ms；Cold/配额/多地域未达标或未验证）
- [evidence/2026-12-12-phase3-perf-quota-baseline.md](evidence/2026-12-12-phase3-perf-quota-baseline.md)
- [evidence/2026-12-06-cf-baseline-v2.md](evidence/2026-12-06-cf-baseline-v2.md)
- [evidence/2026-12-07-capacity-propagation.md](evidence/2026-12-07-capacity-propagation.md)
- [evidence/2026-12-cf-baseline.md](evidence/2026-12-cf-baseline.md)
- [evidence/2026-12-m1-release.md](evidence/2026-12-m1-release.md)
- [evidence/pr-body-flagship-tunables.md](evidence/pr-body-flagship-tunables.md)
- [evidence/pr-body-twc-barrier.md](evidence/pr-body-twc-barrier.md)
- [parity-evidence/g1-2026-11-30/g1-evidence.md](parity-evidence/g1-2026-11-30/g1-evidence.md)

## 架构决策与实施计划（`docs/superpowers/`，12 篇）

> v2.1 自主盈利跟踪与三平面融合架构主线（现阶段权威决策书 + 目标态演进蓝图 + 独立复核与滚动总计划 + 历史计划 + 全链路可观测性规范 + Phase 1 实施与跨仓接线契约）。

- [superpowers/specs/2026-12-12-tracker-v2-strangler-architecture.md](superpowers/specs/2026-12-12-tracker-v2-strangler-architecture.md) — **已审批权威决策书（现阶段实施主线）**：v2.1 Strangler Fig 三平面融合架构、用户 B1–B3 边界与五阶段硬门禁
- [superpowers/specs/2026-12-12-observability-identity-and-attribution-telemetry.md](superpowers/specs/2026-12-12-observability-identity-and-attribution-telemetry.md) — **SSOT 规范（Obs-1/Obs-2）**：四大正交追踪 ID、全渠道 8 级分类器、AI Gateway Custom Metadata 与 W3C `traceparent` 传播
- [superpowers/specs/2026-12-12-next-gen-tracker-design.md](superpowers/specs/2026-12-12-next-gen-tracker-design.md) — **目标态演进蓝图（后续演进方向）**：双平面物理边界、四层配置治理、12 个标准原子接口与长期瘦身目标（当前按 v2.1 Strangler Fig 渐进落地，不做一次性分库重建）
- [superpowers/plans/2026-12-13-tracker-strangler-program.md](superpowers/plans/2026-12-13-tracker-strangler-program.md) — **Tracker 全项目渐进重构计划**：当前核验边界、前后端模块分片、测试与灰度门禁、单一轮次 TODO 和本轮实施回写
- [superpowers/plans/2026-12-13-cache-management-refactor.md](superpowers/plans/2026-12-13-cache-management-refactor.md)
- [superpowers/plans/2026-12-14-backend-single-source-remediation.md](superpowers/plans/2026-12-14-backend-single-source-remediation.md) — **后端单一事实源与业务规则去重方案**：重复实现证据、目标接口、保留差异、实施批次、测试矩阵与回滚条件
- [superpowers/plans/2026-12-14-frontend-and-business-flow-remediation.md](superpowers/plans/2026-12-14-frontend-and-business-flow-remediation.md) — **前端架构收敛与跨平面业务流程重构实施方案**：查询键收口、Mantine 意图收敛、巨型组件拆分、33 页迁移批次与 BF-1–BF-6 端到端步骤
- [reviews/2026-12-14-fullstack-business-logic-audit/SUMMARY.md](reviews/2026-12-14-fullstack-business-logic-audit/SUMMARY.md) — **2026-12-14 全栈架构、前后端与核心业务流程深度评审报告**：量化扫描基线、六大后端流程与前端四大问题域定位、行业与 Cloudflare 对标矩阵
- [reviews/2026-12-13-tracker-strangler/SUMMARY.md](reviews/2026-12-13-tracker-strangler/SUMMARY.md) — **交叉核验评审（尚未做非作者复审）**：旧记录的代码、文档、registry、协作仓 refs 和官方发布原文对照
- [superpowers/plans/2026-12-12-next-gen-evolution-execution-plan.md](superpowers/plans/2026-12-12-next-gen-evolution-execution-plan.md) — **历史执行计划与待复核证据**：旧进展表仅供定位，不视为当前源码、线上状态或测试通过证明
- [superpowers/plans/2026-12-12-phase1-profit-ledger-and-v1-contracts.md](superpowers/plans/2026-12-12-phase1-profit-ledger-and-v1-contracts.md) — Phase 1 实施计划（唯一利润账本可信化与 `/api/v1/*` 三平面最小契约）
- [superpowers/plans/2026-12-12-phase1-cross-plane-wiring.md](superpowers/plans/2026-12-12-phase1-cross-plane-wiring.md) — Phase 1 跨仓接线契约（Agent Hub / EmDash `/go`）与最小化性能/Workers 额度验证方案
- [superpowers/specs/2026-12-16-web-performance-rum-design.md](superpowers/specs/2026-12-16-web-performance-rum-design.md) — Web Performance RUM 采集与报表架构设计（Cloudflare GraphQL RUM + 混合 D1/AE 查询）
- [superpowers/plans/2026-12-16-web-performance-rum-phase1.md](superpowers/plans/2026-12-16-web-performance-rum-phase1.md) — Web Performance RUM Phase 1 实施计划（后端入库、查询聚合与前端报表集成）
- [superpowers/specs/2026-12-29-landing-telemetry-stoploss-design.md](superpowers/specs/2026-12-29-landing-telemetry-stoploss-design.md) — 着陆页 2 请求极简行为埋点、三层漏斗自动止损（OddBytes / Trillion）与强告警工作台设计

## 简报与计划（8 篇）

- [briefs/2026-12-08-deeper-hardening-brief.md](briefs/2026-12-08-deeper-hardening-brief.md)
- [briefs/2026-12-09-smart-placement-enable-kit.md](briefs/2026-12-09-smart-placement-enable-kit.md)
- [briefs/progressive-ttl-versions-design.md](briefs/progressive-ttl-versions-design.md)
- [plans/landing-offer-gate-roadmap.md](plans/landing-offer-gate-roadmap.md)
- [plans/landing-redirection-middleware.md](plans/landing-redirection-middleware.md)
- [plans/2026-12-17-multitenant-boundary.md](plans/2026-12-17-multitenant-boundary.md) — **T4.1 多租户/Workspace 隔离边界设计（待 owner 决策）**：现状核验、隔离单位选项、两阶段方案、影响面与风险
- [plans/2026-12-17-report-longtail-dimensions.md](plans/2026-12-17-report-longtail-dimensions.md) — **T4.2 #931 报表长尾维度容量测算与 expand-only 方案（待 owner 决策）**：AE/D1 现状、基数爆炸测算、方案对比与推荐路径
- [plans/2026-12-17-e2e-blocking-and-lighthouse.md](plans/2026-12-17-e2e-blocking-and-lighthouse.md) — **T3.3 E2E 金路径阻塞化与登录态 Lighthouse 方案（待 owner 决策）**：现状门禁、前置条件、两步方案与回滚

## 顶层文档（`docs/*.md`，75 篇，按字母序，不含本文件）

- [0057-users-reconcile-plan-2026-11-23.md](0057-users-reconcile-plan-2026-11-23.md)
- [CHANGELOG.md](CHANGELOG.md)
- [acceptance-contract.md](acceptance-contract.md)
- [acceptance-evidence-2026-11-24.md](acceptance-evidence-2026-11-24.md)
- [ae-json-capacity-assessment.md](ae-json-capacity-assessment.md)
- [api-plan.md](api-plan.md)
- [audit-db-cache-ops-2026-12-04.md](audit-db-cache-ops-2026-12-04.md)
- [audit-remediation-results-2026-11-11.md](audit-remediation-results-2026-11-11.md)
- [backend-gates.md](backend-gates.md)
- [authority-triage-2026-12-03.md](authority-triage-2026-12-03.md)
- [bot-ua-catalog-2026-11-28.md](bot-ua-catalog-2026-11-28.md)
- [bot-ua-source-notices.md](bot-ua-source-notices.md)
- [brief-deep-verification-2026-11-15.md](brief-deep-verification-2026-11-15.md)
- [cache-hit-rate.md](cache-hit-rate.md)
- [campaign-click-api.md](campaign-click-api.md)
- [campaign-editor-ux-review.md](campaign-editor-ux-review.md)
- [campaign-visitor-binding.md](campaign-visitor-binding.md)
- [click-302-p95-2026-11-26.md](click-302-p95-2026-11-26.md)
- [click-context-contract.md](click-context-contract.md)
- [click-hot-path-latency-2026-11-16.md](click-hot-path-latency-2026-11-16.md)
- [cloudflare-architecture-research.md](cloudflare-architecture-research.md)
- [cloudflare-integration-plan-2026-11-22.md](cloudflare-integration-plan-2026-11-22.md)
- [cloudflare-native-advantage-plan.md](cloudflare-native-advantage-plan.md)
- [cloudflare-smart-placement-eval-2026-12-09.md](cloudflare-smart-placement-eval-2026-12-09.md)
- [d1-retention-and-outbox-proposal.md](d1-retention-and-outbox-proposal.md)
- [db-plan.md](db-plan.md)
- [design-interaction-cloudflare-review-plan-2026-12-02.md](design-interaction-cloudflare-review-plan-2026-12-02.md)
- [dual-worker-hot-path-architecture.md](dual-worker-hot-path-architecture.md) — **双 Worker 物理拆分、`livecfg:v3`、`ipdb:flat:v4` 与参数防错配权威说明（#1899）**
- [e2e-strategy.md](e2e-strategy.md)
- [engineering-scripts.md](engineering-scripts.md)
- [fb-tiktok-capi-integration-plan-2026-11-23.md](fb-tiktok-capi-integration-plan-2026-11-23.md)
- [finops-cost-curves.md](finops-cost-curves.md) — FinOps 固定/变动拆分与 1M/10M/100M 三档成本曲线、免费额度击穿点、预算告警与护栏（#1197）
- [flow-filters-network-fields.md](flow-filters-network-fields.md)
- [frontend-plan.md](frontend-plan.md)
- [frontend-perf-pattern.md](frontend-perf-pattern.md)
- [frontend-stack-adr-2026-11-24.md](frontend-stack-adr-2026-11-24.md)
- [goal-compliance-review-2026-11-22.md](goal-compliance-review-2026-11-22.md)
- [handoff-2026-12-08.md](handoff-2026-12-08.md)
- [i18n-implementation-plan.md](i18n-implementation-plan.md)
- [i18n-migration-tracking.md](i18n-migration-tracking.md)
- [inbound-parameters.md](inbound-parameters.md)
- [industry-benchmark.md](industry-benchmark.md)
- [issue-master-tracker-2026-12-06.md](issue-master-tracker-2026-12-06.md)
- [keitaro-core-business-manual-checklist.md](keitaro-core-business-manual-checklist.md)
- [keitaro-recon-settings.md](keitaro-recon-settings.md)
- [keitaro-semantic-diff-2026-11-15.md](keitaro-semantic-diff-2026-11-15.md)
- [local-fixture-development.md](local-fixture-development.md)
- [local-remote-development.md](local-remote-development.md)
- [m1-plan.md](m1-plan.md)
- [m2-plan.md](m2-plan.md)
- [m3-plan.md](m3-plan.md)
- [m5-rollup-plan.md](m5-rollup-plan.md)
- [mobile-checklist.md](mobile-checklist.md)
- [module-delivery-plan.md](module-delivery-plan.md)
- [ops-blockers-top10-2026-11-23.md](ops-blockers-top10-2026-11-23.md)
- [parity-sweep-coverage-2026-11-24.md](parity-sweep-coverage-2026-11-24.md)
- [pending-changes-triage-2026-11-30.md](pending-changes-triage-2026-11-30.md)
- [perf-ssr-plan.md](perf-ssr-plan.md)
- [priority-753-719-2026-12-04.md](priority-753-719-2026-12-04.md)
- [progression-metrics.md](progression-metrics.md)
- [renovation-review-2026-12-04.md](renovation-review-2026-12-04.md)
- [report-metrics.md](report-metrics.md)
- [repository-audit-2026-11-11.md](repository-audit-2026-11-11.md)
- [schema-alignment-plan.md](schema-alignment-plan.md)
- [sdd-plan-8modules-2026-12-03.md](sdd-plan-8modules-2026-12-03.md)
- [sdd-session-ledger.md](sdd-session-ledger.md)
- [source-cost-adapters.md](source-cost-adapters.md) — Taboola / Outbrain / MGID / Meta / TikTok 成本适配器端点、假设、mock 契约与 live-credential 阻塞（#1193 F2）
- [theme-mode-evidence.md](theme-mode-evidence.md)
- [traffic-intelligence-plan.md](traffic-intelligence-plan.md)
- [traffic-replay-kernel-r0-plan.md](traffic-replay-kernel-r0-plan.md)
- [uniqueness-three-layer-design-2026-11-15.md](uniqueness-three-layer-design-2026-11-15.md)
- [verification-probes.md](verification-probes.md)

## 运维手册（`ops/runbook/`，5 篇）

> 发布、备份恢复与本地/远端操作手册；与 `docs/` 同属活文档，不参与上面的 `docs/` 篇数统计。

- [../ops/runbook/backup-restore-drill.md](../ops/runbook/backup-restore-drill.md) — D1 周期 R2 备份、恢复演练、owner 账户准备与 fail-closed 判定（#1185）
- [../ops/runbook/local-release.md](../ops/runbook/local-release.md) — 本地发布入口与门禁
- [../ops/runbook/campaign-flows-migration.md](../ops/runbook/campaign-flows-migration.md)
- [../ops/runbook/cloudflare-dev.md](../ops/runbook/cloudflare-dev.md)
- [../ops/runbook/codex.md](../ops/runbook/codex.md)

## 历史归档（`docs/archive/`，12 篇）

> 归档是**移动**，不是删除：原文、字节与追溯链接全部保留，但**不再维护、不再作为当前事实来源**。
> 判定唯一判据 = **全仓入链数 0** + 已被 Issue / 活契约取代；证据命令、旧→新映射与未归档原因见 [archive/README.md](archive/README.md)。

- [archive/m6-ui-parity-brief.md](archive/m6-ui-parity-brief.md) — M6 需求 Brief（2026-11-04），由 M6 验收卡与 acceptance-contract 取代
- [archive/b2b-shared-flow-handoff-2026-11-27.md](archive/b2b-shared-flow-handoff-2026-11-27.md) — 一次性候选交接，模块交付契约已接管
- [archive/phase0-delivery-report-20261123.md](archive/phase0-delivery-report-20261123.md) — Phase 0 交付报告（含自我更正），后续证据已取代
- [archive/six-dimension-t3-handoffs-2026-11-29.md](archive/six-dimension-t3-handoffs-2026-11-29.md) — T3 六维会话登记，交接制度已废弃
- [archive/host-policy-rollout-incident-2026-11-16.md](archive/host-policy-rollout-incident-2026-11-16.md) — 2026-11-16 上线事故复盘
- [archive/money-data-gaps-decision-2026-11-26.md](archive/money-data-gaps-decision-2026-11-26.md) — 资金/数据缺口裁决，已转入 Issue 跟踪
- [archive/benchmark-brief.md](archive/benchmark-brief.md) — 2026-11-19 早期需求 Brief v2.0
- [archive/plans/2026-11-24-campaigns-mantine-migration.md](archive/plans/2026-11-24-campaigns-mantine-migration.md) — Mantine 迁移执行计划，迁移已落地
- [archive/briefs/2026-12-08-issue-stewardship-and-ttl-audit.md](archive/briefs/2026-12-08-issue-stewardship-and-ttl-audit.md) — Issue 治理与 TTL 审计清单
- [archive/briefs/2026-12-09-steering-brief-v2.md](archive/briefs/2026-12-09-steering-brief-v2.md) — 2026-12-09 批次需求改写 Brief
- [archive/evidence/2026-11-25-geo-ip-dbs.md](archive/evidence/2026-11-25-geo-ip-dbs.md) — Geo/IP DB 验收证据快照
- [archive/evidence/2026-12-security-release-685-686.md](archive/evidence/2026-12-security-release-685-686.md) — #685/#686 安全加固发布证据快照

## 已移除条目

以下条目曾在本索引中出现，但对应文件已被删除或改名（**文件已不存在，保留追溯**）。保留记录是为了让历史引用可追溯；**不要重新添加为有效链接**。

- ~~90-PLAN.md~~ — 文件不存在
- ~~agile-delivery-plan-2026-11-27.md~~ — 文件不存在
- ~~bold-iterations-plan-2026-11-23.md~~ — 文件不存在
- ~~cicd-automation-plan.md~~ — 文件不存在
- ~~github-workflow.md~~ — 文件不存在
- ~~platform-capability-parity-plan-2026-11-12.md~~ — 文件不存在
- ~~platform-improvement-plan-2026-11-11.md~~ — 文件不存在
- ~~project-optimization-plan-2026-11-29.md~~ — 文件不存在
- ~~cicd-guard-drill.md~~ — 文件不存在
- ~~evidence-gallery-implementation-2026-11-13.md~~ — 文件不存在
- ~~p0-execution-revised.md~~ — 文件不存在
- ~~parity-execution-todo.md~~ — 文件不存在
- ~~parity-todo.md~~ — 文件不存在
