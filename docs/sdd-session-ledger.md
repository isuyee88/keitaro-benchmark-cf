# SDD 会话账本（8 模块并行推进）— 恢复地图

> 计划：`docs/sdd-plan-8modules-2026-12-03.md`（权威依据 `docs/authority-triage-2026-12-03.md`）
> 本文件跨会话记忆不灭：compaction 后以本文件 + `git log` 为准，勿凭记忆重派已完成任务。

## 状态总表（每任务闭环后更新）
| 任务 | 模块 | 状态 | 分支/PR | 备注 |
|---|---|---|---|---|
| 测试修复(#664/#720 CI-red) | 基础设施 | ✅ committed & PR #754 | `fix/click-execution-deferred-context-test` | 单测全绿 5983；e2e 一例 flake(共享flow UI点击超时) |
| W-A(A1) tiered-cache 骨架 | A | ✅ 实现+review PASS, PR #755 | `module/w-a-tiered-cache` (46dc0977) | 8/8 单测绿, tsc 0; SWR stale-write race 列为 A2+ 注意 |
| W-G(G1/G2) 安全鉴权 | G | ✅ 实现+review PASS, PR #756 | `module/w-g-security` (9f2b97db) | 5/5 验收条件满足；仅加测试；无后端改动 |
| W-C(C3/C4) cron+status | C | ✅ 实现+review PASS, PR #757 | `module/w-c-durable-cron` (c4f1bc32) | cron 门控+status Cache 聚合; 22测试绿; rollup 索引迁移转 lead |
| W-H(H1) 报表口径 | H | ✅ 实现+review PASS, PR #758 | `module/w-h-report` (5342d9d2) | web 90天披露补齐; 六类口径核验; 金额位数分化转产品 |
| W-C(C1/C2) DO SQLite 迁移 | C | ⏳ 未派 | — | seen_keys 迁移+d4h Alarm 需 lead 用 d1-migrations 收口 |
| W-C(C1-C3) 额度/Cron | C | ⏳ pending | — | Batch 2 |
| W-H(H1) 报表口径 | H | ⏳ pending | — | Batch 2 |
| W-B(B1-B2) 热路径 | B | ⏳ pending | — | Batch 3（依赖 W-A） |
| W-F(F1) Offer 容量 | F | ⏳ pending | — | Batch 3 |
| W-D(D1/D2) 前端瘦身 | D | ⏳ pending | — | Batch 4 |
| W-E(E1) Offer CSV | E | ⏳ pending | — | Batch 4 |
| W-D(D4) 后端拆分 | D | ⏳ pending | — | Batch 5（错批避开 W-B B3） |
| W-F(F2/F3) 迟来回传 | F | ⏳ pending | — | Batch 5 |

## 已完成
- 2026-12-03：三份权威裁决 + 全量 54 issue 分类（`docs/authority-triage-2026-12-03.md`，committed）。
- 2026-12-03：CI-red 单测修复（`fix/click-execution-deferred-context-test`），单测 5982→5983 全绿，PR #754（e2e 一例 flake）。
- 2026-12-03：Batch 1 并行派发——W-A(A1) tiered-cache 骨架（PR #755）+ W-G(G2/G3) JWT 续期验收（PR #756），review PASS、单测 tsc 绿。
- 2026-12-03/04：Batch 2 并行派发——W-C(C3/C4) cron门控+status 聚合（PR #757）+ W-H(H1) 报表口径 web 90天披露（PR #758），review PASS、单测 tsc 绿。

## 待办（下一步）
- Batch 1/2 四个 PR (#754/#755/#756/#757/#758) 等 CI 绿 → lead merge 收口。
- Batch 2'：W-C(C1/C2) DO SQLite 迁移（seen_keys 表 + 4h Alarm + 兼容双读）by lead 用 d1-migrations。
- Batch 3：W-B(热路径,D依赖W-A底座) + W-F(Offer 容量一致性)。待 W-A merge 后 rebase。
- Obsolete/冲突 issue 清理（见下候选清单）。

## Obsolete 候选（与三份权威全冲突/被覆盖，可关闭）
> 需 lead 最终确认；关闭前在 issue 留关闭理由并链接权威票。
- #684 六维度整改路由表 — 已被 #753/#719/#720 收口为执行总纲，原路由表 concat 到权威。
- #537/#555 对标 sweep/表格 epic — 归并入 #753 D 与 W-E/W-D，epic 目的达成后关闭。
- #589 delivery 接续清单 — 已被 `docs/coordinator-ledger`/本账本取代。
- #453 release bypass 记录 — 历史通报，已被 #670 工具链精简与当前 strict 路径覆盖（保留原字节通报，可关）。
- #108/#605/#606 历史移交/T3 交接 — 需逐条核对是否已由后续实现闭环。

## 决策记录（Ruling）
- 并行上限保守取 2/批（写集冲突与调度能力约束），而非全 8 并发。
- 单测修复采用「对齐 async 语义」而非改回同步（尊重 #perf A1 的设计取舍）。
