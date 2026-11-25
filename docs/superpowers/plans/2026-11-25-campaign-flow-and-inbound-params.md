# Campaign 入站参数与共享 Flow 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 打通 `T1…T10 → Sub ID 1…10` 与成本的记录/展示链路，并把 Flow 改为可被任意 Campaign 引用的共享对象（保存即全量生效）。

**Architecture:** B1 只改管理端 UI、默认值与读模型，不改点击热路径；B2a 新增 `campaign_flows` 关联表，运行时快照按 Campaign JOIN 关联行，用现有 `flow_campaign_publications` 队列 fan-out 到全部引用 Campaign。B2b（Flows 一级页、Attach UI、全功能弹层）与 B3（AE v7）依赖 B2a 接口，另出计划。

**Tech Stack:** TypeScript, Hono, Cloudflare Workers, D1 (SQLite), Durable Objects, KV, React, Vitest, Miniflare.

**Spec:** `docs/superpowers/specs/2026-11-25-campaign-flow-and-inbound-params-design.md`

## Global Constraints

- Sub ID 槽位固定 10 个（`sub_id_1..sub_id_10`）；不扩到 30。
- `campaigns.inbound_parameters` 存储格式不变：`{"sub_id_1":["t1"],…}`。
- 新建 Campaign 默认 `cost_auto=1`；存量行不迁移。
- 点击日志默认仍为 20 列：移除 `networkId`、`connection` 两个恒为 `—` 的占位，加入 `subId1`、`cost`。
- Flow 是共享对象；`weight/position/is_default/state/collect_clicks` 属于 `campaign_flows` 关联行，不是 Flow 行。
- 保存共享 Flow 后，所有引用 Campaign 的下一次点击使用新逻辑。
- 点击热路径不得新增同步 RPC；D1 迁移 expand-only；不删除 `flows.campaign_id`。
- 写文件 UTF-8 无 BOM；admin 端文案走现有 i18n 模式。
- 禁止裸 `wrangler deploy`；发布走 `node ops/run.mjs deploy prod --yes`。

## Review Focus

1. 共享 Flow 保存只更新了一个 Campaign 的快照，其余引用仍跑旧逻辑。
2. per-campaign 的 weight/state 修改泄漏到其他 Campaign。
3. 迁移回填后旧 Flow 的路由决策与迁移前不一致。
4. Attach/Detach 后 KV 快照未失效，点击继续使用旧引用集合。
5. 归档仍被引用的 Flow 导致多个 Campaign 静默掉量。
6. `Map T1…T10` 覆盖了用户已配置的映射。
7. 点击日志列迁移重置了用户已保存的列顺序。

---

## Part A：B1 入站参数与成本（可独立发布）

### Task A1: Sub ID 预设转换器

**Files:**
- Modify: `web/src/lib/inbound-parameters-form.ts`
- Test: `web/src/lib/inbound-parameters-form.test.ts`

**Interfaces:**
- Produces: `applySubIdPreset(source: string): { ok: true; value: string; added: number } | { ok: false; reason: "invalid_inbound_aliases" }`
- 规则：解析现有 JSON；仅当某 `sub_id_N` 缺失或别名为空时写入 `tN`；已有非空别名保留；输出稳定排序 JSON。

- [ ] **Step 1: 写失败测试**

```ts
it("maps empty sub id slots to t1..t10 without touching custom mappings", () => {
  const result = applySubIdPreset('{"sub_id_1":["zone"]}');
  expect(result.ok).toBe(true);
  const aliases = result.ok ? JSON.parse(result.value) : {};
  expect(aliases.sub_id_1).toEqual(["zone"]);
  expect(aliases.sub_id_10).toEqual(["t10"]);
  expect(result.ok && result.added).toBe(9);
});

it("rejects invalid stored JSON", () => {
  expect(applySubIdPreset("{")).toEqual({ ok: false, reason: "invalid_inbound_aliases" });
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `npx vitest run web/src/lib/inbound-parameters-form.test.ts`
Expected: FAIL，`applySubIdPreset is not a function`。

- [ ] **Step 3: 实现**

复用 `readInboundAliasText`；空别名视为未配置。返回 `JSON.stringify` 的对象，键按 `INBOUND_PARAMETER_KEYS` 顺序。

- [ ] **Step 4: 运行并确认通过**

Run: `npx vitest run web/src/lib/inbound-parameters-form.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add web/src/lib/inbound-parameters-form.ts web/src/lib/inbound-parameters-form.test.ts
git commit -m "feat(campaign): add T1-T10 sub id preset helper"
```

### Task A2: Campaign Parameters 预设按钮

**Files:**
- Modify: `web/src/components/InboundParametersEditor.tsx`
- Modify: `web/src/pages/EntityEditor.tsx`（`InboundParametersEditor` 调用处，约 `:1740`）
- Test: `e2e/campaign-inbound-params.spec.ts`（新建）

**Interfaces:**
- Consumes: `applySubIdPreset`（Task A1）。
- Produces: `InboundParametersEditor` 新 prop `subIdPreset?: boolean`；为 `true` 时渲染 “Map T1…T10”。

- [ ] **Step 1: 写失败 E2E**

在现有 Campaign 编辑器 fixture 上：打开 Parameters → 点击 `Map T1…T10` → 断言出现 10 行 `Sub ID N`，`Sub ID 1` 的入站名为 `t1`；保存后重新打开仍存在。

Run: `npx playwright test e2e/campaign-inbound-params.spec.ts`
Expected: FAIL（按钮不存在）。

- [ ] **Step 2: 实现按钮**

`subIdPreset` 为真时，在标题下渲染按钮；点击 `window.confirm("Map T1…T10 to Sub IDs 1–10? Existing mappings are kept.")` 后调用 `applySubIdPreset(draft.source)`；成功则 `commit(parsed.rows)`，失败保持原草稿并显示现有错误。

- [ ] **Step 3: 仅 Campaign 传入**

`EntityEditor` 中 `subIdPreset={name === "campaigns"}`；Source 不传（默认 false）。

- [ ] **Step 4: 运行 E2E**

Run: `npx playwright test e2e/campaign-inbound-params.spec.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add web/src/components/InboundParametersEditor.tsx web/src/pages/EntityEditor.tsx e2e/campaign-inbound-params.spec.ts
git commit -m "feat(campaign): offer T1-T10 inbound mapping preset"
```

### Task A3: Cost AUTO 默认开启并迁到 Parameters

**Files:**
- Modify: `web/src/lib/entities.ts`（campaigns 字段 `cost_auto` 与 `TAB_FIELDS.campaigns`）
- Modify: `src/lib/entities.ts`（campaign schema `cost_auto`）
- Test: `src/routes/admin.test.ts`（或现有 campaign 创建测试）

**Interfaces:**
- Produces: `POST /api/admin/campaigns` 缺少 `cost_auto` 时落库为 `1`；显式 `0` 仍保存 `0`；web 新建表单默认 `1`；`cost_auto` 出现在 Parameters tab。

- [ ] **Step 1: 写失败测试**

```ts
it("defaults cost_auto to on for new campaigns", async () => {
  const res = await adminRequest("/api/admin/campaigns", { method: "POST", body: JSON.stringify({ name: "c" }) }, env);
  expect(res.status).toBe(201);
  expect((await res.json()).row.cost_auto).toBe(1);
});
it("keeps an explicit off value on update", ...); // 现有更新用例补显式 0 断言
```

- [ ] **Step 2: 运行并确认失败**

Run: `npx vitest run src/routes/admin.test.ts`
Expected: FAIL，`cost_auto` 为 0。

- [ ] **Step 3: 实现**

服务端 campaign schema 的 `cost_auto` 改为仓库已有的 `bool01On`（默认 1）；web campaign 字段 `defaultValue: 1`；把 `"cost_auto"` 从 `TAB_FIELDS.campaigns.General` 移到 `Parameters`，保持字段一次出现。

- [ ] **Step 4: 运行**

Run: `npx vitest run src/routes/admin.test.ts web/src/lib/entities.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/lib/entities.ts web/src/lib/entities.ts src/routes/admin.test.ts web/src/lib/entities.test.ts
git commit -m "feat(campaign): default cost auto on for new campaigns"
```

### Task A4: 点击日志默认列与 v3 迁移

**Files:**
- Modify: `web/src/lib/clicks.ts`
- Test: `web/src/lib/clicks.test.ts`, `web/src/lib/log-columns.test.ts`

**Interfaces:**
- Produces: `DEFAULT_CLICK_COLUMNS` 仍为 20 项，含 `subId1`、`cost`，不含 `networkId`、`connection`；`COLUMNS_STORAGE_KEY = "clicklog.columns.v3"`；`loadVisibleColumns()` 读取 v3；若只有 v2 则保留 v2 列并追加缺失的 `subId1`、`cost`，写回 v3。

- [ ] **Step 1: 写失败测试**

```ts
it("keeps twenty default columns and includes sub id 1 and cost", () => {
  expect(DEFAULT_CLICK_COLUMNS).toHaveLength(20);
  expect(DEFAULT_CLICK_COLUMNS).toContain("subId1");
  expect(DEFAULT_CLICK_COLUMNS).toContain("cost");
  expect(DEFAULT_CLICK_COLUMNS).not.toContain("networkId");
  expect(DEFAULT_CLICK_COLUMNS).not.toContain("connection");
});
it("migrates v2 columns additively", () => {
  localStorage.setItem("clicklog.columns.v2", JSON.stringify(["clickId", "ts"]));
  expect(loadVisibleColumns()).toEqual(["clickId", "ts", "subId1", "cost"]);
  expect(localStorage.getItem("clicklog.columns.v3")).toBeTruthy();
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `npx vitest run web/src/lib/clicks.test.ts web/src/lib/log-columns.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

替换两个占位列；实现 v2→v3 读取与写回；`saveVisibleColumns` 写 v3。保持 `CLICK_SORTABLE_KEYS` 包含 `subId1` 与 `cost`。

- [ ] **Step 4: 运行**

Run: `npx vitest run web/src/lib/clicks.test.ts web/src/lib/log-columns.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add web/src/lib/clicks.ts web/src/lib/clicks.test.ts web/src/lib/log-columns.test.ts
git commit -m "feat(logs): show sub id 1 and cost by default"
```

### Task A5: 跟踪链接映射摘要

**Files:**
- Modify: `web/src/lib/source-tracking-params.ts`
- Modify: `web/src/components/CampaignTrackingLink.tsx`
- Modify: `web/src/pages/EntityEditor.tsx`（传入 `inboundParameters`）
- Test: `web/src/lib/source-tracking-params.test.ts`

**Interfaces:**
- Produces: `sourceParamMapping(rows: readonly SourceParamRow[], aliases: unknown): Array<{ name: string; field: string | null }>`；`aliases` 为 `campaigns.inbound_parameters` 对象或 JSON 文本。
- UI：链接下方显示每行 `name → Sub ID N`；`field === null` 时标记 “not mapped”。

- [ ] **Step 1: 写失败测试**

```ts
it("maps a source parameter to the canonical field that aliases it", () => {
  expect(sourceParamMapping([{ name: "t1", value: "{zoneid}" }], { sub_id_1: ["t1"] }))
    .toEqual([{ name: "t1", field: "Sub ID 1" }]);
});
it("marks unmapped parameters", () => {
  expect(sourceParamMapping([{ name: "x" } as never], {})).toEqual([{ name: "x", field: null }]);
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `npx vitest run web/src/lib/source-tracking-params.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现并接线**

纯函数；`CampaignTrackingLink` 新 prop `inboundParameters`，由 `EntityEditor` 传 `form.inbound_parameters`。仅展示，不改变链接。

- [ ] **Step 4: 运行**

Run: `npx vitest run web/src/lib/source-tracking-params.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add web/src/lib/source-tracking-params.ts web/src/components/CampaignTrackingLink.tsx web/src/pages/EntityEditor.tsx web/src/lib/source-tracking-params.test.ts
git commit -m "feat(campaign): show source parameter to sub id mapping"
```

### Task A6: B1 全量验证与生产探针

**Files:**
- Create: `docs/inbound-parameters.md`
- Modify: `docs/superpowers/specs/2026-11-25-campaign-flow-and-inbound-params-design.md`（记录实施结果）

- [ ] **Step 1: 跑全量门禁**

Run: `npm run lint && npm run typecheck && npm test`
Expected: exit 0。

- [ ] **Step 2: 生产探针**

对已配置 `t1..t10` 的 Campaign 发一次真实点击，随后查询 AE：
`blob20.subIds` 十项等于 T1…T10、`double2` 等于传入成本；点击日志默认列可见 Sub ID 1 与 Cost。记录命令、输出与退出码。

- [ ] **Step 3: 文档与提交**

在 `docs/inbound-parameters.md` 写明映射规则、Cost AUTO 语义、默认列；提交并推送 PR。

```bash
git add docs/inbound-parameters.md docs/superpowers/specs/2026-11-25-campaign-flow-and-inbound-params-design.md
git commit -m "docs(campaign): document inbound mapping and cost auto"
```

---

## Part B：B2a 共享 Flow 数据与运行时（独立可发布）

> B2b（Flows 一级页 / Attach UI / 全功能弹层）与 B3（AE v7）不在本计划内；B2b 依赖本部分的 API 接口，B3 需先完成 AE v7 设计评审。

### Task B1: `campaign_flows` 迁移与触发器

**Files:**
- Create: `migrations/0063_campaign_flows.sql`
- Create: `src/lib/campaign-flows.ts`（本任务只放 `backfillCampaignFlows`）
- Modify: `src/lib/testing/sqlite-d1.ts`（`MIGRATIONS` 追加 `"0063_campaign_flows.sql"`）
- Test: `src/lib/campaign-flows-migration.test.ts`

**Interfaces:**
- Produces: 表 `campaign_flows(campaign_id, flow_id, weight, position, is_default, state, collect_clicks, created_at, updated_at)`；唯一索引 `(campaign_id, flow_id)`；部分唯一索引保证每 Campaign 至多一个 `is_default=1` 与一个 `is_default=2`；索引 `(flow_id)`。
- Produces: `backfillCampaignFlows(db: D1Database): Promise<number>`（幂等，供迁移后补写与测试复用）。
- 触发器：`campaign_flows` 增删改 → 入队该 Campaign；`flows` 的 insert/revision/delete 与三张子表增删改 → 入队所有引用 Campaign。

- [ ] **Step 1: 写失败测试**

在完整迁移后的 SQLite 上：插入 campaign 1/2 与 flow 10（legacy `campaign_id=1`）；执行迁移内同款回填 SQL（由 `backfillCampaignFlows` 导出）；断言关联 1 条、字段与 flow 行一致；再插入第二条共享 Flow 并 attach 到 1/2，断言两个 Campaign 的 Default 唯一索引冲突被拒绝。

- [ ] **Step 2: 运行并确认失败**

Run: `npx vitest run src/lib/campaign-flows-migration.test.ts`
Expected: FAIL，表不存在。

- [ ] **Step 3: 写迁移**

顺序：创建表与普通索引 → 回填（幂等 `INSERT ... ON CONFLICT DO NOTHING`）→ 用窗口函数把同 Campaign 重复 Default/Forced 降为 0（保留 `updated_at` 最新）→ 创建部分唯一索引 → 创建触发器。`flows.campaign_id` 不删除。

- [ ] **Step 4: 运行**

Run: `npx vitest run src/lib/campaign-flows-migration.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add migrations/0063_campaign_flows.sql src/lib/testing/sqlite-d1.ts src/lib/campaign-flows-migration.test.ts
git commit -m "feat(flows): add campaign_flows associations and publication triggers"
```

### Task B2: 关联读写模块

**Files:**
- Modify: `src/lib/campaign-flows.ts`
- Test: `src/lib/campaign-flows.test.ts`

**Interfaces:**
- Produces:
  - `interface CampaignFlowPatch { weight?: number; position?: number; is_default?: 0 | 1 | 2; state?: "active" | "inactive"; collect_clicks?: 0 | 1 }`
  - `listFlowCampaigns(db, flowId): Promise<string[]>`
  - `countFlowCampaigns(db, flowId): Promise<number>`
  - `listCampaignFlowIds(db, campaignId): Promise<string[]>`
  - `attachFlows(db, flowId, campaignIds): Promise<{ attached: number; skipped: number }>`
  - `detachFlow(db, flowId, campaignId): Promise<boolean>`
  - `updateCampaignFlow(db, flowId, campaignId, patch: CampaignFlowPatch): Promise<boolean>`
- 校验：Campaign 必须存在且未归档；Flow 必须存在且未归档；`is_default` 仅 0/1/2；`state` 仅 active/inactive；唯一索引冲突映射为 `{ conflict: "default" | "forced" }`。

- [ ] **Step 1: 写失败测试**（每个函数至少一个用例；attach 重复幂等、Default 冲突、detach 不存在返回 false）
- [ ] **Step 2: 运行确认失败**：`npx vitest run src/lib/campaign-flows.test.ts`
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: 提交**：`feat(flows): add campaign flow association helpers`

### Task B3: 运行时快照 JOIN 与双读

**Files:**
- Modify: `src/lib/flow-config.ts`（`writeCampaignFlowSnapshot`）
- Modify: `src/lib/live-config-cache.ts`（`affectedCampaignIds` 的 flows/offers/landings 分支）
- Test: `src/lib/flow-config.test.ts`、`src/lib/flow-publication.test.ts`、`src/lib/live-config-cache.test.ts`

**Interfaces:**
- Consumes: `campaign_flows` 表。
- Produces: 快照主查询为 `flows f LEFT JOIN campaign_flows cf ON cf.flow_id=f.id AND cf.campaign_id=?`；关联存在时 `weight/position/is_default/state/collect_clicks` 取 `cf`，否则回退 `f`（兼容回填前/旧测试）；生效状态 = `f.state='active' AND cf.state='active'`。
- `affectedCampaignIds` 对 flows/offers/landings 同时查 `campaign_flows` 与 legacy `flows.campaign_id` 并集。

- [ ] **Step 1: 写失败测试**

```ts
it("publishes association overrides into each campaign snapshot", async () => {
  // flow 10 关联 campaign 1 (weight 10) 与 campaign 2 (weight 90)
  await syncCampaignFlows(kv, db, "1");
  await syncCampaignFlows(kv, db, "2");
  expect(snapshot(kv, "1").flows[0].weight).toBe(10);
  expect(snapshot(kv, "2").flows[0].weight).toBe(90);
});
it("keeps legacy flows without associations routable", ...);
```

- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 改查询与 `toFlowConfig` 字段来源**
- [ ] **Step 4: 运行相关测试**

Run: `npx vitest run src/lib/flow-config.test.ts src/lib/flow-publication.test.ts src/lib/live-config-cache.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**：`feat(flows): resolve campaign flow snapshots from associations`

### Task B4: Flow 保存与归档改造

**Files:**
- Modify: `src/lib/flow-drafts.ts`（`writeFlow`）
- Modify: `src/routes/admin.ts`（flows DELETE 归档保护）
- Test: `src/lib/flow-drafts.test.ts`、`src/routes/admin.test.ts`

**Interfaces:**
- Produces:
  - 创建/更新 Flow 不要求 `campaign_id`；删除 `active independent Flows require a Campaign` 限制。
  - 创建时若 body 仍带 legacy `campaign_id`，在插入 Flow 后调用 `attachFlows` 补一条关联（幂等），避免 B2a 先于 B2b 上线时新 Flow 只有旧列没有关联。
  - 保存后对 `listFlowCampaigns(flowId)` 的每个 Campaign 调用 `syncCampaignFlows`；无关联但有 legacy `campaign_id` 时保持旧路径。
  - `sourceChanged` 的 `prepareSourceCampaignRoutes` 对每个关联 Campaign 执行；任一失败则整个保存失败（保持现有原子语义）。
  - 归档被引用的 Flow → 409 `{ referencedBy: string[] }`；无引用才允许。

- [ ] **Step 1: 写失败测试**（共享 Flow 保存后两个 Campaign 都快照更新；归档被引用 409；无关联创建成功）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行**：`npx vitest run src/lib/flow-drafts.test.ts src/routes/admin.test.ts`
- [ ] **Step 5: 提交**：`feat(flows): save shared flows across all referencing campaigns`

### Task B5: Attach / Detach / Association API

**Files:**
- Modify: `src/routes/flow-favourites.ts`（已挂载在 `/api/admin/flows`）
- Test: `src/routes/flow-attachments.test.ts`

**Interfaces:**
- Produces:
  - `POST /api/admin/flows/:id/attach` body `{ campaign_ids: string[] }` → `201 { ok, attached, skipped }`
  - `DELETE /api/admin/flows/:id/attach/:campaignId` → `204` / `404`
  - `PATCH /api/admin/flows/:id/attach/:campaignId` body 关联字段子集 → `200 { ok, row }`
  - `GET /api/admin/flows/:id/attach` → `{ ok, campaigns: string[] }`
  - 所有写操作触发 `syncCampaignFlows`（失败记录 warn，返回成功但由队列修复）。

- [ ] **Step 1: 写失败测试**（attach 幂等、Default 冲突 409、detach 后快照更新、无效 campaign 400）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行**：`npx vitest run src/routes/flow-attachments.test.ts`
- [ ] **Step 5: 提交**：`feat(flows): add campaign attachment API`

### Task B6: Flow 列表按 Campaign 关联过滤 + 引用计数

**Files:**
- Modify: `src/routes/admin.ts`（flows GET 分支）
- Modify: `src/lib/entities.ts`（如需专用 query builder，新增 `listFlowsForCampaign`）
- Test: `src/routes/admin.test.ts`

**Interfaces:**
- Produces: `GET /api/admin/flows?campaign_id=X` 返回 X 的关联 Flow（含关联字段覆盖）；列表行新增 `campaign_count`（引用 Campaign 数）；`favourite` 过滤保持不变。

- [ ] **Step 1: 写失败测试**（共享 Flow 同时出现在两个 Campaign 的列表；`campaign_count=2`）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**（flows 分支专用 SQL：`FROM campaign_flows cf JOIN flows f ON f.id=cf.flow_id`，用关联字段覆盖排序/过滤）
- [ ] **Step 4: 运行**：`npx vitest run src/routes/admin.test.ts`
- [ ] **Step 5: 提交**：`feat(flows): filter flow lists by campaign associations`

### Task B7: 迁移报告与回滚 runbook

**Files:**
- Create: `ops/scripts/dev/campaign-flows-migration-report.mjs`
- Create: `docs/runbook/campaign-flows-migration.md`

**Interfaces:**
- 报告（只读）：legacy flows 无关联数、关联总数、重复 Default/Forced 数（应为 0）、每 Campaign 关联数 Top N。
- Runbook：发布顺序、迁移后核验、回滚到 `campaign_id` 路径的步骤、共享新建 Flow 的处置。

- [ ] **Step 1: 写脚本**（复用 ops 现有 D1 查询/输出模式）
- [ ] **Step 2: 本地/远程只读运行并记录输出**
- [ ] **Step 3: 写 runbook**
- [ ] **Step 4: 提交**：`docs(flows): add campaign flow migration runbook`

### Task B8: B2a 全量验证

- [ ] **Step 1: 全量门禁**：`npm run lint && npm run typecheck && npm test` → exit 0。
- [ ] **Step 2: 两 Campaign 共享验证**：本地 fixture 建 Flow + attach C1/C2；保存 Flow 后两侧快照一致；只改 C1 weight 后 C2 不变。
- [ ] **Step 3: parity**：迁移前后同一组 fixture 的点击决策（flowId/offerId/landingId/状态码）逐项一致。
- [ ] **Step 4: 记录证据并提交**。

---

## Part C：后续计划门槛

- **B2b（Flows 一级页 / Attach UI / 全功能弹层）**：在 B2a 的 `campaign-flows` API 与列表契约稳定后另出计划；不得在本计划内实现 UI。
- **B3（AE v7 / 报表 Sub ID 6–10）**：必须先完成槽位取舍设计评审（是否牺牲 referrer 筛选、是否第二数据集），再出计划与迁移。

## Execution Handoff

- B1 与 B2a 可分别发布；B2a 合并前必须完成迁移 parity 与回滚演练。
- 每个 Task 独立 commit；合并前过独立 review（APPROVED）。
- 实施在独立 worktree 进行，不占用当前 `fix-572-attribution` 工作树。