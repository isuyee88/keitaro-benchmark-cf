# W-D · ESLint 代码规范门禁（Architecture-as-Code 体量/复杂度护栏）— 任务报告

- 任务：Batch-4 · W-D D1（#753 子系统 D + #719 Phase1）
- 分支：`module/w-d-frontend`（基于 origin/main `a5e0d698`）
- 改动范围：仅 `eslint.config.js`（未改动任何业务源码）
- 完成时间：2026-12-04

## 改了什么（规则）

集中在 `eslint.config.js` 的尺寸块（命中 `src/**/*.ts`、`web/src/**/*.{ts,tsx}`、`shared/**/*.ts`，忽略 `**/*.test.ts`/`.tsx`）：

| 规则 | 全局阈值 | 门槛语义 |
|---|---|---|
| `max-lines` | `error`，max 400，skipBlankLines+skipComments | >400 行 → error |
| `max-lines-per-function` | `error`，max 80 | 单函数 >80 行 → error |
| `complexity` | `error`，max 15 | 圈复杂度 >15 → error |

**关键设计**：全局为 `error`，存量超标文件通过两个棘轮白名单豁免：
- **白名单 A（off）**：37 个 >400 行的既有超大业务文件，整体关闭三规则（既有，保留）。
- **白名单 B（warn）**：150 个在 `npx eslint .` 中实测命中三规则的存量文件，把三规则降为 `warn`（保留可见度、不阻断 lint/pre-push）。

`npx eslint .` 由此维持 **0 error**（warnings 因白名单 B 设为 warn 而基本维持 298）；新文件/新函数不在白名单 → 命中全局 ERROR，100% 强制拆分。

## 白名单文件数与清单策略

- 白名单 A：37 个 max-lines 超大文件（既有）。
- 白名单 B：150 个文件，从全量 `npx eslint . --format json` 结果逐条提取（凡涉及 max-lines / max-lines-per-function / complexity 三规则之一者全部纳入），路径已统一正斜杠；映射准确、无遗漏（见验收反证）。
- 两清单均标注「只减不增 / 拆完一个即从列表删除，不得新增」的棘轮纪律。

## 验收证据（`eslint_exit` / `tsc_exit` 均 0）

1. `npx eslint .` → `✖ 298 problems (0 errors, 298 warnings)`，exit 0。
2. `npx prettier --check eslint.config.js` → `All matched files use Prettier code style!`，exit 0。
3. `npx tsc --noEmit`（tsconfig + tsconfig.web）→ exit 0。改动仅 JS 配置、不涉类型，仍跑通以作证据。
4. **新文件强制反证**：临时在 `src/__ratchet_probe.ts` 放入复杂度 19 的函数 → `error Function 'probe' has a complexity of 19`，exit 1（已删除该探针文件）。

## 增量白名单机制说明

- 棘轮运转：全局 = error（新代码强制）；白名单 A/B = off/warn（存量豁免，避免现有 PR 卡死）。
- 新文件、新增函数从未拆分过的文件 → 命中全局 error，违反即拦截。
- 每拆分一个存量文件，从白名单 A/B 删除其路径，回到全局 error 强约束。
- 已知 ESLint flat config 局限：单规则单阈值，无法在一条规则内表达「≤300 warn / >400 error」双层，也无法做 diff-aware（只挡本新增/变更的超标行）——后者需专门 git-diff 比对脚本，留独立 Issue（沿用既有 #719 备注）。

## Concern

- 「≤300 warn / ≤400 error」的双层阈值无法用单条 ESLint `max-lines` 表达，本实现取「全局 error@400 + 存量 warn」的棘轮语义（更贴近「新文件强制、存量放行」的目标）。
- 白名单 B 规模较大（150 条），是当前规模下让「新文件 error + CI 0 error」同时成立的必要机制；随着拆分推进条目应持续下降。
- 测试文件（`**/*.test.ts/.tsx`）整体排除尺寸三规则：巨型 describe/fixture 块视为测试风格，不做架构债（既有决策，未变）。

## Commit

- 见 git `module/w-d-frontend` 最新提交。