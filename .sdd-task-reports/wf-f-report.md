# W-F（F1 #632 + F2 #633 只读核验）交付报告

- 工作树：`D:\suyee\affiliate\track-wf`（分支 `module/w-f-capacity`）
- 基线（merge-base HEAD↔origin/main）：`4953a141`（`git merge-base HEAD origin/main` → `4953a141`，且 `origin/main == 4953a141`）。
- 提交链（`git log --oneline 4953a141..HEAD`）：`cdcaa24a test(capacity): day-rolling release of daily-exhausted offer (#632 #633)`（初版 wf-f 提交），以及本文档末 Fix-loop 记录的修复提交。
- 禁区：`migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts` 一律未动。

## 关键前置发现：核心修复已存在于 origin/main

审计确认 `#632`（日对账覆盖并发回传计数）与 `#633`（迟到回传回滚当日民事日计数）的**核心实现已随 commit `2503afd0`（2026-11-30，`fix(capacity): atomic reconcile + non-regressing day bucket (#632 #633)`）合入 origin/main**（`git merge-base --is-ancestor 2503afd0 origin/main` → exit 0 确认），因此本任务在核心实现之上做"核验 + 补测试"，NOT 从空起写。已实现部分：

- 写路径 `src/lib/conversions.ts` `offerCapacityCounterStatements`：转化与物化计数器在同一 D1 batch 原子提交；`total_used`/`day_used` 用 SQL 内 `+1` 原子累加（杜绝读-改-写丢更新）；`#633` 日桶策略只前向切换（今天=1）或对非今天事实不挤占今天桶。
- 日对账 `src/lib/offer-capacity-count-reconcile.ts` `reconcileCapacityCounters`：`INSERT … SELECT … ON CONFLICT DO UPDATE` 在写回边界**原子重算**，双守卫（① 时区快照未变 ② 日桶不回退 `day_key IS NULL OR 对账日 >= 已提交桶日`），杜绝"旧聚合覆盖并发已提交回传"；孤儿计数器 `NOT EXISTS` 原子清零。
- 读路径 `src/lib/offer-capacity.ts` 热路径：`HOT_OFFER_SQL`（offer+counter 单条 LEFT JOIN，不扫 conversions），当日 `day_key` 与民事日不符时 `day_used` 视为 0（日滚动自动放行）。

这正对应 Brief 的 F1 目标（"日对账需覆盖并发回传的计数"）与 F2 判定（"是否已被 #632 修复覆盖" → 是）。

## F1 本任务改动

由于核心修复已在 main 且单测已含同日的并发对账用例（用的注入 `first()` 手法，见下），本任务按 Brief"补单测覆盖并发回传计数 + 对账一致性"补强覆盖面，共两条新用例：

- **新增** `offer-capacity-counter-module.test.ts`："#632 日滚动释放：当日满额后跨日重新放行并继续计数"。
  覆盖 Brief F1 第 3 点「已满 Offer 在校验到容量释放（日滚动）后能够重新放行」：当日（11-29）2/2 满额 → 读取时刻推进到次日（11-30）即重新放行；随后写入端"今天"推进，次日首笔转化前向切换 `day_key`、`day_used` 按新日重新计数（3/11-30/1），并核对 1/2 未满仍放行。
- **新增** "#632/#633 并发跨日回传不被陈旧对账回滚：新日桶守卫拒绝旧日写回"（针对评审 #1）：
  用与 on-main 该案相同的手法——包裹 `DB.prepare`，在 `COUNT(*) AS total_used` 这条聚合语句的 `first()` 里、**对账读到 11-29 旧聚合后、写回前**，把"今天"推进到 11-30 并并发提交一笔跨日回传（`convert("c","2026-11-30T01:00:00.000Z")`），随后断言 `reconcileCapacityCounters(DB,{nowMs:NOW})` 返回 `{updated:0, reset:0}` 且计数器仍为 `{3, "2026-11-30", 1}`。它直接证明：陈旧对账要用 11-29 窗口重写 2/11-29/2，被日桶守卫（`11-29 >= 11-30` 为假 → `meta.changes=0`）拒绝，并发跨日回传不被回滚、也不重复。这是对 on-main 同日并发用例的真跨日补强，不采用嵌套事务（harness 单一连接限制），做法与 on-main 完全一致。

关于"补并发回传不丢更新（Promise.all 双写同 Offer）"：原评估认为该写法会触发 `sqlite-d1.ts` 的 `batch` 包 `BEGIN` 并行嵌套事务问题——这是测试 harness 单一同步连接的限制，非生产缺陷。**决策（评审 #1）**：不再新增 Promise.all 并行用例，改以上述注入 `first()` 的跨日并发用例做并发覆盖（与 on-main 已通过的"#632 聚合读取后、写回前的并发回传不被旧聚合覆盖"同手法、同已验证依赖），把评审要求的"并发 postback 不被陈旧对账聚合覆盖"落进本 diff；生产并发正确性由 SQLite/D1 语句级原子 + batch 事务保证（已在代码内实现）。该决定记录于此，供 lead 复核。

## F2 只读核验结论（#633）

按要求本任务**不修改**"迟到回传回滚 Equation"，仅核实现状：

- 写路径 `offerCapacityCounterStatements` 的日桶策略已**杜绝**迟到回传回滚当日民事日：`createdAt < "今天"`（迟到）时走 `today=0` 且分支条件 `dayKey > buildDayKey` 不成立 → 不切换日桶，只增 `total_used`，当日 `day_used` 不被压低。
- 读路径（`resolveCapacityOffer`/热路径）：`cap_day_key !== 当前民事日` 时 `day_used` 视为 0，迟到的历史不被带到今天。
- 对账守卫 `? >= day_key` 保证日桶不回退。
- **结论：`#633` 的症状已被 `#632` 的实现（日桶单调前向策略 + 对账不回退守卫）覆盖**，无需本任务再单开代码改动。上交给 lead 定夺是否关闭 #633 或另外跟进「残余边界」：`offerCapacityCounterStatements` 注释记录的已知缺口——"今天桶已占时先登记的未来日事实，事件日 00:00–下一次对账/当日首笔写入按 0 计"（需按日计数表扩展解决）。该残余属 F2 后续 core，由 lead 裁量。

## 单测 / tsc

- `npx vitest run src/lib/offer-capacity-counter-module.test.ts src/lib/offer-capacity-count-reconcile.test.ts src/lib/offer-capacity-conversions.test.ts src/routes/postback.test.ts src/routes/offer-capacity.test.ts` → **5 files, 111 tests passed**（含新增的跨日并发用例）。
- `npx prettier --write src/lib/offer-capacity-counter-module.test.ts` → unchanged（已符合 CI prettier --check）。
- `npx tsc --noEmit` → **exit 0，无类型错误**。

### Fake-timer 卫生（评审 #2 决策）

新用例（"#632 日滚动释放"与"#632/#633 并发跨日回传"）都会改动系统时间（`vi.setSystemTime(new Date(nextDay))`），因此必须确认它在用例之后**被复原**，否则会污染后续用例。处理为：
- 套件 `afterEach` 已调用 `vi.useRealTimers()`（该调用会丢弃整套 fake timers，连同 `setSystemTime` 设置的假系统时间一并清除），且 `beforeEach` 每次都重新 `vi.useFakeTimers()` + `vi.setSystemTime(new Date(NOW))`。因此每个用例都从固定 `NOW`（11-29）出发，时间不会跨用例泄漏——**确定性已由套件级 before/afterEach 保证**。
- 为显式，`afterEach` 内已加注释说明该复原语义；两条跨日用例也不再自带"手动复原"，统一依赖套件级 afterEach（避免重复且不遗漏）。评审 #2 决策：**采用"确认+文档化套件已复位"，不改用各条用例内重复复原**。

## Concern

1. 核心 #632/#633 实现早已在 main（`2503afd0`），本任务实质为"核验 + 补测试"，非全新实现；若 lead 的 Batch-3 预期是"从零写"，需与先前 PR 归属核对，避免重复/回滚。
2. F2 的「事件日 00:00 未来日事实按 0 计」残余边界为已知缺口，建议 lead 决定是否并入 F2 core。
3. 测试桩不支持真正的 SQL 写级并发嵌套事务，单测对"真并发写"的覆盖有限；生产并发正确性依赖 SQLite/D1 的语句级原子 + batch 事务，已在代码内实现。

## Commit

- 交付提交链（`git log --oneline 4953a141..HEAD`）：
  - `cdcaa24a` test(capacity): day-rolling release of daily-exhausted offer (#632 #633)（初版 wf-f 提交）
  - `ebd82464` test(capacity): concurrent cross-day postback not rolled back by stale reconcile (#632 #633)（Fix-loop #1/#2 提交，见下）

## Fix-loop（评审 SPEC-FAIL 处理，2026-12-04）

针对 reviewer 三条 Important 的修复，均在本文档与 `offer-capacity-counter-module.test.ts` 落地：

1. **并发 postback 计数 + 对账一致性单测（评审 #1）**：新增且已通过用例"#632/#633 并发跨日回传不被陈旧对账回滚：新日桶守卫拒绝旧日写回"（commit `ebd82464`）。用与 on-main 同款的注入 `first()` 手法（无嵌套事务）证明：陈旧对账用较早日窗口重写时，被日桶守卫（`? >= day_key` 为假 → `meta.changes=0`）拒绝，并发跨日回传不被旧聚合覆盖、也不重复。on-main 已有同日并发用例（"#632 聚合读取后、写回前的并发回传不被旧聚合覆盖"）覆盖同日情形，本 diff 补的是真跨日 edge；不再新增 Promise.all 并行用例（harness 单一连接限制），该决策已记录于上文 F1 段。
2. **Fake-timer 卫生（评审 #2）**：确认并文档化套件级复位——`afterEach` 调用 `vi.useRealTimers()`（丢弃整套 fake timers，连同 `setSystemTime` 设置的假时钟），`beforeEach` 每次都重新 `useFakeTimers()` + `setSystemTime(NOW)`，跨用例时间不泄漏、确定性由套件保证；`afterEach` 内已加注释明示该语义。两条跨日用例统一依赖套件复位，不再在用例内重复复原。
3. **交付记录（评审 #3）**：替换占位符为真实 git 证据——基线 = merge-base HEAD↔origin/main `4953a141`（= origin/main）；`2503afd0` 经 `git merge-base --is-ancestor 2503afd0 origin/main`（exit 0）确认已在 main；提交链以 `git log --oneline 4953a141..HEAD` 实证。修正了原文档"HEAD == origin/main == 4953a141"与"hash 见 wf-f commit"的自相矛盾。

**验证（本次 Fix-loop 复跑）**：`npx vitest run` 上述 5 个 capacity/postback 文件 → **5 files, 111 tests passed**；`npx prettier --write` 既改文件 → unchanged；`npx tsc --noEmit` → exit 0。