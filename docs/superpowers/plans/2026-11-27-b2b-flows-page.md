# B2b：Flows 一级页 / Attach·Detach UI / 全功能弹层 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让共享 Flow 在管理端真正可用：侧边栏 Flows 一级入口 + 全局列表（不要求 Campaign、显示 Used by N campaigns、归档引用保护）、Campaign 编辑器右栏的 Attach/Detach 与关联行内编辑、从 Campaign 打开共享 Flow 的全功能弹层，并修掉 B2a 遗留的客户端「镜像列枚举」缺陷。

**Architecture:** 服务端关联读写（`src/routes/flow-favourites.ts` 的 attach/patch/delete）与列表关联过滤（`flowVisibleForCampaignSql`）已在 B2a 完成且复用了唯一权威规则；本批只补两件事——① 列表行补一个**服务端派生**的 `campaign_ids`（由 `flowCampaignLinkSql()` 产出，与点击热路径同一份 SQL 文本），客户端从此不再用 `flows.campaign_id` 推断归属；② 前端页面与交互。

**Tech Stack:** TypeScript, Hono, Cloudflare Workers, D1 (SQLite), React, React Router, TanStack Query, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-25-campaign-flow-and-inbound-params-design.md` §6.2.4 / §7 / §8 / §9

**前置计划:** `docs/superpowers/plans/2026-11-25-campaign-flow-and-inbound-params.md` Part C（B2a 已合并 PR #583 → main `3998c50`）。

## Global Constraints

- Flow 是共享对象：一个 Flow 可被任意多个 Campaign 引用；`weight/position/is_default/state/collect_clicks` 属于 `campaign_flows` 关联行，**不是** Flow 行。
- 归属**唯一权威**是 `campaign_flows` 关联；`flows.campaign_id` 是派生镜像，只服务回滚读路径与「全局无关联」兜底。任何新增读取器禁止用镜像列枚举归属。
- 归属枚举必须复用 `src/lib/flow-visibility.ts` 的 `flowCampaignLinkSql()`，禁止自己拼 UNION。
- 不改点击热路径；不改 D1 schema（0063 之后不再新增迁移）；不改 KV 快照格式。
- 不新增依赖。管理端文案沿用现有 i18n 兜底模式（`t(key, {defaultValue})`）。
- 归档被引用的 Flow 仍是 409 `{referencedBy}`（B2a 已实现），本批只把它展示到 UI。
- 写文件 UTF-8 无 BOM；禁止裸 `wrangler deploy`；发布走 `node ops/run.mjs deploy prod --yes`。

## Review Focus

1. 仍有客户端读取器用 `flows.campaign_id` 推断「某 Campaign 有哪些 Flow」——共享 Flow 会漏显示。
2. `campaign_ids` 派生字段与 `campaign_count` 口径不一致（归档 Campaign 是否计入）。
3. Attach 后点击仍按旧快照路由（未对该 Campaign 触发 `syncCampaignFlows`）。
4. Detach 后镜像列未重算，Campaign 仍通过镜像吃到该 Flow。
5. 从 Campaign 打开的全功能弹层保存后回不到该 Campaign（导航到 `/flows`）。
6. 无 Campaign 新建 Flow 时表单仍强制 `campaign_id`。
7. 归档被引用 Flow 时 UI 只报「失败」，未列出引用 Campaign。

---

## Part A：修掉客户端镜像枚举（B2a 遗留缺陷）

> 与 PR #583 正文同一缺陷类别：写路径已改为关联权威，读路径仍在用镜像列。三处站点都只在共享 Flow（被 ≥2 个 Campaign 引用且镜像指向其中一个）时显形，上生产就会表现为「Flow 在别的 Campaign 下不见了」。

### Task A1: 服务端派生 `campaign_ids`

**Files:**
- Modify: `src/lib/flow-visibility.ts`（无改动时跳过——`flowCampaignLinkSql()` 已是权威文本）
- Modify: `src/lib/entities.ts`（`readFlowCampaignCounts` → 基于 `flowCampaignLinkSql()` 一次查询同时产出计数与 id 列表）
- Modify: `src/routes/admin.ts:243-250`（flows 列表注入 `campaign_ids`）
- Test: `src/routes/admin.test.ts`（扩展现有「共享 Flow：列表按 campaign_id 关联过滤 + campaign_count」用例）

**Interfaces:**
- Produces: `readFlowCampaignLinks(db, rows): Promise<Map<string, string[]>>` —— key 为 flow id，value 为**未归档** Campaign id 升序数组（含 legacy 镜像兜底分支）。
- Produces: flows 列表响应每行多一个 `campaign_ids: string[]`；`campaign_count` 改为 `campaign_ids.length`，两者口径必须一致。
- 绑定参数：每块 ≤99（沿用现有 CHUNK）。

- [ ] **Step 1: 写失败测试**

在 `src/routes/admin.test.ts` 现有 describe 内追加断言：

```ts
const byId = Object.fromEntries(all.rows.map((r: any) => [String(r.id), r.campaign_ids]));
expect(byId).toEqual({ "10": ["1", "2"], "11": ["1"], "12": ["2"] });
expect(all.rows.every((r: any) => r.campaign_count === r.campaign_ids.length)).toBe(true);
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run src/routes/admin.test.ts -t "共享 Flow"`
- [ ] **Step 3: 实现**

`src/lib/entities.ts`：

```ts
export async function readFlowCampaignLinks(
  db: D1Database,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, string[]>> {
  const ids = Array.from(new Set(rows.map((row) => String(row.id ?? "").trim()).filter(Boolean)));
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const CHUNK = 99;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const chunk = ids.slice(offset, offset + CHUNK);
    const sql = `SELECT link.flow_id AS flow_id, link.campaign_id AS campaign_id
      FROM (${flowCampaignLinkSql()}) link
      JOIN campaigns c ON CAST(c.id AS TEXT) = link.campaign_id AND c.archived_at IS NULL
      WHERE link.flow_id IN (${chunk.map(() => "?").join(",")})`;
    const res = await db.prepare(sql).bind(...chunk).all<{ flow_id: unknown; campaign_id: unknown }>();
    for (const row of res.results ?? []) {
      const key = String(row.flow_id).trim();
      const list = out.get(key) ?? [];
      const campaignId = String(row.campaign_id);
      if (!list.includes(campaignId)) list.push(campaignId);
      out.set(key, list);
    }
  }
  for (const list of out.values()) list.sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  return out;
}
```

`readFlowCampaignCounts` 改为从同一结果派生（删除原 UNION SQL，避免两份口径）：

```ts
export async function readFlowCampaignCounts(
  db: D1Database,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, number>> {
  const links = await readFlowCampaignLinks(db, rows);
  return new Map([...links].map(([id, list]) => [id, list.length]));
}
```

`src/routes/admin.ts`：

```ts
if (name === "flows" && payloadRows.length > 0) {
  try {
    const links = await readFlowCampaignLinks(c.env.DB, rows);
    for (const row of payloadRows) {
      const campaignIds = links.get(String(row["id"]).trim()) ?? [];
      row["campaign_ids"] = campaignIds;
      row["campaign_count"] = campaignIds.length;
    }
  } catch {
    /* campaign_ids stays empty and campaign_count 0 when the derived aggregate is unavailable. */
  }
}
```

- [ ] **Step 4: 运行**：`npx vitest run src/routes/admin.test.ts src/lib/entities.test.ts`
- [ ] **Step 5: 提交**：`feat(flows): expose association-derived campaign_ids on the flows list`

### Task A2: 客户端改用 `campaign_ids`

**Files:**
- Modify: `web/src/components/ObjectList.tsx:424-431`
- Modify: `web/src/components/MantineEntityList.tsx:363-370`
- Modify: `web/src/pages/EntityEditor.tsx:1507-1510`
- Test: `e2e/campaigns-page.spec.ts`（现有 flows 列用例改为 mock 共享 Flow）

**Interfaces:**
- Consumes: 列表行的 `campaign_ids: string[]`。
- Produces: 两个列表组件的 `flowCount` 由 `campaign_ids` 展开计数；`EntityEditor` 的 `campaignFlows` 直接取查询结果（服务端已按关联过滤），不再二次过滤。
- 共享 helper（新）：`web/src/lib/flow-membership.ts` → `flowCountByCampaign(flows): Map<string, number>`

- [ ] **Step 1: 写失败测试**

新增 `web/src/lib/flow-membership.test.ts`：

```ts
it("counts a shared Flow under every Campaign, not just its mirror", () => {
  const flows = [
    { id: "10", campaign_id: "1", campaign_ids: ["1", "2"] },
    { id: "11", campaign_id: "1", campaign_ids: ["1"] },
    { id: "12", campaign_id: null, campaign_ids: [] },
  ];
  const map = flowCountByCampaign(flows);
  expect(map.get("1")).toBe(2);
  expect(map.get("2")).toBe(1);
});
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run web/src/lib/flow-membership.test.ts`
- [ ] **Step 3: 实现**

```ts
export function flowCountByCampaign(flows: ReadonlyArray<Record<string, unknown>>): Map<string, number> {
  const map = new Map<string, number>();
  for (const flow of flows) {
    const ids = Array.isArray(flow.campaign_ids) ? flow.campaign_ids : [];
    for (const raw of ids) {
      const campaignId = String(raw ?? "");
      if (!campaignId) continue;
      map.set(campaignId, (map.get(campaignId) ?? 0) + 1);
    }
  }
  return map;
}
```

`ObjectList.tsx`：

```ts
const flowCount = useMemo(() => flowCountByCampaign(flowsQ.data ?? []), [flowsQ.data]);
```

`MantineEntityList.tsx`：同形替换。

`EntityEditor.tsx`：

```ts
// 服务端已按 flowVisibleForCampaignSql 过滤；镜像列只命名其中一个关联，二次过滤会漏掉共享 Flow。
const campaignFlows = flowsQ.data ?? [];
```

- [ ] **Step 4: 运行**：`npx vitest run web/src/lib/flow-membership.test.ts web/src/lib` + `npx tsc -p web/tsconfig.json --noEmit`（按本仓实际 typecheck 命令执行）
- [ ] **Step 5: 提交**：`fix(flows): derive Campaign membership from associations in the client`

---

## Part B：Flows 一级页

### Task B1: 侧边栏入口与路由

**Files:**
- Modify: `web/src/components/AppShell.tsx`（`NAV` 插在 Campaigns 之后）
- Modify: `web/src/components/icons.tsx`（新增 `flows` 图标，24px 线性、1.8 描边）
- Modify: `web/src/router.tsx`（`flows` 加入 `MIGRATED_LISTS`，走 `editorRoutes("flows")` + `listRoute("flows")`）

**Interfaces:**
- Produces: 路由 `/flows`（列表）、`/flows/new`（全局新建）、`/flows/:id`（全局编辑）——三者均已由现有 `listRoute`/`editorRoutes` 生成，只需把 `flows` 移出「未迁移」集合。
- 注意：`MIGRATED_LISTS` 语义是「列表页已换成 Mantine，只剩编辑器路由」；`flows` 本批列表仍是 `ObjectList`（Mantine 迁移属 M3 批次），因此**不加入** `MIGRATED_LISTS`，保持 `listRoute("flows")`。

- [ ] **Step 1: 实现**：`NAV` 追加
```ts
{ kind: "link", label: "Flows", to: "/flows", icon: "flows" },
```
- [ ] **Step 2: 验证**：`npx vitest run`（web 项目）与本地 dev 打开 `/flows`
- [ ] **Step 3: 提交**：`feat(flows): add a first-class Flows entry to the sidebar`

### Task B2: 列表列与「Used by N campaigns」

**Files:**
- Modify: `web/src/lib/entity-ui.ts`（flows `columns`）
- Modify: `web/src/components/ObjectList.tsx`（flows 的 `campaign_ids` 渲染为可读名称）

**Interfaces:**
- Produces: 列 `campaign_count`（标签 `Campaigns`）已存在；本任务只补空态文案与「0 个 Campaign」的明确显示（`—` → `0`），并在 Name 列的 title 上给出 `Used by N campaigns`。

- [ ] **Step 1: 实现**：`campaign_count` 在 flows 下始终渲染数字（`0` 而非 `—`），`campaign_id` 列标签改为 `Primary Campaign` 并 tooltip 说明它是派生镜像。
- [ ] **Step 2: 验证**：e2e 断言 flows 列表 `campaign_count` 列对共享 Flow 显示 2
- [ ] **Step 3: 提交**：`feat(flows): show association count on the Flows list`

### Task B3: 无 Campaign 新建与归档引用保护

**Files:**
- Modify: `web/src/pages/EntityEditor.tsx`（flows 新建时 `campaign_id` 非必填说明）
- Modify: `web/src/components/ObjectList.tsx` / `MantineEntityList.tsx`（归档 409 的 `referencedBy` 展示）

**Interfaces:**
- Consumes: 服务端 409 `{ code, referencedBy: string[] }`（B2a 已实现于 `src/routes/admin.ts:970-980`）。
- Produces: 归档失败时展示「Used by Campaigns: 1, 2」并提示先 detach。

- [ ] **Step 1: 写失败测试**：e2e mock 409 响应，断言提示含引用的 Campaign id
- [ ] **Step 2: 实现**：把 `deleteEntity` 抛出的错误体附带的 `referencedBy` 透传到行内提示
- [ ] **Step 3: 提交**：`feat(flows): surface archive reference protection in the UI`

---

## Part C：Campaign 编辑器 Attach / Detach

### Task C1: Attach 选择器

**Files:**
- Create: `web/src/components/FlowAttachDialog.tsx`
- Modify: `web/src/pages/EntityEditor.tsx`（右栏 Flows 面板头部加 `Attach Flow` 按钮）
- Test: `e2e/flow-attach.spec.ts`

**Interfaces:**
- Consumes: `GET /api/admin/flows?q=&limit=` 全局搜索（服务端已支持名称 + 关联 Offer 搜索）；`POST /api/admin/flows/:id/attach` body `{ campaign_ids: string[] }`。
- Consumes: `GET /api/admin/flows/favourites/catalog?q=&page=&page_size=` 作为 Favourite 快捷区。
- Produces: 多选后一次 POST；成功后 `invalidateQueries(["entity","campaigns",id])` + `["entities","flows"]` + refetch `flowsQ`。

- [ ] **Step 1: 写失败测试**：e2e 打开 Campaign → Attach Flow → 搜索并多选两个 Flow → 断言右栏出现两行、POST 体为 `campaign_ids:[...]`
- [ ] **Step 2: 实现**
- [ ] **Step 3: 提交**：`feat(flows): attach existing Flows from the Campaign editor`

### Task C2: 关联行内编辑与 Detach

**Files:**
- Modify: `web/src/pages/EntityEditor.tsx`（右栏表行：Weight / Position / Type / Status / Collect clicks 可编辑）
- Test: `e2e/flow-detach.spec.ts`

**Interfaces:**
- Consumes: `PATCH /api/admin/flows/:id/attach/:campaignId` body `{ weight?, position?, is_default?, state?, collect_clicks? }`；`DELETE /api/admin/flows/:id/attach/:campaignId`。
- Produces: 每个字段失焦即 PATCH；409（Default/Forced 冲突）原地报错不乐观更新；Detach 二次确认后 DELETE 并刷新。

- [ ] **Step 1: 写失败测试**：改 Weight → 断言 PATCH 体；Detach → 断言 DELETE 且行消失
- [ ] **Step 2: 实现**
- [ ] **Step 3: 提交**：`feat(flows): edit per-Campaign routing and detach in place`

### Task C3: Create & attach

**Files:**
- Modify: `web/src/pages/EntityEditor.tsx`（右栏新建 Flow 成功后自动 attach 当前 Campaign）
- Test: `e2e/flow-attach.spec.ts` 追加用例

**Interfaces:**
- Consumes: `POST /api/admin/flows`（无 `campaign_id` 也可）→ `POST /api/admin/flows/:newId/attach {campaign_ids:[id]}`。
- 注意：`writeFlow` 在 body 带 `campaign_id` 时已自动补关联（B2a Task B4），因此后端无需改动；本任务只保证前端在无 `campaign_id` 时补一次 attach。

- [ ] **Step 1: 写失败测试** → **Step 2: 实现** → **Step 3: 提交**：`feat(flows): create and attach a Flow from the Campaign editor`

---

## Part D：全功能弹层

### Task D1: 从 Campaign 打开共享 Flow 编辑器

**Files:**
- Modify: `web/src/pages/EntityEditor.tsx`（Campaign 右栏 `campaign-flow-edit-*` 由 `navigate('/flows/:id')` 改为同页弹层）
- Test: `e2e/campaign-flow-modal.spec.ts`

**Interfaces:**
- 决策（对应 spec §10 开放问题）：**不抽共享组件**，而是让 `EntityEditor` 以 URL 查询参数 `?flow=<id>` 在 Campaign 页内渲染 Flow 编辑器子树。理由：Flow 编辑器状态（schema/pool/rotation/monitoring/recovery）与 `EntityEditor` 的 hooks 深度耦合（`name === "flows"` 分支共 30+ 处），抽离会让两处都退化为条件渲染；`?flow=` 复用同一份实现，状态与路由都不分裂。
- Produces: 保存/关闭后回到**当前 Campaign**（`navigate('/campaigns/' + id)`），不是 `/flows`。
- Produces: 保存前影响面确认——`campaign_ids.length > 1` 时提示「This Flow is used by N Campaigns; changes apply to all of them.」

- [ ] **Step 1: 写失败测试**：Campaign → Edit → 断言 URL 含 `?flow=`、弹层标题为 Flow 名、关闭后 URL 回到 `/campaigns/:id`
- [ ] **Step 2: 实现**
- [ ] **Step 3: 提交**：`feat(flows): open the full Flow editor from a Campaign`

---

## 验收与度量

| 项 | 阈值/期望 | 命令 |
|---|---|---|
| 单测 | 全绿 | `npx vitest run` |
| 类型 | 无错误 | `npm run typecheck` |
| Lint/格式 | 无错误 | `npm run lint` |
| e2e（新增 3 个 spec） | 全绿 | `npx playwright test e2e/flow-attach.spec.ts e2e/flow-detach.spec.ts e2e/campaign-flow-modal.spec.ts` |
| 共享归属可见性 | 共享 Flow 在两个 Campaign 下都出现在右栏与 Flows 列计数中 | 上述 e2e |
| 归档引用保护 | 409 时 UI 列出引用 Campaign | e2e |
| 回滚 | 纯前向代码，`git revert` 即回退；无 schema 变更 | — |

## 清理清单

- `web/src/pages/EntityList.tsx` 保持在 `flows` 路由上（Mantine 迁移后统一删除）。
- 本批不新增 Issue；B2a 的 strict 发布阻塞已在会话中记录，与本批无关。
