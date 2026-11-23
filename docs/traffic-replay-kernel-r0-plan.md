# 确定性回放内核 R0：Flow 决策纯函数化 — 计划

> 状态：**草案，待用户批准**（批准前不建 Issue、不改代码）。
> 日期：2026-11-23。基线提交：`df15b12`（分支 `codex/parity-remediation-20261119`）。
> 上游提案：会话内"确定性回放内核（Traffic Replay Kernel）R0–R4"。本文只覆盖 R0。

## 1. 现状取证（代码事实，不是推断）

| # | 事实 | 出处 |
|---|---|---|
| F1 | Filter 求值**已经是纯函数**：`evaluateFlowFilters(config, input, deps)`，外部状态（unique、clickCounts、timezone）通过 `FlowFilterDependencies` 注入 | `src/lib/flow-filter-runtime.ts:32,201` |
| F2 | 抽签**已经确定性**：`pickWeighted` / `pickRandom` 用 FNV-1a(`clickId`) 作种子，无 `Math.random` | `src/routes/click.ts:213-249` |
| F3 | 随机源只有一处：`clickId = crypto.randomUUID()` | `src/routes/click.ts:430` |
| F4 | Flow 配置**已有不可变版本**：`flowVersionId` + `saveFlowRuntimeVersion` / `loadFlowRuntimeVersion` | `src/lib/runtime-versions.ts:38,301,326` |
| F5 | **缺口**：Flow 选择 `selectFlow` 是 `executeClick`（约 1200 行，`:398-1603`）里的闭包，在同一函数中交替做 I/O 和决策：KV/AE 计数读（`fetchFlowClickCounts` `:739`）、副作用开关 D1 读（`:771`）、DO 访客绑定写（`:825`）、forced/default/regular 分组与轮换（`:752-800`） | `src/routes/click.ts:714-842` |
| F6 | Campaign 跳转链 `followCampaignTransfers` 在 lib 里，但每一跳都回调 `selectFlow` | `src/lib/campaign-transfer.ts:66`；`click.ts:860-899` |
| F7 | 仓库**没有** `benchmark-targets.md`；现存延迟基线只有 2026-11-16 的 p50≈950ms（D1 跨区主导），之后可能已有优化 | `docs/click-hot-path-latency-2026-11-16.md:5,13` |

**修正上一轮提案**：上一轮把"求值散落、读运行时状态"整体标为 `[未验证]` 现状，这个判断偏悲观。纯函数化已经完成大半（F1–F4），R0 的真实范围比预估小：只需要把 F5 的闭包拆成"采集 → 决策 → 副作用"三段。

## 2. 需求澄清

### 2.1 结合子命中表

| 历史/存量 | 关系 |
|---|---|
| #135 系列 Flow 运行时（PR-1 求值器）、#158 原子互斥 | 直接前置：求值器已落地（F1），R0 在它之上抽决策层 |
| #103 轮换档位（sequential/random/weighted） | 决策层必须完整保留三档语义 |
| 访客绑定（bindVisitors s/sl/slo、DO） | 决策中唯一的**写依赖**，是 R0 的主要设计点（见 §3） |
| 点击热路径延迟（F7） | 约束：R0 不得新增任何 I/O 或 await |
| 模块交付契约 / stage-verify 收据 | R0 是纯重构，验收走 unit + integration，不需要远程业务矩阵 |

### 2.2 自问自答

**第 1 轮**
- Q：为什么现在做？A：R1 事件日志、R2 回放 diff、R3 影响预览都依赖"同输入 → 同决策"的可调用入口。没有 R0，后续三阶段只能各自复制 `executeClick` 的逻辑。
- Q：真实最终目的？A：明面上是可测试性；隐含的是**发布门禁降本**（用回放 diff 替代部分浏览器业务矩阵）和**操盘可预见性**（R3 改 Flow 前看影响）。
- Q：命中职能面？A：技术轴：后端（click 热路径）。业务轴：投流/归因（路由语义不能漂移）。前端和内容在 R0 不涉及。

**第 2 轮**
- Q：访客绑定是 DO 写，能放进纯函数吗？A：不能。拆成两步纯函数加一步副作用：`planRegular()` 先产出候选池和"是否需要绑定"，DO 绑定结果再作为输入交给 `finalizeSelection()`。DO 调用留在采集层。
- Q：`fetchFlowClickCounts` 是否只在需要时调用？A：现在按"存在 limit_clicks 行"决定是否读取，这个判定本身就是纯逻辑，可以提为 `requiredInputs(flows)`，由采集层据此决定读什么。热路径读次数不变。
- Q：怎么证明重构等价？A：把旧闭包**冻结复制**到测试目录作为 oracle，用带种子的生成器产出 N 条随机 Flow 配置和请求，逐条比对新旧决策（差分测试）。不引入 fast-check 等新依赖。

### 2.3 歧义与假设

| 项 | 结论 |
|---|---|
| 是否把 `followCampaignTransfers` 一并纯化 | R0 **不做**。只让每一跳调用新的 `decideFlow`；跳转循环留给 R0.5 或 R2 |
| 决策输出是否包含日志/告警 | 不包含副作用。`flow_filter_unavailable` 改为在决策结果里返回 `diagnostics[]`，由调用方 `console.warn`，日志字段保持不变 |
| 当前工作树有 73 处他人未提交改动（含 `click.ts`） | **假设 A1**：R0 在 `codex/parity-remediation-20261119` 合入 main 后，从新 main 开 worktree 实施，避免冲突 |

### 2.4 待用户确认

1. 是否批准 R0 按 §3 方案实施（纯重构，零行为变化）？
2. R0 是否等 `codex/parity-remediation-20261119` 合入后再开工（假设 A1）？
3. 差分测试规模：默认 5,000 条带种子的生成用例，单测预算 ≤ 10s。可以接受吗？

## 3. 方案

### 3.1 候选对比

| 维度 | A：三段式抽取（推荐） | B：整体搬进 Durable Object / 独立服务 | C：只加差分测试，不重构 |
|---|---|---|---|
| 正确性风险 | 低（差分 oracle 兜底） | 高（状态迁移） | 无 |
| 热路径延迟 | 不变（零新增 I/O） | 可能 +DO 往返 | 不变 |
| 为 R1–R3 铺路 | 是 | 是，但过重 | 否 |
| 回滚 | 单 PR revert | 复杂 | 不涉及 |
| 工作量 | 中（约 300–500 行移动）`[估算]` | 大 | 小 |

推荐 **A**。B 违反最小变更原则；C 拿不到可复用入口。

### 3.2 设计

```
采集层（click.ts，保留全部 I/O）
  need = requiredInputs(flows, campaignCfg)            // 纯：要不要读 counts / controls
  snap = { input, flows, campaignCfg, clickId, unique,
           counts?, sideEffectControls?, payload }      // 只读快照
决策层（新文件 src/lib/flow-decision.ts，零 I/O、零 await）
  plan = planFlowSelection(snap)                         // forced/default/regular、轮换、是否需绑定
  -- 若 plan.binding 需要：采集层调用 DO → bindingResult
  sel  = finalizeFlowSelection(plan, bindingResult?)     // 最终 Flow + reason + diagnostics[]
副作用层（click.ts）
  diagnostics → console.warn；stream 首见写回 / AE 写点保持现状
```

- `hash32` / `pickWeighted` / `pickRandom` / `matchesNormalizedFlow` 迁入 `flow-decision.ts`；`click.ts` 通过 re-export 保持 `flowMatches` 兼容 API（现有测试契约）。
- 决策结果带 `reason` 枚举（`forced | regular:weighted | regular:random | regular:sequential | bound | default | none`），R2 diff 和 R3 预览直接复用。
- ESLint 加一条局部规则：`src/lib/flow-decision.ts` 禁止 import `env`、D1、KV、DO 类型，也禁止使用 `await`、`Date.now`、`Math.random`、`crypto`（`no-restricted-imports` / `no-restricted-syntax`，不加新依赖）。纯度由机器保证，不靠约定。

### 3.3 里程碑

| 里程碑 | 交付物 | 继续 / 调整 / 终止判据 | 假设 |
|---|---|---|---|
| R0-a | 冻结 oracle 加差分测试框架，先对**旧代码**跑绿 | 旧对旧 5,000/5,000 一致，否则说明生成器有问题 | 生成器能覆盖三档轮换、forced/default、绑定、limit_clicks |
| R0-b | `flow-decision.ts` 抽取，`click.ts` 改调用 | 差分 0 diff，全部现有测试绿；出现任何 diff 先停下来定位，不改 oracle | A1 成立 |
| R0-c | 纯度 lint 规则、PR、独立 review | review-gate APPROVED，preflight 收据 | — |

**终止判据**：如果 R0-b 发现绑定逻辑与决策无法在不改语义的前提下拆开（例如绑定结果反过来影响 forced 判定），就停在 R0-a（只保留差分测试），并回到提案重新评估 R1–R3。

## 4. 验收与度量

KPI 只用可测项；仓库没有 `benchmark-targets.md`（F7），延迟一项以"不劣化"为口径，并在 R0-c 实测建立基线。

| KPI | 阈值 | 测试脚本 / 命令 | 测量方法 |
|---|---|---|---|
| 决策等价 | 5,000 条生成用例 0 diff | `npx vitest run src/lib/flow-decision.diff.test.ts`（新增） | 同种子下 oracle 与新实现输出逐字段 `toEqual` |
| 现有行为不回归 | 失败 0 | `npm run test`；`npm run typecheck`；`npm run lint` | 退出码 0 |
| 决策层纯度 | lint 违规 0 | `npx eslint src/lib/flow-decision.ts` | 受限 import/语法规则命中数 |
| 热路径 I/O 不增 | D1/KV/DO 调用次数与基线相同 | `npx vitest run src/routes/click-integrated.test.ts`（新增调用计数断言） | 用 `sqlite-d1` / stub 统计调用次数 |
| 热路径延迟不劣化 | 本地 `select-flow` 阶段 Server-Timing 中位数 ≤ 基线 +1ms | `CLICK_TIMING_LOG=true` 下 `node ops/scripts/dev/latency-probe.mjs`（参数 R0-c 时确认）`[待确认脚本参数]` | 改动前后各 200 次，取中位数 |
| 兼容 API | `flowMatches` 原测试全绿 | `npx vitest run src/routes/click*.test.ts` | 退出码 0 |

远程业务矩阵**不需要**重跑：R0 是零行为变化重构，按 AGENTS.md"mock 与真实远端分别记账"原则，本阶段只记代码测试账。

## 5. 风险与回滚

| 风险 | 级别 | 缓解 | 失败判据 → 回滚 |
|---|---|---|---|
| 闭包内隐式捕获的变量被漏进快照，导致语义漂移 | P1 | 差分 oracle、TS 严格类型（快照显式接口） | 差分 >0 → 停止合并，不改 oracle |
| 与他人在途分支冲突（`click.ts` 已被改动） | P2 | 假设 A1：等合入后再开 worktree | 冲突无法机械解决 → 重新从 main 抽取 |
| 生成器覆盖不足，0 diff 却不代表等价 | P2 | 生成器按分支覆盖统计输出，要求每个 `reason` 都 ≥100 例 | 某 reason <100 → R0-a 不过 |
| 合入后生产路由异常 | P0 | 零行为变化，加上常规发布入口最小核验 | 线上点击 5xx 或路由分布突变 → `git revert` 后走 `node ops/run.mjs deploy prod --yes` |

无 D1 迁移，无新依赖，无新收费服务。

## 6. 评审

- 本计划**尚未**经过独立 reviewer（review-gate）。批准实施前先跑一次只读评审，重点证伪 §1 事实表和 §3 终止判据。
- 自评 rubric（1–5）：取证 5｜需求澄清 4｜方案对比 4｜验收可测性 4（延迟脚本参数待确认）｜风险回滚 4｜对标 3（R0 是内部重构，对标价值在 R3）。
