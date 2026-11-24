# 报表与日志 Mantine 迁移（M3.1）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 ClickLog、ConversionLog、ExportedReports 与 CreateReport/Trends/Dashboard 的表格面迁移到 Mantine（DataTable / Table + Pager），统一 provider 与暗色主题，同时保持游标/排序/列序/CSV/totals 契约不变。

**Architecture:** 所有页面已路由级 lazy，Mantine 保持在页面 chunk 内。先抽出共享 `TcMantineProvider`、纯列状态函数与 `MantinePager`，再用一个泛型 `MantineLogTable` 承载两个日志页；报表继续保留自研 `ReportGrid` 的列拖拽/列宽/totals，但改用 Mantine `Table` 并加吸顶/首列冻结。旧组件在批次验收前保留回退。

**Tech Stack:** React 19, TypeScript, Mantine 9.8.2, mantine-datatable 9.8.4, TanStack Query 5, Playwright, Vitest.

**Spec:** `docs/frontend-stack-adr-2026-11-24.md` + `docs/superpowers/plans/2026-11-25-mantine-completion-roadmap.md`

## Global Constraints

- 入口 gzip ≤200KB（当前 189.47KB）；Mantine 只允许出现在 lazy 页面/shared lazy chunk。
- 不新增依赖；不修改 D1/Worker 协议；不改报表 URL 参数与游标契约。
- 迁移期保留现有 test id/ARIA/CSV 顺序；视觉基线只在本批末尾统一更新。
- 每任务结束跑定向测试；每页必须覆盖 1440、390、light/dark、axe 0 critical/serious。
- 提交前 `npm run typecheck`、focused eslint、`npm test`、`npm run check:bundle` 全绿；全量 e2e 最终一次。

## Review Focus

1. **吸顶表头 + 首列冻结**：19 列日志在 1440 横向滚动与 390 视口下，表头/首列必须保持可用且不遮挡行详情按钮。
2. **游标分页**：筛选、排序、页大小变化后必须回到第一页且旧游标失效；`hasNext/nextBefore` 不得跨查询复用。
3. **列顺序/显隐一致性**：header、单元格、totals、CSV 必须使用同一 visible order；隐藏列重新显示要回到原 order 位置。
4. **行详情交互**：点击行与点击首列详情按钮、文本选择、排序按钮、列拖拽之间不得互相触发。
5. **报表 totals**：列隐藏/重排后 Σ 行的单元格仍与列对齐，CSV 不串列。

---

### Task 1: 共享 Mantine provider 与列状态纯函数

**Files:**
- Create: `web/src/components/TcMantineProvider.tsx`
- Create: `web/src/lib/mantine-column-state.ts`
- Create: `web/src/lib/mantine-column-state.test.ts`
- Modify: `web/src/components/MantineEntityList.tsx`（移除本地 hook/provider/CSS import，改用共享实现）
- Test: `web/src/lib/mantine-column-state.test.ts`

**Interfaces:**
- Produces:
  - `useTcColorScheme(): "light" | "dark"`
  - `default function TcMantineProvider({ children }: { children: ReactNode }): ReactElement`
  - `interface MantineColumnState { order: string[]; visible: string[]; widths: Record<string, number> }`
  - `interface ColumnStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }`
  - `loadMantineColumnState(storage: ColumnStorage, key: string, allKeys: readonly string[], defaults: readonly string[]): MantineColumnState`
  - `saveMantineColumnState(storage: ColumnStorage, key: string, state: MantineColumnState): void`
  - `nextVisibleAfterToggle(order: readonly string[], visible: readonly string[], key: string, checked: boolean): string[]`
  - `nextStateAfterMove(state: MantineColumnState, from: string, to: string): MantineColumnState`

- [ ] **Step 1: Write failing unit tests**

```ts
// web/src/lib/mantine-column-state.test.ts
const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
};
const all = ["id", "name", "clicks", "cost"] as const;

it("reads legacy order/widths and keeps an explicit empty visible array empty", () => {
  const s = memory();
  s.setItem("k", JSON.stringify({ visible: [], order: ["cost", "name", "id"], widths: { clicks: 210, bad: 9 } }));
  expect(loadMantineColumnState(s, "k", all, ["id", "name"])).toEqual({
    order: ["cost", "name", "id", "clicks"],
    visible: [],
    widths: { clicks: 210 },
  });
});

it("reads the legacy array form and falls back to defaults when absent", () => {
  const s = memory();
  s.setItem("k", JSON.stringify(["name", "id"]));
  expect(loadMantineColumnState(s, "k", all, ["id"])).toMatchObject({ visible: ["name", "id"], order: ["name", "id", "clicks", "cost"] });
  expect(loadMantineColumnState(memory(), "missing", all, ["id"])).toEqual({ order: [...all], visible: ["id"], widths: {} });
});

it("re-adds a hidden column at its full-order position", () => {
  const order = ["id", "name", "clicks", "cost"];
  expect(nextVisibleAfterToggle(order, ["id", "cost"], "clicks", true)).toEqual(["id", "clicks", "cost"]);
  expect(nextVisibleAfterToggle(order, ["id", "clicks"], "clicks", false)).toEqual(["id"]);
});

it("moves visible columns while preserving hidden slots in the full order", () => {
  const state = { order: ["id", "name", "clicks", "cost"], visible: ["id", "clicks"], widths: {} };
  expect(nextStateAfterMove(state, "clicks", "id")).toEqual({
    order: ["clicks", "id", "name", "cost"],
    visible: ["clicks", "id"],
    widths: {},
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run web/src/lib/mantine-column-state.test.ts`
Expected: FAIL with "Cannot find module './mantine-column-state'".

- [ ] **Step 3: Implement the pure module**

Move the legacy/array/object parsing behavior from `MantineEntityList.loadColumnState`; drop unknown keys; keep explicit `visible: []`; `nextStateAfterMove` must use `reorderVisibleSlots` from `web/src/lib/column-order.ts`.

- [ ] **Step 4: Create the shared provider**

`TcMantineProvider.tsx` owns `@mantine/core/styles.layer.css` and provides `{ fontFamily: "inherit", primaryColor: "blue", defaultRadius: "sm" }` with `forceColorScheme={useTcColorScheme()}`. `useTcColorScheme` observes `<html data-theme>` exactly as the current local hook.

- [ ] **Step 5: Refactor MantineEntityList to consume Task 1**

Remove its local provider/hook/CSS/inline column loader/saver. Keep `entity.columns.<name>.v1` key and all behavior; use `localStorage` as the `ColumnStorage`.

- [ ] **Step 6: Run regression suites**

Run: `npx playwright test e2e/campaigns-page.spec.ts e2e/mantine-offers.spec.ts e2e/mantine-entities.spec.ts e2e/mantine-domains.spec.ts --reporter=line`
Expected: PASS (current 36 tests).

- [ ] **Step 7: Commit**

```bash
git add web/src/components/TcMantineProvider.tsx web/src/lib/mantine-column-state.ts web/src/lib/mantine-column-state.test.ts web/src/components/MantineEntityList.tsx
git commit -m "refactor(mantine): share provider and column-state primitives"
```

---

### Task 2: MantinePager（统一分页条）

**Files:**
- Create: `web/src/components/MantinePager.tsx`
- Modify: `web/src/pages/ClickLog.tsx`（Task 3 使用；本任务仅新增组件并做组件级 e2e）

**Interfaces:**
- Produces: `default function MantinePager(props: { pageSize: number; pageSizeOptions?: number[]; onPageSize: (n: number) => void; from: number; to: number; total?: number; hasPrev: boolean; hasNext: boolean; onPrev: () => void; onNext: () => void; onExport: () => void; exportDisabled?: boolean; exportLabel?: string }): ReactElement`

**Behavior:** cursor mode (`total` 未传) 只显示上一页/下一页 + 页大小 + 区间；offset 模式传 `total` 时追加 `Pagination` 首末页与页码。保留 `data-testid="pagination"`、`export`、`page-range` 与 `aria-label` 上一页/下一页，确保旧 e2e 不改。

- [ ] **Step 1: Write failing e2e against ClickLog after wiring**

Add to `e2e/click-log.spec.ts`:

```ts
test("pager keeps cursor mode and exposes first/last when total is known", async ({ page }) => {
  await mockClicks(page);
  await page.goto("/reports/clicks");
  await expect(page.getByTestId("pagination")).toHaveAttribute("data-mantine-pager", "cursor");
  await expect(page.getByTestId("pagination").getByRole("button", { name: "下一页" })).toBeVisible();
  await expect(page.getByTestId("pagination").getByLabel("每页条数")).toBeVisible();
});
```

Run: `npx playwright test e2e/click-log.spec.ts -g "pager keeps cursor" --reporter=line`
Expected: FAIL because the legacy pager has no `data-mantine-pager`.

- [ ] **Step 2: Implement `MantinePager`**

Use Mantine `Group`, `Button`, `Select`, `Pagination`; `Pagination` `withEdges` only when `total` is provided. Cursor mode renders `ActionIcon` prev/next with the existing Chinese aria labels.

- [ ] **Step 3: Wire `data-mantine-pager` and run the test**

Run: `npx playwright test e2e/click-log.spec.ts -g "pager keeps cursor" --reporter=line`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add web/src/components/MantinePager.tsx e2e/click-log.spec.ts
git commit -m "feat(reports): add Mantine pager"
```

---

### Task 3: ClickLog 迁移到 Mantine DataTable

**Files:**
- Create: `web/src/components/MantineLogTable.tsx`
- Modify: `web/src/pages/ClickLog.tsx`
- Modify: `web/src/components/Pagination.tsx`（保留；日志页改用 MantinePager）
- Test: `e2e/click-log.spec.ts`, `e2e/log-details.spec.ts`, `e2e/log-sort-url.spec.ts`, `e2e/log-query-lifecycle.spec.ts`, `e2e/column-order.spec.ts`

**Interfaces:**
- Produces:
```ts
export interface MantineLogColumn<T> {
  key: string; label: string; width?: number; align?: "left" | "right";
  sortable?: boolean; missing?: boolean; render: (row: T) => ReactNode;
}
export interface MantineLogTableProps<T> {
  tableId: string; columns: MantineLogColumn<T>[]; rows: T[]; getKey: (row: T) => string;
  order: readonly string[]; widths: Record<string, number>;
  onOrderChange: (keys: string[]) => void; onWidthsChange: (widths: Record<string, number>) => void;
  sort?: { key: string; dir: "asc" | "desc" } | null;
  onSort?: (key: string) => void;
  onRowClick?: (event: React.MouseEvent, row: T) => void;
  firstColumnDetail?: boolean; loading?: boolean; emptyText: string;
}
```
- DataTable columns: `sortable: false`（保留自有排序按钮，避免 sortable `th` 嵌套 button 的 axe 问题）；`pinned: "left"` 仅首列；`maxHeight: "calc(100vh - 240px)"` 以启用吸顶表头。
- Header title：`span[data-col-key]` 可拖拽 + 装饰 grip；`role=separator` 调宽；排序按钮 aria-label `按 {label} 排序` 不变。
- 行点击透传 `onRowClick`；首列详情按钮仍由 `firstColumnDetail` 包裹。

- [ ] **Step 1: Add failing e2e for sticky + pinned + details guard**

Add to `e2e/click-log.spec.ts`:

```ts
test("sticky header and pinned UUID are active", async ({ page }) => {
  await mockClicks(page);
  await page.goto("/reports/clicks");
  const table = page.getByTestId("click-table");
  await expect(table.locator("thead th").first()).toHaveCSS("position", "sticky");
  await expect(table.locator("tbody tr td").first()).toHaveCSS("position", "sticky");
  await expect(table.locator("thead th").first()).toHaveCSS("top", "0px");
});
```

Run: `npx playwright test e2e/click-log.spec.ts -g "sticky header" --reporter=line`
Expected: FAIL (legacy table has no sticky/pinned).

- [ ] **Step 2: Implement `MantineLogTable`**

Use `DataTable` with `records`, `idAccessor`, `columns`, `highlightOnHover`, `onRowClick`, `emptyState`, `minHeight`. Column widths from props; custom resize updates `onWidthsChange`; visibility is already applied by the page. Keep `data-testid={tableId}` on the wrapper.

- [ ] **Step 3: Replace ClickLog table + pager**

Delete the `<table>` block, keep all query/export/filter logic. Wrap page in `TcMantineProvider`. Use `MantinePager` with `total` undefined (cursor). Preserve `data-log-detail`, `aria-label={"View click details " + id}`, and `details.onRowClick`.

- [ ] **Step 4: Run ClickLog suites**

Run: `npx playwright test e2e/click-log.spec.ts e2e/log-details.spec.ts e2e/log-sort-url.spec.ts e2e/log-query-lifecycle.spec.ts e2e/column-order.spec.ts --reporter=line`
Expected: PASS (existing 16 + 5 + new).

- [ ] **Step 5: 390/dark/axe**

Add `e2e/click-log.spec.ts` cases: 390 no page overflow; dark scheme; AxeBuilder critical/serious = 0.
Run targeted. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add web/src/components/MantineLogTable.tsx web/src/pages/ClickLog.tsx e2e/click-log.spec.ts
git commit -m "feat(logs): migrate clicks log to Mantine DataTable"
```

---

### Task 4: ConversionLog 迁移

**Files:**
- Modify: `web/src/pages/ConversionLog.tsx`
- Test: `e2e/conversion-log.spec.ts`, `e2e/log-details.spec.ts`, `e2e/column-order.spec.ts`, `e2e/column-picker-responsive.spec.ts`

**Interfaces:** Consumes `MantineLogTable`, `MantinePager`, `TcMantineProvider` from Tasks 1–3.

- [ ] **Step 1: Migrate ConversionLog with the same mapping**

Preserve `conversion-table`, row detail button, filters, CSV, sort buttons, column picker/order. Cursor `Pagination` → `MantinePager`.

- [ ] **Step 2: Run suites**

Run: `npx playwright test e2e/conversion-log.spec.ts e2e/log-details.spec.ts e2e/column-order.spec.ts e2e/column-picker-responsive.spec.ts --reporter=line`
Expected: PASS.

- [ ] **Step 3: Add sticky/pin + 390/dark/axe cases mirroring Task 3, run, commit**

```bash
git add web/src/pages/ConversionLog.tsx e2e/conversion-log.spec.ts
git commit -m "feat(logs): migrate conversions log to Mantine DataTable"
```

---

### Task 5: ExportedReports 迁移

**Files:**
- Modify: `web/src/pages/reports/ExportedReports.tsx`
- Test: `e2e/export-history-pagination.spec.ts`, `e2e/a11y.spec.ts`

- [ ] **Step 1: Add a failing Mantine-table assertion**

In `export-history-pagination.spec.ts`, assert `getByTestId("exports-table").locator("thead")` is inside an element with `data-mantine-table="exports"`; empty state keeps `exports-empty`.

- [ ] **Step 2: Replace `<table>` with DataTable (5 fixed columns)**

Keep `exports-row-*`, `exports-download-*`, `exports-delete-*`. Wrap in `TcMantineProvider`. Replace ad-hoc pagination nav with `MantinePager` offset mode (`total` from response, `page` 1-based ↔ from/to).

- [ ] **Step 3: Run**

Run: `npx playwright test e2e/export-history-pagination.spec.ts e2e/a11y.spec.ts --reporter=line`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add web/src/pages/reports/ExportedReports.tsx e2e/export-history-pagination.spec.ts
git commit -m "feat(reports): migrate exported reports to Mantine"
```

---

### Task 6: ReportGrid + CreateReport/Trends/Dashboard

**Files:**
- Modify: `web/src/components/ReportGrid.tsx`
- Modify: `web/src/pages/CreateReport.tsx`, `web/src/pages/Trends.tsx`, `web/src/pages/Dashboard.tsx`
- Modify: `web/src/styles.css`（sticky/pinned report styles）
- Test: `e2e/reports.spec.ts`, `e2e/column-order.spec.ts`, `e2e/column-visibility-order.spec.ts`, `e2e/report-url-state.spec.ts`, `e2e/report-range-presets.spec.ts`, `e2e/chart-tooltip.spec.ts`

**Decision:** `ReportGrid` keeps its custom drag/resize/totals logic and switches only the markup to Mantine `Table`; DataTable's record model cannot represent the Σ footer without duplicating alignment logic. This is recorded in ledger.

- [ ] **Step 1: Add failing sticky/pin test**

In `reports.spec.ts`, after creating a report with ≥30 rows, scroll page and assert `thead th` stays at viewport top ±2px; horizontally scroll the grid container and assert first `th/td` remains at the container's left edge.

- [ ] **Step 2: Implement Mantine Table + sticky/pin**

`<Table className="tc-table tc-report-table">` preserving `<thead>`, `data-column-order-group`, `data-col-key`, `report-totals`, `col-resize-*`, drag handles. CSS: `thead th { position: sticky; top: 0; z-index: 2; }` and `th:first-child, td:first-child { position: sticky; left: 0; z-index: 1; background: var(--tc-surface); }` scoped to `.tc-report-table`.

- [ ] **Step 3: Wrap the three pages in `TcMantineProvider` and replace pagination**

CreateReport/Trends only use `MantinePager`; Dashboard has no pager. Keep `data-testid="pagination"` and export label.

- [ ] **Step 4: Run**

Run: `npx playwright test e2e/reports.spec.ts e2e/column-order.spec.ts e2e/column-visibility-order.spec.ts e2e/report-url-state.spec.ts e2e/report-range-presets.spec.ts e2e/chart-tooltip.spec.ts --reporter=line`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/components/ReportGrid.tsx web/src/pages/CreateReport.tsx web/src/pages/Trends.tsx web/src/pages/Dashboard.tsx web/src/styles.css
git commit -m "feat(reports): move report grid to Mantine table with sticky header"
```

---

### Task 7: 主题矩阵、视觉基线、包体与独立评审

**Files:**
- Modify: `e2e/parity/visual.spec.ts` / baselines as needed
- Modify: `docs/superpowers/plans/2026-11-25-mantine-completion-roadmap.md`（勾选 M3.1）
- Ledger: `.superpowers/sdd/.../progress.md`

- [ ] **Step 1: Run theme/a11y/visual suites in all four schemes**

Run: `npx playwright test e2e/theme.spec.ts e2e/a11y.spec.ts e2e/parity/visual.spec.ts --reporter=line`
Expected: PASS after intentional baseline update (`--update-snapshots=all` only for changed pages).

- [ ] **Step 2: Gates**

Run: `npm run typecheck`, focused eslint, `npm test`, `npm run check:bundle`, then full `npx playwright test --reporter=line`.
Expected: typecheck 0; unit green; entry gzip ≤200KB; full e2e 0 failed.

- [ ] **Step 3: Independent review**

Dispatch a read-only reviewer on the batch diff (clean context). Required fixes block; then final full e2e.

- [ ] **Step 4: Commit docs/ledger and push branch**

```bash
git add docs/superpowers/plans/2026-11-25-mantine-completion-roadmap.md
git commit -m "docs(mantine): mark reports/logs migration complete"
```

---

## Self-review notes

- Task 6 deliberately does not use DataTable; rationale is recorded (totals footer + custom order). If review rejects, fallback is a DataTable body plus a separate aligned footer, which this plan does not authorize without a new task.
- All migrated surfaces keep existing test ids; visual baselines only change once at Task 7.
- Roadmap M3.2/M3.3 remain separate plans; this plan does not claim all pages are done.