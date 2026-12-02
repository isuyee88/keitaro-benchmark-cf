# 待提交变更审阅与 GitHub issue 交叉核实

> 2026-11-30 生成，基于分支 `feat/bot-ua-catalog-20261128`（HEAD `fae2287`）的只读审阅 + 本会话实测验证。本文件为分析存档，未提交；是否保留/提交由用户决定。

## 一句话结论

工作树是**跨模块混批**（80+ 项，分属 Bot UA / Codex 工具链 / 业务性能 / 对标 e2e 与文档等多组），需按模块拆分再进入 PR。本会话对其中可独立验证的单元全部绿灯；但**没有任何 open issue 可仅凭本次本地验证关闭**，各票须按 `docs/module-delivery-plan.md` 的原始范围走模块级真实验收后才关闭。

## 已实测验证（命令 + 退出码，本会话全访问授权下运行）

| 命令 | 结果 |
|---|---|
| `npm run check:codex` | PASS，exit 0 |
| `npm run test:codex` | 55 pass / 0 fail，exit 0 |
| `node --test ops/scripts/dev/expand-only-guard.test.mjs` | 13 pass / 0 fail，exit 0 |
| `npx vitest run`（bot-UA + 新业务单元，7 文件） | 29 pass / 0 fail，exit 0 |

未跑：全量 `preflight-push` / `typecheck` / `lint` / `e2e` / 真实远程 `stage-verify`（需可用浏览器、可写 `.git` 收据、远程绑定）。

## A. 自洽、实测绿灯、可能单独提交

- D1 expand-only 守卫（staged）：`expand-only-guard.mjs` + `.test.mjs`
- Codex 工具链：`codex-command|eval|runtime-smoke|ops-test-selection`(+tests)、`track-design|track-memory` skills、`architect|planner.toml`、`config.toml`、`preflight-push|pre-push-fast|codex-preflight`、`package.json`、`codex.md`、`AGENTS.md`
- Bot UA 可编辑特征库核心：`shared/bot-ua.ts`+`bot-ua-seed.json`+tests、`settings.ts` schema、`bot-evidence.ts`、`runtime-settings.ts`、`click.ts`、`routes/settings.ts`、`BotUaCatalog.tsx`、`build-bot-ua-seed.mjs`+test、`docs/bot-ua-*.md/json`
- e2e 断言补充（9 文件）：`campaigns-page/chart-tooltip/click-log/conversion-log/mantine-entities/object-line/reports/settings/prod-review.spec.ts`
- 文档/审计证据：`parity-audit…`、`parity-evidence/`、`parity-todo`、`redirect-cache-assessment…`、`traffic-flow-*.{md,json}`、affiliate-ops-toolchain spec

## B. 混入须剥离的 hunk（零耦合，应拆开提交）

- `admin.ts`+`admin.test.ts` 实体指标排序（`entity-metric-sort.ts`）
- `click-response.ts`+`click.ts` REMOTE/CURL 异步接线 + CSP `sandbox` + `#perf d7/bridgeTimeMs/d1From` 埋点
- `PrivacySettings.tsx` 文案/["开关未接线"提示移除]（#30/#499 相关）

## C. 已可验证但未满足原票范围、不能据此关票

- Bot UA 发布门禁未通：`bot-ua-validation-2026-11-28.json` 自述 `structuredCatalogDeployed:false`、`remoteStage:db=unreachable`、独立审查未取得；文档 85 vs 86 数字不一致待核对。
- e2e/docs 对应各对标票仅是部分断言覆盖。

## D. 机器态产物（提交前忽略或删除）

- `.playwright-cli/`（未被 .gitignore）
- `.acl-recovery/`（本会话 ACL 修复产物；仅 `*.jsonl` 被忽略）

## GitHub issue 交叉核实（无票可由此树关闭）

| Issue | 关系 | 可关闭 | 原因 |
|---|---|---|---|
| #580 页面/弹窗断言假通过 | `prod-review.spec.ts` 直接修复 | ❌ | 全套未重跑；需随模块 PR 发布 |
| #500 Settings·Bots | 同区做 UA 结构化目录 | ❌ | “Enable Spambot list”、IP 去重未做 |
| #632/#633 Offer 容量 | `offer-capacity.ts` 仅读路径单次往返 | ❌ | 写/对账 `offer-capacity-count-reconcile.ts` 零改动 |
| #628/#623 S2S/巡检 | 端点/对象不符的弱相关 | ❌ | 不同表面 |
| #605/#606/#589 工具链 | 机制层重叠 | ❌ | 无显式引用/未闭环 |
| #46/#141/#486/#498/#530/#539/#494 | e2e/审计部分断言 | ❌ | 原票真实业务矩阵、原生 D1/AE、时延等未补齐 |
| #611/#613/#614/#617 | 仓库内零引用 | ❌ | 无证据 |

## 下一步

1. 按 A/B 拆分独立提交/分支。
2. 清理 `.playwright-cli/`、`.acl-recovery/`。
3. 每模块 clean HEAD `preflight-push` → `reviewer` 独立审查 → 正常 PR → 受控发布，满足原始范围后逐票关闭。