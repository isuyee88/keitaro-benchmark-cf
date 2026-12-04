# WC8 实施报告 — #622 首票：定向缓存依赖查询三态化

- 分支：`module/w-cache-tristate`
- 源实现 commit：`d648d564`
- 日期：2026-12-05
- 范围：#622 P1 首票，本地最小闭环，不跨 colo / 无全局一致性承诺。

## 一、背景与范围确认

#622 的「定向失效区分空 vs 部分失败」在本次分支上分两层：

1. **live-config 定向失效依赖查询（`affectedCampaignIds` / `invalidateConfigForEntity`）的三态化**
   已在先前提交实现（`AffectedSet = complete | incomplete`，complete 空 → 无读写/无 delete/无 memo 清理，
   incomplete → 保守全局 bump + 稳定原因事件）。现网测试 `src/lib/live-config-cache.test.ts` 的
   `#622 dependency classification: complete-empty / complete non-empty / incomplete` 已全绿。
   本票 **未改动** live-config-cache 既有实现。

2. **`loadDeliverySideEffectControls`（click.ts 依赖）的三态化** —— 本票实际代码改动。

实现前阅读了分支上与 #622 相关的既有证据（`docs/project-optimization-plan-2026-11-29.md` F03）、
`docs/authority-triage-2026-12-03.md`，以及 live-config-cache 的既有三态实现，确认范围未变。

## 二、三态实现（`src/lib/landing-delivery-runtime.ts`）

新增导出类型 `DeliverySideEffectControls`（判别联合）：

```ts
type DeliverySideEffectControls =
  | { status: "empty"; privacy: boolean; cookies: boolean }
  | { status: "ok"; privacy: boolean; cookies: boolean; collectingFlowIds: readonly string[] }
  | { status: "partial"; reason: string };
```

`loadDeliverySideEffectControls` 由「扁平对象 + 失败抛 `RuntimeStorageError`」改为：

- 查询完整且 `collectingFlowIds` 非空 → `{ status: "ok", privacy, cookies, collectingFlowIds }`。
- 查询完整但 `collectingFlowIds` 为空（**真实空**，非失败）→ `{ status: "empty", privacy, cookies }`。
- 任一依赖读不完整：单分支 `success=false`、settings 缺失、flows 非数组、`db.batch` 抛错
  → `{ status: "partial", reason: "authorization-unavailable" }`，并 `console.warn` 稳定原因事件
  `delivery_side_effect_controls_partial`（不含原始错误/参数/token/ID）。

行为保持说明：`empty` 仍携带 `privacy`/`cookies`（来自完整 settings 读），使既有布尔门控
（entry 统一性、cookie 追加）结果与旧扁平对象一致；只有「完成空 vs 部分失败」现在被显式区分。

## 三、调用方改动（`src/routes/click.ts`）

1. **entry 主授权（约 L691）**：`entryDeliveryControls?.status === "partial"` → fail-closed 503。
   entry 是 pre-delivery 副作用（uniqueness/cookie/markFlowSeen）的主授权来源，读不到隐私/收集授权
   即保守拒绝（安全违规 0 次），与「拿不到→回源/D1 权威」一致。此路径下原实现即抛错→503，行为保持。
2. **v2 flow 的 affinity 绑定（`bindingAllowed` / `bindingEnabled`）**：
   - `bindingAllowed` 仅 `status === "ok"` 且 `collectingFlowIds.includes(flow.flowId)` 才 true；
     `empty`/`partial` 均不授权。
   - `bindingEnabled` 增加 `status !== "partial"` 守卫——partial 时保守不绑定（不把已知子集当精准成功），
     不再向上抛 503，改为可观测降级（完整点击但不建浏览器绑定）。
3. **parent 原始上下文捕获（`loadCurrentParentCampaignIds`）**：partial → return null（保守，不捕获
   为精准成功）；empty → continue（无副作用作用域，无动作）；ok → 既有 privacy/collectingFlowIds 检查。

## 四、保守 fallback（对齐 #622 语义）

- 拿到部分结果 → **不视为精准成功**：partial 无 `collectingFlowIds`，杜绝「漏掉经 Flow 引用的 B 类」
  的分支结果被当作完整集使用；记录稳定原因。
- 拿不到 → 保守：entry fail-closed 503；绑定侧不建绑定；parent 侧不捕获。

## 五、测试 / lint / tsc / 格式

新增 `src/lib/landing-delivery-side-effect-controls.test.ts`（7 用例）：
ok / 真实空 / settings 单分支失败 / flows 分支失败 / settings 缺失 / flows 非数组 / batch 抛错。
验证：真实空不触发保守回退（无 warn）；故障分支返回 `{status:"partial", reason}`、无 `collectingFlowIds`、
并记录稳定原因事件（绝不被计为精准成功）。

运行矩阵（本地）：
- `npx vitest run src/lib/landing-delivery-side-effect-controls.test.ts` → 7/7 通过，exit 0。
- `npx vitest run src/lib/landing-delivery-runtime.test.ts src/lib/live-config-cache.test.ts src/lib/tiered-cache.test.ts` → 133/133 通过。
- `npx vitest run src/routes/click.test.ts src/routes/click-delivery.test.ts src/routes/click-filters.test.ts` → 200/200 通过。
- `npx vitest run src/routes/click-capture.test.ts src/routes/click-execution.test.ts src/routes/click-integrated.test.ts` → 50/50 通过。
- `npx eslint .` → **0 error**（302 warnings 均为 `web/src/pages` 既有基线，未触改文件）。
  `npx eslint`（仅改动/新增 3 文件）→ 0 error。
- `npx tsc --noEmit` → 0。
- `npx prettier --write`（改动 3 文件）→ exit 0。

## 六、行为不变证据

- 普通配置（查询完整、有 collecting flows）→ `ok`，各处布尔门控结果与旧扁平对象逐位一致；
  binding / cookie / uniqueness 行为不变。
- 完整空集合 → `empty` 只改变「是否触发绑定/保守回退」的判定，不改变 privacy/cookies 布尔值；
  parent 捕获语义与原「空 collectingFlowIds 不命中 includes」一致。
- 未改动 `migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts`。
- live-config 定向失效既有 #622 三态测试保持全绿（无回归）。

## 七、concern / 备注

- 下游 affinity 绑定在 partial 时从「抛错→503」改为「保守不绑定、完成点击」，是有意的保守降级，
  属 #622「部分失败走可观测保守 fallback」的语义目标；非普通配置路径。
- 本分支尚未含 `src/infra/db|cache`（AGENTS.md 2026-12-04 新增的单一入口约束），
  因本分支基于 origin/main 1c0ee87b，仓库仍无 `src/infra/`；未引入不存在的目录。
- entry 的 partial 仍 503（主授权 fail-closed），未改为宽放——守住安全红线。