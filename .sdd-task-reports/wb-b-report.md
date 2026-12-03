# W-B 报告：点击 302 热路径提速（#753 B1-B2 + #720 门禁 + #664）

- 分支：`module/w-b-hotpath`
- 写集：`src/routes/click.ts` + `src/routes/click.test.ts`（`src/hotpath` 未新建——B1/B2 在既有 `click.ts` 内就地完成；`finalizeAndRespond` 统一管线属 B3，不在本任务范围）
- 基底：基于现有 `live-config-cache` / `edge-cache` 底座，未依赖 W-A 的 `tiered-cache.ts`（#755 未合入）。

---

## 1. 现状时序总结（改前主 302 热路径 await 点）

对 `executeClick`（非 V2、普通 302 分支）的原待序：

1. `await readLiveClickConfigCached`（live-config，DB 路径）
2. 创建（不 await）：`prefetchIpReputation` → `ipdbTask` → `entryDeliveryTask` → `parallelUniqueTask`（`isUniqueBatch`/`isUnique` **立即启动**，RPC 与 config 并行在途）
3. `await Promise.all([ipdbTask, entryDeliveryTask])`（ipdb 用于 flow filter 的 ip_class，须在 flow 判定前）
4. `await parallelUniqueTask`（**唯一性 RPC 被判重结果阻塞主路径**，即使 entry 无任何 uniqueness 消费方）
5. `selectFlow` / `followCampaignTransfers`（await）
6. `await resolveCapacityOfferCached`（容量判定）
7. `await readLandingHtmlCached`（landing HTML，**在 capacity 之后再串行等待**）
8. token 签名 / 出站 subid / 组装 302 返回

诊断：
- 本地 UNIQUE_DO（isUnique/isUniqueBatch）已**在途并行**（创建即启动），但**await 点仍卡在第 4 步**；GLOBAL_UNIQUE 已有 #736 异步化，本地层未补。
- capacity（6）与 landing（7）互不依赖，但实际**串行**（landing 等 capacity 完成后才开始读）。

---

## 2. 改动

### B1：无 uniqueness 消费者 Campaign 的本地 UNIQUE_DO 异步化
- 新增 `flowUsesUniquenessFilter(flow)`：解析 `flow.filters`，判断是否存在 `type === "uniqueness"` 行。
- 计算 `entryUsesUniquenessFilter`（entry 任一 active flow 消费 uniqueness）与
  `canDeferLocalUnique = !dryRun && !onDecision && !entryUsesUniquenessFilter && !entryBindVisitors`。
- 唯一性执行分支（parallelUniqueTask / 内联 batch / 内联 single）三路：当 `canDeferLocalUnique` 成立时，
  **不再 await**，取 `unique = true`（乐观新访客）并把已启动的判重 RPC 经 `defer`（`ctx.waitUntil`）后台完成；
  主路径直接继续 selectFlow / offer / landing → 302。
- **语义红线保留**：Click API / Simulate（`options.onDecision`）、存在 uniqueness filter 的 flow、bindVisitors、
  dryRun 场景一律仍 await 真实判重（排除在 defer 之外）。`globalUniquePromise` 沿用 #736：非 onDecision 走 waitUntil。
- 结果：无判重 Campaign 的 302 主路径不再被 UNIQUE_DO RPC 等待。

### B2：需判重时的全并行化压缩
- 核验结论：`ipdbTask` / `parallelUniqueTask`（本地判重）本就在 config 读取后**立即创建、在途并行**；真正可消的串行是
  **「capacity → landing」**（原 landing 在 capacity await 之后才创建）。
- 把 `resolvedFlowId` / `resolvedLandingId` 计算与 `landingTask = readLandingHtmlCached(...)` 的**创建提前到 capacity 判定之前**，
  使 landing 读取与 `resolveCapacityOfferCached` 并发；后续**只 await 一次** `landingTask`，消除 `capacity → landing` 串行等待。
- 注：`isUniqueBatch` 与 `capacity/landing` 放入同一层 Promise.all，仅在**无判重（B1 defer）**时成立（此时无需判重结果路由）。
  需判重场景 selectFlow 依赖判重结果，capacity/landing 只能在选流后再读，无法与判重同一层并发——此为固有依赖，
  已由 B1 在无判重场景解耦；需判重场景的 capacity‖landing 并发是本 B2 的具体收益。

---

## 3. 单测 / tsc / prettier 结果

- 指定验证（全部绿）：
  - `npx vitest run src/routes/click.test.ts src/routes/click-execution.test.ts src/routes/click-delivery.test.ts` → **195 passed**
  - `npx tsc --noEmit` → **exit 0**
- 扩展影响面（绿）：另跑 click-api / click-cap-refund / click-capture / click-filters / click-integrated /
  click-ip-reputation / click-visitor / clicks / paired-deliverability / click-transfer / click-transfer-accounting /
  click-offer-values-workerd / click-transfer-cta-endtoend → 合计 **259 passed**
- 每个改动文件已 `npx prettier --write`（CI 强制 prettier --check 已满足）。

### 受影响测试的更新
由于 B1 改变了“无 uniqueness 消费方 Campaign 不再 await 本地判重”这一既有行为，`click.test.ts` 中两处依据旧串行语义的用例按新行为修订：
1. 原 `repeat click (DO returns isUnique=false) → AE d1=0`（无 filter 无 onDecision）改为两则：
   - `#753 B1: 无 uniqueness 消费者 → 本地判重异步化，AE d1 乐观置新访客`（d1=1 乐观、判重 RPC 已启动仍未阻塞返回）；
   - `需判重（flow 消费 uniqueness）→ repeat 仍 await 判重，AE d1=0`（用 uniqueness IS NOT filter 保留“重复仍被准确记录”的保证）。
2. `#347 stream 层` 用例 1 给 flow 加 `uniqueness IS true` filter，使其保持“需判重在途 awaited”测试意图（d5=1 + markFlowSeen 写回）；
   用例 2/3 在 B1 defer 下断言仍成立（d5=0、无 markFlowSeen），未改。

---

## 4. 与 W-A（tiered-cache）的对齐点标注
- 本任务按 brief 不依赖 #755 的 `tiered-cache`。B1 的判重异步化、B2 的 capacity‖landing 并发都是**运行时并发/异步重构**，
  与缓存引擎无耦合，无需 tiered-cache。
- 当 #755（`src/lib/tiered-cache.ts`）合入并在 rebase 时替换 `live-config-cache` / `edge-cache` 底座后，
  B2 中 `resolveCapacityOfferCached` / `readLandingHtmlCached` 的并发调用点可直接平移（入参不变）；
  B1 的 `canDeferLocalUnique` 判定与 `defer` 管道不依赖缓存实现。无待 rebase 的代码冲突，仅需在 W-A rebase 时复跑本报告验证项。

---

## 5. Concern

- **AE d1 乐观语义**：对「无 uniqueness filter、无 onDecision/bindVisitors、无转走链」的点击，本地判重不再阻塞 302，
  `unique` 乐观置新访客 → 仅 AE `isUnique`（d1）在该类点击上落乐观位 1。
  **d5 不是乐观位**：defer 分支不入判重结果，`streamPerFlow` 保持 `{}`，`d5` 记 0（未判定，不伪造「判新」）。
  缓解：带合法 `uc` Cookie 的回头客仍走 cookie 短路（`unique=false`，精确）；后台 waitUntil 仍完成判重 RPC 持久化 ip+ua 指纹，
  未来判重/全球层一致；`markFlowSeen` per-flow 首见写回在 defer 分支被跳过（背景 isUniqueBatch 已持久化指纹）。
  若 AE 唯一性统计对此类流量要求严格精确，后续需把 AE 写入（与判重结果）整体延期到后台校正——目前为兼顾 302 快速返回，
  按其统计取乐观位（与 #736 d6 乐观口径一致）。
- **转走目标消费 uniqueness 的边缘情形**：entry 存在任一 active `send_to_campaign` 转走 flow 时，
  B1 在 fix-loop #1（见下）将本地判重排除 defer 并仍 await 真实判重；下游转走目标 campaign 的 flow 复用
  entry 的共享 `unique` 时拿到的是**已 await 的真实值**，不再见乐观 true，守住红线。
- 客户端 P95<200ms（#720 硬门禁）保持不倒退：改动只增减并发而非改变既有放行/拦截/归因逻辑；未引入新的跨区 D1 往返。
- #753「无判重 P50≤15ms」为**方向性目标**；本改动移除峰值延迟项（UNIQUE_DO RPC await），实际 P50 提升需生产 Server-Timing 实测复核（本仓本地不跑全量 e2e/性能）。

---

## 7. Commit
- `1539196f`（`module/w-b-hotpath`）：`perf(click): #753 W-B 热路径——B1 无判重 Campaign 本地 UNIQUE_DO 异步化；B2 capacity‖landing 并行`
- 工作树仅含本任务写集两文件 + 报告。

---

## 8. Fix-loop（review 三项 finding 落实）

**Finding #1（downstream uniqueness transit）——决策与实现：保守 fix (a)**
- 核验结论：transfers 回调（`followCampaignTransfers`）对下游转走目标 `selectFlow` 时，`matchesNormalizedFlow`
  直接复用**本点击入口作用域的共享 `unique`** 变量过滤；转走重入**不**重算自身唯一性。故 reviewer 的 option (b)
  （转走重入自算唯一性）**不成立**，须走保守 fix (a)。
- 实现：新增 `entryHasTransferFlow` = entry 是否存在任一 active `send_to_campaign` flow；并入
  `canDeferLocalUnique` 守卫（`&& !entryHasTransferFlow`）。只要 entry 可能转走，就**排除 defer**、
  仍 await 真实判重 → 下游转走目标 flow 消费 uniqueness 时拿到的是已 await 的真实 entry 判重结果，而非乐观 true。
- 红线保持：任何「flow filter 依赖 uniqueness 且可能被下游转走链命中」的场景仍 await。代价：带转走链的 entry
  campaign 不再走 B1 defer（放弃该部分 302 加速，换取下游唯一性过滤正确性）。B2（capacity‖landing 并发）不受影响。

**Finding #2（test coverage）——参数化测试**
- `click-execution.test.ts` 新增 `#753 B1 排除项 %s：不 defer 判重`，覆盖 bindVisitors / onDecision / dryRun 三行：
  - bindVisitors：断言 `isUnique` 被调、d1 如实回落 0（isUnique=false → unique=false），不 defer；
  - onDecision：断言 `isUnique` 被调、`observe.unique===false`、d1=0，不 defer；
  - dryRun：断言判重整体禁用（`isUnique` 不被调、`decision.unique===null`、无 AE 写），B1 也不生效。
- 为支持探针，`setup` 增加 `opts`（`withDecision`/`dryRun`），默认行为不变。

**Finding #3（doc d5 措辞）——报告修正**
- 原标题「AE d1/d5 乐观语义」改为「AE d1 乐观语义」；明确：defer 分支 `streamPerFlow` 保持 `{}` → **d5=0
  （未判定，不伪造判新）**，仅 **d1** 为乐观 1。§5 Concern 措辞同步。

### 验证闭环
- `npx prettier --write src/routes/click.ts src/routes/click-execution.test.ts` ✓
- `npx vitest run src/routes/click.test.ts src/routes/click-execution.test.ts src/routes/click-delivery.test.ts` → **198 passed**
- `npx tsc --noEmit` → **exit 0**
- 新 commit（fix-loop）：`c66af8f7`（`module/w-b-hotpath`）`fix(click): #753 fix-loop#1 转走链 consumer uniqueness 时排除 B1 defer；fix-loop#2 参数化测试断 assert 不 defer`
## Fix-loop 2（CI-caught regression）
CI unit caught: bindVisitors='s' wrongly deferred by B1 -> DO-failure swallowed (200 vs expected 500). Root cause: canDeferLocalUnique used entryBindVisitors (sl/slo only) to gate defer, but 's' is also a binding mode requiring await + fail-closed. Fixed: split entryUsesVisitorBinding (s/sl/slo, gates defer) from entryBindVisitors (sl/slo, binds isUnique keys). Strengthened exemption test to drive 's' (bindVisitors-s) in addition to 'sl'. visitor-binding(72)+click(120)+click-execution(23)+delivery/api/execution(290) all green, tsc 0.
