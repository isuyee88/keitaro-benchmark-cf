# W-F（F1 #632 + F2 #633 只读核验）交付报告

- 工作树：`D:\suyee\affiliate\track-wf`（分支 `module/w-f-capacity`）
- 基线：`4953a141`（origin/main）。提交：见文末 commit hash。
- 禁区：`migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts` 一律未动。

## 关键前置发现：核心修复已存在于 origin/main

审计确认 `#632`（日对账覆盖并发回传计数）与 `#633`（迟到回传回滚当日民事日计数）的**核心实现已随 commit `2503afd0`（2026-11-30，`fix(capacity): atomic reconcile + non-regressing day bucket (#632 #633)`）合入 origin/main**，分支与 main 重合（`HEAD == origin/main == 4953a141`），本任务 NOT 从空起写。已实现部分：

- 写路径 `src/lib/conversions.ts` `offerCapacityCounterStatements`：转化与物化计数器在同一 D1 batch 原子提交；`total_used`/`day_used` 用 SQL 内 `+1` 原子累加（杜绝读-改-写丢更新）；`#633` 日桶策略只前向切换（今天=1）或对非今天事实不挤占今天桶。
- 日对账 `src/lib/offer-capacity-count-reconcile.ts` `reconcileCapacityCounters`：`INSERT … SELECT … ON CONFLICT DO UPDATE` 在写回边界**原子重算**，双守卫（① 时区快照未变 ② 日桶不回退 `day_key IS NULL OR 对账日 >= 已提交桶日`），杜绝"旧聚合覆盖并发已提交回传"；孤儿计数器 `NOT EXISTS` 原子清零。
- 读路径 `src/lib/offer-capacity.ts` 热路径：`HOT_OFFER_SQL`（offer+counter 单条 LEFT JOIN，不扫 conversions），当日 `day_key` 与民事日不符时 `day_used` 视为 0（日滚动自动放行）。

这正对应 Brief 的 F1 目标（"日对账需覆盖并发回传的计数"）与 F2 判定（"是否已被 #632 修复覆盖" → 是）。

## F1 本任务改动

由于核心修复已在 main 且单测已含并发对账用例（`offer-capacity-counter-module.test.ts` 的 "#632 聚合读取后、写回前的并发回传不被旧聚合覆盖" 用注入 `first()` 在聚合读后、写回前插入并发转化），本任务按 Brief"补单测覆盖并发回传计数 + 对账一致性"补强覆盖面：

- **新增** `offer-capacity-counter-module.test.ts`："#632 日滚动释放：当日满额后跨日重新放行并继续计数"。
  覆盖 Brief F1 第 3 点「已满 Offer 在校验到容量释放（日滚动）后能够重新放行」：当日（11-29）2/2 满额 → 读取时刻推进到次日（11-30）即重新放行；随后写入端"今天"推进，次日首笔转化前向切换 `day_key`、`day_used` 按新日重新计数（3/11-30/1），并核对 1/2 未满仍放行。
- 曾尝试补"并发回传不丢更新（Promise.all 双写同 Offer）"单测；遭测试桩限制（`sqlite-d1.ts` 的 `batch` 包 `BEGIN` 不支持 npm 并行嵌套事务）——这是测试 harness 单一同步连接的限制，非生产缺陷。真实的跨写并发对账已由上述注入用例覆盖，故弃写该冗余用例。

## F2 只读核验结论（#633）

按要求本任务**不修改**"迟到回传回滚 Equation"，仅核实现状：

- 写路径 `offerCapacityCounterStatements` 的日桶策略已**杜绝**迟到回传回滚当日民事日：`createdAt < "今天"`（迟到）时走 `today=0` 且分支条件 `dayKey > buildDayKey` 不成立 → 不切换日桶，只增 `total_used`，当日 `day_used` 不被压低。
- 读路径（`resolveCapacityOffer`/热路径）：`cap_day_key !== 当前民事日` 时 `day_used` 视为 0，迟到的历史不被带到今天。
- 对账守卫 `? >= day_key` 保证日桶不回退。
- **结论：`#633` 的症状已被 `#632` 的实现（日桶单调前向策略 + 对账不回退守卫）覆盖**，无需本任务再单开代码改动。上交给 lead 定夺是否关闭 #633 或另外跟进「残余边界」：`offerCapacityCounterStatements` 注释记录的已知缺口——"今天桶已占时先登记的未来日事实，事件日 00:00–下一次对账/当日首笔写入按 0 计"（需按日计数表扩展解决）。该残余属 F2 后续 core，由 lead 裁量。

## 单测 / tsc

- `npx vitest run src/lib/offer-capacity-counter-module.test.ts src/lib/offer-capacity-count-reconcile.test.ts src/lib/offer-capacity-conversions.test.ts src/routes/postback.test.ts src/routes/offer-capacity.test.ts` → **5 files, 110 tests passed**。
- `npx prettier --write src/lib/offer-capacity-counter-module.test.ts` → unchanged（已符合 CI prettier --check）。
- `npx tsc --noEmit` → **exit 0，无类型错误**。

## Concern

1. 核心 #632/#633 实现早已在 main（`2503afd0`），本任务实质为"核验 + 补测试"，非全新实现；若 lead 的 Batch-3 预期是"从零写"，需与先前 PR 归属核对，避免重复/回滚。
2. F2 的「事件日 00:00 未来日事实按 0 计」残余边界为已知缺口，建议 lead 决定是否并入 F2 core。
3. 测试桩不支持真正的 SQL 写级并发嵌套事务，单测对"真并发写"的覆盖有限；生产并发正确性依赖 SQLite/D1 的语句级原子 + batch 事务，已在代码内实现。

## Commit

- hash：见 `wf-f` commit（`module/w-f-capacity`）。