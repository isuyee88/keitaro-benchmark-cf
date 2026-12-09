# 历史归档（`docs/archive/`）

> **基线**：`main` @ `00f236cd` · **建立 / 最后核对**：2026-12-10 · **驱动 Issue**：[#1185](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1185)（T1-docs-archive track）
> **规模**：12 篇 · 77,130 字符（占 `docs/` 全部 `.md` 字符的 6.1%）。

## 1. 归档 ≠ 删除

归档是**移动**，不是删除：

- 文件内容、原始字节与相对链接全部保留，只是不再位于 `docs/` 核心目录；
- 它仍在 git 历史与工作树里，任意历史 Issue / PR / 链接都能在 §4 映射表找到新位置；
- 与 `docs/README.md`「已移除条目」的**已删除**文件是两回事：那类文件没有内容可保留，只能留追溯条目。

## 2. 为什么保留而不是删除

本仓清理硬约束（`AGENTS.md` §7.1 / §8.4）要求：**不得丢失功能、不得静默改写历史结论**。历史快照虽不再维护，但：

1. 是当时事实的原始记录，删除后只能从 git history 里挖，成本高且容易被误读；
2. GitHub Issue / PR 正文里有指向它们的链接，删除会产生死链；
3. 事故复盘、证据快照、裁决记录对未来同类判断仍有一手价值（例如 Host 策略事故、发布证据）。

## 3. 如何使用与引用

- **不要**把归档文档里的机制性断言当作当前事实——如同 `AGENTS.md` §9 的纪律：依赖前回代码核实；
- 引用时写明 `docs/archive/<path>`，并标注「**已归档（原日期）**」；
- 新文档不要以归档文档为唯一依据；现行契约在 `docs/acceptance-contract.md`、`AGENTS.md`、`docs/README.md` 索引的分组里；
- 移动归档文档会让历史 Issue 链接失效，因此**禁止再次移动或删除**；确有需要时同步更新本索引与 `docs/README.md`。

## 4. 旧 → 新映射（12 篇）

| 原路径 | 归档路径 | 字符数 | 归档依据（被谁取代 / 历史快照） |
|---|---|---|---|
| `docs/m6-ui-parity-brief.md` | `docs/archive/m6-ui-parity-brief.md` | 22,783 | 2026-11-04 需求 Brief（v1.0，待确认）；M6 验收卡 `docs/parity/cards/m6.1–m6.4` 与 `docs/acceptance-contract.md` 为现行活契约 |
| `docs/b2b-shared-flow-handoff-2026-11-27.md` | `docs/archive/b2b-shared-flow-handoff-2026-11-27.md` | 10,898 | 一次性候选交接（未完成 stage/PR/发布，分支已废弃）；模块边界与交付粒度现行依据 `docs/module-delivery-plan.md` |
| `docs/phase0-delivery-report-20261123.md` | `docs/archive/phase0-delivery-report-20261123.md` | 9,428 | Phase 0 历史交付报告（文首自带复核更正）；后续证据见 `docs/theme-mode-evidence.md`、`docs/i18n-migration-tracking.md`、`docs/reviews/` |
| `docs/six-dimension-t3-handoffs-2026-11-29.md` | `docs/archive/six-dimension-t3-handoffs-2026-11-29.md` | 7,498 | T3 六维会话登记；`AGENTS.md` §10 已将三角色 / T3 交接类制度列为废弃机制 |
| `docs/host-policy-rollout-incident-2026-11-16.md` | `docs/archive/host-policy-rollout-incident-2026-11-16.md` | 3,262 | 2026-11-16 事故复盘（历史记录）；门禁现行依据 `AGENTS.md` §3/§5 与 `ops/runbook/local-release.md` |
| `docs/money-data-gaps-decision-2026-11-26.md` | `docs/archive/money-data-gaps-decision-2026-11-26.md` | 2,118 | 缺口裁决与排期；跟踪已转入 #545 / #546 等 Issue 与 `docs/click-context-contract.md` |
| `docs/benchmark-brief.md` | `docs/archive/benchmark-brief.md` | 1,790 | 2026-11-19 早期需求 Brief v2.0；现行定位见 `README.md`、`docs/acceptance-contract.md`、`docs/industry-benchmark.md` |
| `docs/plans/2026-11-24-campaigns-mantine-migration.md` | `docs/archive/plans/2026-11-24-campaigns-mantine-migration.md` | 5,686 | 执行计划，迁移已落地；现行 ADR 为 `docs/frontend-stack-adr-2026-11-24.md` |
| `docs/briefs/2026-12-08-issue-stewardship-and-ttl-audit.md` | `docs/archive/briefs/2026-12-08-issue-stewardship-and-ttl-audit.md` | 5,240 | 一次性 Issue 治理与 TTL 审计清单；产出已转入 Issue（如 #1093 环境变量化） |
| `docs/briefs/2026-12-09-steering-brief-v2.md` | `docs/archive/briefs/2026-12-09-steering-brief-v2.md` | 2,346 | 批次需求改写 Brief；产出已转入 Issue 体系（父 #1185 等）与 `AGENTS.md` |
| `docs/evidence/2026-11-25-geo-ip-dbs.md` | `docs/archive/evidence/2026-11-25-geo-ip-dbs.md` | 3,810 | 2026-11-25 一次性验收证据快照 |
| `docs/evidence/2026-12-security-release-685-686.md` | `docs/archive/evidence/2026-12-security-release-685-686.md` | 2,271 | #685 / #686 安全加固发布证据快照；发布门禁与收据现行依据 `ops/runbook/local-release.md` |

## 5. 判定证据：为什么这 12 篇可以动

唯一判据：**全仓入链数 = 0**（且时间上已被 Issue / 活契约取代）。候选来自归一化扫描的 archive 桶：

```bash
# 1) 生成候选（仓库根目录，只读脚本）
node ops/scripts/dev/normalization-scan.mjs --out tmp/norm.json
#    docs.archiveTop = archive 桶按字符数 Top 40（脚本上限；桶内共 68 篇）

# 2) 对每篇候选算全仓入链（示例：phase0 报告）
git grep -n -F "phase0-delivery-report-20261123.md" -- . ':!tmp'
#    结果只剩 1 行：文件自身 + docs/README.md 的索引行（索引本批同步迁移）

# 3) 计数口径
#    排除：候选文件自身、docs/README.md 的索引条目、本归档索引（docs/archive/README.md）
#    计入：docs/ 其余文件、AGENTS.md、README.md、ops/、.codex/、e2e/、src/、.github/ 等全部跟踪文件
```

- `docs.archiveTop` 的 40 篇中零入链共 5 篇：4 篇（m6 brief / b2b handoff / phase0 / six-dimension）已归档，1 篇 Roadmap 计划保留（见 §6）；
- 为覆盖脚本 Top 40 之外的历史快照，另对 archive 桶其余 28 篇按同一判据补查，得到 8 篇零入链（host 事故、money 裁决、benchmark brief、campaigns 迁移计划、2 篇 briefs、2 篇 evidence），共 **12 篇**；
- 其余 archiveTop 候选均有外部入链或未证明被取代（见 §6），一律保留。

## 6. 未归档候选与原因（archiveTop 40 中保留的 36 篇）

| 文档 | 外部入链数 | 保留原因 |
|---|---|---|
| `docs/reviews/audit-2026-12-10/D3.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/D11.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/D10.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/SUMMARY.md` | 2 | AGENTS.md §11 现行引用 |
| `docs/reviews/audit-2026-12-10/D5.md` | 2 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/D8.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/D9.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/D6.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/D7.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/D2.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/D12.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/D1.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/reviews/audit-2026-12-10/D4.md` | 1 | 被同目录 SUMMARY 引用（现行评审） |
| `docs/fb-tiktok-capi-integration-plan-2026-11-23.md` | 6 | 被 6 处文档引用 |
| `docs/reviews/2026-12-06-automation-ai-strategy-review.md` | 3 | 被 3 处文档引用 |
| `docs/parity-sweep-coverage-2026-11-24.md` | 1 | 被 1 处文档引用 |
| `docs/goal-compliance-review-2026-11-22.md` | 3 | 被 3 处文档引用 |
| `docs/sdd-session-ledger.md` | 2 | 被 2 处文档引用 |
| `docs/reviews/audit-2026-12-10/BRIEF.md` | 2 | 被 SUMMARY / 评审流程引用 |
| `docs/cloudflare-integration-plan-2026-11-22.md` | 4 | 被 4 处文档引用 |
| `docs/keitaro-semantic-diff-2026-11-15.md` | 18 | 被 18 处文档引用 |
| `docs/uniqueness-three-layer-design-2026-11-15.md` | 5 | 被 5 处文档引用 |
| `docs/parity/cards/m6.2-reports.md` | 10 | 被 10 处文档引用 |
| `docs/design-interaction-cloudflare-review-plan-2026-12-02.md` | 0 | 零入链，但含未完成 Roadmap，未证明已被取代 → 保留 |
| `docs/repository-audit-2026-11-11.md` | 1 | 被 1 处文档引用 |
| `docs/parity-evidence/g1-2026-11-30/g1-evidence.md` | 2 | 被 2 处文档引用 |
| `docs/handoff-2026-12-08.md` | 6 | 被 6 处文档引用 |
| `docs/audit-remediation-results-2026-11-11.md` | 6 | 被 6 处文档引用 |
| `docs/keitaro-recon-settings.md` | 14 | 被 14 处文档引用 |
| `docs/renovation-review-2026-12-04.md` | 3 | 被 3 处文档引用 |
| `docs/click-302-p95-2026-11-26.md` | 14 | 被 14 处文档引用 |
| `docs/campaign-editor-ux-review.md` | 1 | 被 1 处文档引用 |
| `docs/cloudflare-smart-placement-eval-2026-12-09.md` | 4 | 被 4 处文档引用 |
| `docs/authority-triage-2026-12-03.md` | 5 | 被 5 处文档引用 |
| `docs/briefs/2026-12-08-deeper-hardening-brief.md` | 1 | 被 1 处文档引用 |
| `docs/frontend-stack-adr-2026-11-24.md` | 6 | 被 6 处文档引用 |


> 另：archive 桶中不在 Top 40 的其余 28 篇里，8 篇零入链已归档、1 篇（`docs/briefs/2026-12-09-smart-placement-enable-kit.md`）零入链但保留，其余 19 篇均有外部入链，保持原位。
> 两篇零入链但**未证明被取代**，因此保留：`docs/design-interaction-cloudflare-review-plan-2026-12-02.md`（含阶段 1–4 Roadmap，完成度未核实）、`docs/briefs/2026-12-09-smart-placement-enable-kit.md`（仍是待执行启用工具包，`wrangler.jsonc` 尚无 `placement` 配置）。

## 7. 与 Issue 的对应关系

- 本批由 **#1185（2026-12-10 全平台评审父项）** 的文档治理项驱动，track 标记 `T1-docs-archive`；
- 归档文档在 Issue / PR 正文里的旧链接，按 [§4 映射表](#4-旧--新映射12-篇) 换成 `docs/archive/...` 即可继续追溯；
- 归档不代表对应 Issue 已关闭：历史结论仍由原 Issue / 现行契约负责，归档只负责「原文可查」。

## 8. 维护规则

1. 新增归档必须同时满足：**零入链**（`git grep` 证据留在 PR 正文）+ **已被 Issue / 活契约取代**；
2. 每次归档要同步更新本文件 §4、`docs/README.md` 的「历史归档」分组与分区计数；
3. 归档文件只加「已归档」横幅，**不改写原文结论**；
4. 不在归档文件里新增活契约；需要修订现行结论时改对应活文档，并在归档前缀「已过时 → 指向新证据」。
