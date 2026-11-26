# 实体 ID+名称与 Flow 过滤增强实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在点击日志、转化日志与报表中显示 `名称 (ID)`；把点击时已可用的请求字段全部纳入 Flow Filters，并支持数值比较与文本包含。

**Architecture:** 名称在读取时用 D1 批量补齐，不改 AE 布局与日志契约；过滤目录、校验、运行时、UI 共用 `shared/flow-filters.ts`，请求字段由 `requestFilterValues` 注入点击决策输入。

**Tech Stack:** TypeScript, Hono, Cloudflare Workers, D1, React, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-25-entity-labels-and-flow-filters-design.md`

## Global Constraints

- 显示格式固定 `Name (ID)`；名称缺失显示 `#ID`；空 ID 显示 `—`。
- 搜索、筛选、排序、URL 参数仍使用 ID；不得把显示文本写回查询条件。
- 名称查询按页/按报表结果去重，每实体最多一次 `IN` 查询（单批 ≤200）。
- 过滤字段只包含点击决策时已可用的字段；决策后产生的 Flow/Offer/Landing 最终值不得进入目录。
- 旧 Flow Filter v2 配置必须继续解析；新增运算符/字段不得改变旧行语义。
- 数值字段缺值 → `unavailable`（跳过该 Flow），不得当作 0 或空串。
- 不新增依赖；不改 D1 schema；不改报表分组/排序契约。

## Review Focus

1. 名称补齐导致 N+1 或 200 行日志明显变慢。
2. 显示 `Name (ID)` 后，搜索/筛选/排序误用显示文本而不是 ID。
3. 数值过滤把缺失字段当 0，导致机器人规则误命中/误跳过。
4. 旧 v2 过滤器在新增 `match` 枚举后解析失败。
5. 决策后字段（Offer/Flow 最终值）被误加入过滤目录。
6. 报表 CSV 与界面显示格式不一致。

---

## Part A：实体 ID+名称

### Task A1: 标签格式 helper

**Files:**
- Create: `web/src/lib/entity-label.ts`
- Test: `web/src/lib/entity-label.test.ts`

**Interfaces:**
- Produces: `entityLabel(name: string | null | undefined, id: string | null | undefined): string`
  - 有 id 有 name → `${name} (${id})`
  - 有 id 无 name → `#${id}`
  - 无 id → `—`

- [ ] **Step 1: 写失败测试**

```ts
it("combines name and id", () => {
  expect(entityLabel("Offer A", "12")).toBe("Offer A (12)");
  expect(entityLabel("", "12")).toBe("#12");
  expect(entityLabel(undefined, "12")).toBe("#12");
  expect(entityLabel("Offer A", "")).toBe("—");
});
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run web/src/lib/entity-label.test.ts`
- [ ] **Step 3: 实现纯函数**
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: 提交**：`feat(ui): add entity name and id label helper`

### Task A2: D1 批量名称加载

**Files:**
- Create: `src/lib/entity-labels.ts`
- Test: `src/lib/entity-labels.test.ts`

**Interfaces:**
- Produces:
  - `type EntityLabelTable = "campaigns" | "offers" | "flows" | "landings" | "sources" | "networks" | "groups"`
  - `loadEntityLabels(db: D1Database, refs: Partial<Record<EntityLabelTable, Iterable<string>>>): Promise<Partial<Record<EntityLabelTable, Record<string, string>>>>`
- 规则：白名单表名；空集合跳过；去重；单批 ≤200；`SELECT id, name FROM <table> WHERE id IN (...)`；不按 `archived_at` 过滤；空名称不写入。

- [ ] **Step 1: 写失败测试**（两个实体各一次查询；空集合零查询；未知表类型编译期拒绝；归档实体仍返回名称）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: 提交**：`feat(api): load entity labels in batches`

### Task A3: 点击日志返回标签

**Files:**
- Modify: `src/routes/clicks.ts`
- Modify: `src/lib/clicks.ts`（`ClickDetailRow` 增加 `labels`）
- Test: `src/routes/clicks.test.ts`

**Interfaces:**
- Produces: 每行新增 `labels?: { campaign?: string; offer?: string; flow?: string; landing?: string; source?: string }`；值只含名称。

- [ ] **Step 1: 写失败测试**（mock D1 断言每实体一次查询；响应行含 labels；空 ID 不产生查询）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**（在 `mapClickRows` 后收集 ID 并调用 `loadEntityLabels`）
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: 提交**：`feat(clicks): attach entity labels to click rows`

### Task A4: 转化日志返回标签

**Files:**
- Modify: `src/routes/conversions.ts`
- Modify: `src/lib/conversion-log.ts`
- Test: `src/routes/conversions.test.ts`

**Interfaces:**
- Produces: 转化行新增 `labels?: { campaign?: string; offer?: string; flow?: string; landing?: string; source?: string }`。

- [ ] Step 1-5 同 A3 的 TDD 节奏；提交：`feat(conversions): attach entity labels to conversion rows`

### Task A5: 报表返回维度标签

**Files:**
- Modify: `src/routes/report.ts`
- Test: `src/routes/report.test.ts`

**Interfaces:**
- Produces: 响应新增 `labels: Partial<Record<"campaignId"|"offerId"|"flowId"|"landingId"|"sourceId", Record<string,string>>>`；仅对本次 `dims` 中出现的实体维度返回。

- [ ] Step 1: 写失败测试（dims=campaignId,offerId 时返回两组标签；未选维度不查询）
- [ ] Step 2-4: TDD
- [ ] Step 5: 提交：`feat(reports): return entity labels for dimension values`

### Task A6: 前端渲染与 CSV

**Files:**
- Modify: `web/src/pages/ClickLog.tsx`
- Modify: `web/src/pages/ConversionLog.tsx`
- Modify: `web/src/pages/CreateReport.tsx`
- Modify: `web/src/components/ReportGrid.tsx`
- Modify: `web/src/lib/clicks.ts`, `web/src/lib/conversions.ts`
- Test: `e2e/click-log.spec.ts`, `e2e/conversion-log.spec.ts`, `e2e/report-labels.spec.ts`

**Interfaces:**
- Consumes: `entityLabel`（A1）与 API `labels`（A3–A5）。
- Produces: campaign/offer/flow/landing/source 列显示 `名称 (ID)`；报表实体维度单元格与 CSV 同格式；筛选/排序仍传 ID。

- [ ] **Step 1: 写失败 E2E**（mock 响应带 labels，断言单元格文本 `Offer A (12)`；搜索框仍以 ID 过滤）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现列渲染与 CSV**
- [ ] **Step 4: 运行**：`npx playwright test e2e/click-log.spec.ts e2e/conversion-log.spec.ts e2e/report-labels.spec.ts`
- [ ] **Step 5: 提交**：`feat(ui): show entity names with ids in logs and reports`

---

## Part B：Flow 过滤增强

### Task B1: 目录结构与运算符契约

**Files:**
- Modify: `shared/flow-filters.ts`
- Test: `shared/flow-filters.test.ts`

**Interfaces:**
- Produces:
  - `type FilterMatch = "exact" | "contains" | "mask" | "gt" | "gte" | "lt" | "lte" | "neq"`
  - `FlowFilterDefinition.control` 增加 `"number"`
  - `flowFilterRowError`：数值字段只允许 `gt/gte/lt/lte/exact/neq`，每个值必须是有限数；文本字段只允许 `exact/contains/mask`。
- 兼容：旧 `match: exact/contains/mask` 行解析结果不变。

- [ ] **Step 1: 写失败测试**（数值字段接受 `gt` 与小数；中文/空串拒绝；文本字段拒绝 `gt`；旧 v2 行仍解析）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: 提交**：`feat(filters): add numeric operators to flow filter contract`

### Task B2: 请求字段目录

**Files:**
- Modify: `shared/flow-filters.ts`
- Test: `shared/flow-filters.test.ts`

**Interfaces:**
- 新增目录项（dependency `"request"`）：
  - number：`client_tcp_rtt`、`client_quic_rtt`、`edge_delivery_rate`、`asn_number`、`bot_score`、`client_trust_score`
  - text：`as_organization`、`verified_bot_category`、`ja3_hash`、`ja4`、`colo`、`http_protocol`、`tls_version`、`tls_cipher`、`timezone`、`continent`、`postal_code`、`region_code`、`request_priority`、`client_accept_encoding`、`sec_ch_ua`、`sec_ch_ua_platform`、`sec_ch_ua_mobile`
  - boolean：`is_eu_country`
- 分组 `"Network"` / `"Bot"`；`as_organization`、`sec_ch_ua` 默认 `contains`。
- **不加入**：最终 Flow/Offer/Landing、转化指标。

- [ ] **Step 1: 写失败测试**（目录含上述字段；决策后字段不在目录）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: 提交**：`feat(filters): add request-time network and bot fields`

### Task B3: 请求值注入

**Files:**
- Create: `src/lib/request-filter-values.ts`
- Modify: `src/routes/click.ts`（`flowInput.values` 合并）
- Test: `src/lib/request-filter-values.test.ts`

**Interfaces:**
- Produces: `requestFilterValues(context: ClickRequestContext): Record<string, ClickInputValue>`
  - 映射 `clientTcpRtt → client_tcp_rtt`、`clientQuicRtt → client_quic_rtt`、`edgeDeliveryRate → edge_delivery_rate`、`asn → asn_number`（数值）、`score → bot_score`、`clientTrustScore → client_trust_score`、`asOrganization → as_organization`、`verifiedBotCategory → verified_bot_category`、`ja3Hash → ja3_hash`、`ja4 → ja4`、`colo`、`httpProtocol → http_protocol`、`tlsVersion → tls_version`、`tlsCipher → tls_cipher`、`timezone`、`continent`、`postalCode → postal_code`、`regionCode → region_code`、`isEuCountry → is_eu_country`、`requestPriority → request_priority`、`clientAcceptEncoding → client_accept_encoding`、`secChUa → sec_ch_ua`、`secChUaPlatform → sec_ch_ua_platform`、`secChUaMobile → sec_ch_ua_mobile`.
  - 缺失/类型不符 → `{ state: "unavailable", reason: "not_provided" }`。
- 点击决策：`flowInput.values = { ...normalizedInput.values, ...requestFilterValues(requestContext), ...ipReputation }`。

- [ ] **Step 1: 写失败测试**（数字保持 number；缺失 unavailable；空串 unavailable）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现并接线**
- [ ] **Step 4: 运行**：`npx vitest run src/lib/request-filter-values.test.ts src/routes/click.test.ts`
- [ ] **Step 5: 提交**：`feat(filters): feed request context into flow filters`

### Task B4: 运行时数值比较

**Files:**
- Modify: `src/lib/flow-filter-runtime.ts`
- Test: `src/lib/flow-filter-runtime.test.ts`

**Interfaces:**
- Produces: `evaluateRow` 对 `control === "number"` 使用数值比较：
  - `gt/gte/lt/lte/neq/exact`；`values` 按 `valueMode` AND/OR；
  - 非有限数/缺失 → `unavailable`；
  - 文本字段行为不变。

- [ ] **Step 1: 写失败测试**（`edge_delivery_rate < 5000` 命中；缺失 unavailable；`neq`；AND 组合）
- [ ] **Step 2-4: TDD**
- [ ] **Step 5: 提交**：`feat(filters): evaluate numeric flow filter operators`

### Task B5: 编辑器数值运算符 UI

**Files:**
- Modify: `web/src/components/FlowFiltersEditor.tsx`
- Modify: `web/src/lib/flow-filter-form.ts`
- Test: `e2e/flow-filters-v2.spec.ts`（新增用例）

**Interfaces:**
- 数值字段显示运算符 Select（`= ≠ > ≥ < ≤`）与数字输入；文本字段保持 exact/contains/mask；目录分组新增 Network/Bot 自动出现。
- 保存/重载后运算符与数值保持；旧 v2 配置打开不报错。

- [ ] Step 1-5 TDD/e2e；提交：`feat(filters): edit numeric flow filter operators`

### Task B6: 生产验证与文档

**Files:**
- Modify: `docs/inbound-parameters.md` 或新增 `docs/flow-filters-network-fields.md`
- Test: 生产/本地远程探针记录

- [ ] **Step 1: 全量门禁**：`npm run lint && npm run typecheck && npm test`
- [ ] **Step 2: 真实点击**：构造 `edge_delivery_rate` 阈值 Flow，验证命中/不命中与 warning 符合预期；记录命令/输出/退出码。
- [ ] **Step 3: 文档**：字段表、运算符语义、缺失字段三态、机器人组合示例、阈值需自行校准。
- [ ] **Step 4: 提交并推送 PR**。

---

## Part C：Mantine 收口（引用既有路线图）

Mantine 迁移已有路线图 `docs/superpowers/plans/2026-11-25-mantine-completion-roadmap.md`，不在本计划内重复：

- 已完成：M3.1 报表/日志（ClickLog、ConversionLog、ExportedReports、CreateReport、Trends、Dashboard）。
- 未完成：
  - **M3.2a**：Settings 11 页、Maintenance 5 页、Users、Integrations/IntegrationDetail。
  - **M3.2b**：EntityEditor、Login、NotFound。
  - **M3.3**：AppShell/顶栏/导航/主题统一（入口包体约束）。
  - **M3.4**：全站收口、旧表格/样式清理、axe/视觉/性能全绿。
- 每个里程碑开始时按路线图另出可执行计划；不与其他批次混 PR。

## Execution Handoff

- 本计划（Part A/B）与 B1/B2a 可并行或按序执行；Part C 单独跟踪。
- 每个 Task 独立 commit；合并前独立 review APPROVED。
- 实施在独立 worktree；不占用 `fix-572-attribution`。