# Campaigns Page Mantine Migration — Execution Plan

> 📦 **已归档**：历史快照，保留原文与当时证据，不再维护、不再作为当前事实来源。归档策略与旧→新映射见 [archive/README.md](../README.md)。

Date: 2026-11-24
Spec: `docs/frontend-stack-adr-2026-11-24.md` (Accepted: Mantine 9), Issue #556, user request 2026-11-24
Worktree: `D:/suyee/affiliate/track-mantine` (branch `feat/mantine-table-base`, base origin/main 815cc4b)

## Goal

Migrate the **Campaigns list page** (UI + table data) to Mantine UI 9 + Mantine DataTable 9 with full functional parity, then run an independent review. Only after review approval may other pages migrate.

## Functional parity source

`web/src/lib/entity-ui.ts` → `ENTITY_UI.campaigns`:
- Toolbar: Create, Groups, Search, Help, filters (source/group/state), DateRange, Refresh, Columns, Export.
- Columns (19): id, name, source, flows(count), clicks, conversions, cr, revenue, cost, profit, roi, group, uniques, epc, reportPayout, sales, leads, rejected, cpc.
- Default visible: all except flows/cr/uniques/epc/reportPayout/sales/leads/rejected/cpc.
- Row actions: copy tracking link, report, duplicate, export; name full text.
- Bulk: select across pages, select all filtered, invert page, clear, assign group (chunked, failure list).
- URL state: q, state, group, source, page, size, sort, order, range, custom since/until.
- Column prefs: `entity.columns.campaigns.v1` (visible/order/widths).
- Metric tones: revenue/profit/roi.
- Pagination: page numbers, first/last, page size 25/50/100/250/500/1000 (server max must allow).
- Sticky header, pinned name column, resizable columns.
- Mobile 390, dark theme, a11y axe serious = 0, entry gzip ≤200KB.

## Global constraints

- No backend schema changes. `MAX_LIMIT` 250→1000 allowed only with unit tests (needed for 500/1000 page sizes).
- Keep legacy `/campaigns` reachable until Task 6; route switch is feature-flagged and reversible.
- Do not push or open PR. Commits on the isolated branch are for the review package only.
- TDD: write the failing test first for every task; run it; implement; rerun.

## Tasks

### Task 1 — URL state + query parameters (pure logic)

Files:
- `web/src/pages/campaigns/campaign-list-state.ts`
- `web/src/pages/campaigns/campaign-list-state.test.ts`

Steps:
1. Write tests for parse/serialize: defaults (`page=0`, `size=25`, `sort=created_at`, `order=desc`, `range=24h`), valid values, invalid fallbacks, custom since/until, 1-based DataTable ↔ 0-based URL, query string with filters.
2. Run `npx vitest run web/src/pages/campaigns/campaign-list-state.test.ts` → RED.
3. Implement pure functions.
4. Rerun → GREEN.

Expected: all tests pass; no React import in pure module.

### Task 2 — Page shell + toolbar + filters + URL sync

Files:
- `web/src/pages/campaigns/CampaignsPage.tsx`
- `web/src/pages/campaigns/CampaignsPage.css`
- `web/src/pages/campaigns/CampaignsPage.test.tsx` (or e2e if component harness unavailable)
- `web/src/router.tsx`

Steps:
1. Write failing test: page renders Create/Groups/Search/filters/date/refresh/columns/export; q/state/group/source changes update URL and trigger list request; reload restores.
2. Run targeted test → RED.
3. Implement MantineProvider + Toolbar + filters + DateRange reuse + URL sync.
4. Rerun → GREEN.

### Task 3 — DataTable columns, metrics, sorting, pagination, sticky/pin, totals

Steps:
1. Write failing e2e with mocked API: rows render; 19-column catalog/default visibility; metric values; sort request; page 2 offset; page size; first/last; sticky th after scroll; pinned name after horizontal scroll; totals strip.
2. Run `npx playwright test e2e/campaigns-page.spec.ts -g "table"` → RED.
3. Implement columns/data wiring.
4. Rerun → GREEN.

### Task 4 — Name full text + row actions + export row

Steps:
1. Failing e2e: long name wraps and title; copy link request + clipboard; report href; duplicate POST; row export download.
2. Implement.
3. Rerun → GREEN.

### Task 5 — Column picker + bulk actions + export all + failures

Steps:
1. Failing e2e: hide/show column persists; reset; select all; invert; clear; assign group request; export all pages CSV + `/api/admin/exports` record; API failure visible.
2. Implement.
3. Rerun → GREEN.

### Task 6 — Route switch + compatibility + responsive/dark/a11y/perf

Steps:
1. Failing e2e: `/campaigns` renders Mantine page; legacy selectors where feasible (`entity-table` compatibility attrs) or campaign specs updated; 390 no horizontal page overflow; dark scheme; axe serious 0.
2. Switch `listRoute("campaigns")` to `CampaignsPage`; keep `?ui=legacy` fallback.
3. Raise `MAX_LIMIT` to 1000 with unit tests.
4. Run typecheck/lint/build/check:bundle; targeted e2e; update campaign e2e selectors as needed.
5. Expected: all target tests green; entry gzip ≤200KB; route chunk recorded.

### Task 7 — Independent review

- Build review package from merge-base to HEAD.
- Dispatch fresh reviewer (most capable model) with plan, spec, package, and review focus.
- Fix Critical/Important in one pass with RED→GREEN tests; ledger minors.

## Review focus (input classes tests do not cover)

- Data correctness: filters + sort + pagination + metrics alignment; cross-page selection; bulk failure handling.
- URL state: back/forward, refresh, invalid params, custom range.
- Performance: no duplicate list requests; metrics once; route chunk; 390 interaction.
- Accessibility: keyboard table/pagination/column menu; focus trapping; axe.
- Migration risk: old route fallback, Tailwind/Mantine CSS conflicts, dark theme token mapping, i18n.

## Definition of done

- `/campaigns` Mantine page with parity checklist complete.
- Unit + e2e tests green; typecheck/lint/build green; bundle gate pass.
- Independent review APPROVED (or Critical/Important fixed and re-verified).
- No push/PR without user approval.