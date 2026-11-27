# Operations Workbench Efficiency Implementation Plan

> **For agentic workers:** Read the approved spec and this plan. Use `superpowers:subagent-driven-development` or `superpowers:executing-plans` to execute task by task with a review between deliverables.

**Goal:** Make referenced entities directly reachable, ensure supported data columns sort correctly, and enforce clear Campaign/Offer name limits.

**Architecture:** Reuse existing entity labels from the click and conversion APIs, existing React Router entity routes, ObjectList/MantineEntityList sorting contracts, and shared server schemas. First reconcile in-progress source and E2E edits, then close the full page workflows without changing unrelated framework choices.

**Tech Stack:** React Router, Mantine, TanStack Table, Hono, Zod, D1, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-27-operations-quality-and-efficiency-design.md` §3

## Global Constraints

- Campaign names use the user-proposed maximum of 32 characters.
- Determine the Offer maximum after checking existing validation, storage constraints, UI behavior, and existing records; do not truncate historical names.
- Preserve all pre-existing staged, unstaged, and untracked changes. Do not fold unrelated user work into a module commit.
- Do not bypass PR, migration, release, or evidence gates. Deployment remains through the repository's guarded entry point after an independently reviewed merged PR.

## File Map

- `web/src/pages/ClickLog.tsx`, `ConversionLog.tsx`, `CreateReport.tsx`, and `web/src/components/ReportGrid.tsx`: render and navigate entity references.
- `web/src/lib/entity-label.ts` and existing API label responses: format names/IDs with safe missing-label fallback.
- `web/src/components/ObjectList.tsx`, `MantineEntityList.tsx`, and `web/src/lib/entity-metric-sort.ts`: column sort definitions and UI semantics.
- `src/routes/admin.ts`, `src/lib/entities.ts`, and `web/src/lib/entities.ts`: sort allowlists, server validation, and entity form metadata.
- `src/lib/entities.test.ts`, `src/routes/admin.test.ts`, existing web unit tests, `e2e/click-log.spec.ts`, `e2e/conversion-log.spec.ts`, `e2e/reports.spec.ts`, `e2e/mantine-entities.spec.ts`, and `e2e/campaigns-page.spec.ts`: boundary and workflow evidence.
- `docs/parity-todo.md` and `docs/parity-sweep-coverage-2026-11-24.md`: canonical issue disposition and evidence update.

### Task 1: Reconcile Current Changes and Issue Ownership

**Files:** Read-only inspection of `git status`, the listed source/test files, #141, #486, #555, and related open issues.

**Interfaces:** Produces a path-level ownership/evidence table and identifies which current uncommitted changes already implement part of the design.

- [ ] Record branch, staged/unstaged/untracked files, and worktree references without changing them.
- [ ] Read issue descriptions/comments and assign each unique acceptance requirement to one primary issue.
- [ ] Inspect existing `entityLabel`, `rowEntityLabels`, and `loadEntityLabels` behavior before changing label payloads.
- [ ] Re-run focused tests already claimed by the current diff and record which exact HEAD/tree they validate.
- [ ] Stop on any overlapping user edit that cannot be safely separated; do not reset, stash, or overwrite it.

### Task 2: Add Entity Links to Log and Report References

**Files:** Modify the listed log/report pages and `web/src/lib/entity-label.ts`; add focused web tests alongside the nearest existing test suite.

**Interfaces:** Consume `row.labels` from click/conversion responses and report dimension label maps. Navigate through the existing entity route with the correct entity ID and editable mode.

- [ ] Add tests for Campaign, Offer, and Source labels linking to the correct entity routes, with missing labels rendered as non-links.
- [ ] Add tests for labels containing punctuation/long text and ensure rendering remains plain text.
- [ ] Implement the links without changing filter, sort, pagination, or CSV identity values (IDs remain the query keys).
- [ ] Add Playwright assertions from click log, conversion log, and report result into the corresponding editable entity.
- [ ] Run focused web tests and the three log/report Playwright specs; confirm query context/return navigation remains intact.

### Task 3: Complete the Supported Sort Matrix

**Files:** Modify `ObjectList.tsx`, `MantineEntityList.tsx`, `entity-metric-sort.ts`, relevant entity/API metadata, and `src/routes/admin.test.ts`.

**Interfaces:** Each sortable column maps to a server-accepted key and declared value type; requests use existing `sort` and `order` query parameters.

- [ ] Build a table of all entity data columns and classify text, number, date, geographic, enum, and non-sortable action/selection columns.
- [ ] Add failing unit tests for numeric ordering (`2 < 10`), country/city text ordering, null handling, direction reversal, and stable ties.
- [ ] Add failing route tests for each supported sort key, invalid keys, both directions, and deterministic secondary ordering.
- [ ] Implement only missing column definitions/allowlist mappings; reuse existing behavior where the request and returned order already agree.
- [ ] Add E2E coverage that clicks representative numeric, country, city, and text headers twice and checks URL, request, and visible order.
- [ ] Run `npm exec vitest run src/routes/admin.test.ts web/src/lib/entity-metric-sort.test.ts` and focused object/campaign Playwright specs.

### Task 4: Enforce Campaign and Offer Name Bounds

**Files:** Modify `src/lib/entities.ts`, `web/src/lib/entities.ts`, `web/src/pages/EntityEditor.tsx`, and the nearest schema/form tests.

**Interfaces:** API schema and form field use the same maximum for each entity; legacy row rendering remains read-compatible.

- [ ] Inspect existing D1 schemas, current validation, UI field metadata, and representative existing names; record the selected Offer maximum in the issue/design note.
- [ ] Add failing schema tests for Campaign length 32 accepted and 33 rejected, plus Offer selected boundary accepted/rejected.
- [ ] Add tests confirming a legacy record above the new write limit remains readable and is not silently truncated on edit-open.
- [ ] Implement shared API/form limits and visible character-count or validation feedback using existing form conventions.
- [ ] Verify import/bulk-write paths use the same schema and return field-specific validation errors.
- [ ] Run schema/API/form tests and E2E create/edit/reopen boundary checks.

### Task 5: Full-Page Review and Module Handoff

**Files:** Update canonical issue/To Do and evidence docs; no unrelated source files.

- [ ] UI/UX reviewer checks desktop/mobile layout, long labels, keyboard focus, link semantics, loading/error states, and readable sort indicators.
- [ ] Backend/data reviewer checks API allowlists, stable SQL ordering, query count, pagination, and legacy-name compatibility.
- [ ] QA reviewer runs the affected page flows and verifies requests/responses against displayed state.
- [ ] Run `npm run typecheck`, affected Vitest suites, affected Playwright specs, `npm run build`, and repository preflight/stage at frozen exact HEAD.
- [ ] Update the primary issues and Markdown evidence with exact commands, exit codes, tested viewports, and unverified boundaries; prepare one module PR.
