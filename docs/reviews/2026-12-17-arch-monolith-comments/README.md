# Architecture, Monolith Split & Comment Standards Audit (2026-12-17)

- **Baseline commit**: `main` @ `43eb4eef` (Track 5 branch `fix/track5-arch-standards`)
- **Audit date**: `2026-12-17`
- **Observation scope**: Static repository scan via `node ops/scripts/dev/check-arch-standards.mjs --json` across `src/`, `web/src/`, `shared/`, `ops/` (874 non-test, non-`.d.ts` source files; `worker-configuration.d.ts` and `*.test.*` / `*.spec.*` excluded).
- **Automated gate**: [`ops/scripts/dev/check-arch-standards.mjs`](../../../ops/scripts/dev/check-arch-standards.mjs) + [`ops/scripts/dev/check-arch-standards.test.mjs`](../../../ops/scripts/dev/check-arch-standards.test.mjs) (5/5 unit tests passing).

---

## 1. Dimension A — File Size & Monolith Split Plan

Before Wave 1, 10 non-test source files exceeded 1,000 lines (plus 45 files in the 500–999-line watch band). Wave 1 split [`web/src/pages/maintenance/Logs.tsx`](../../../web/src/pages/maintenance/Logs.tsx) (1,080L → 269L) into 7 focused modules under `web/src/pages/maintenance/logs/` (all `< 350` lines), reducing the `> 1,000L` baseline to **9 files**:

| Rank | File | Lines | Domain | Planned Split Strategy |
|---|---|---|---|---|
| 1 | `web/src/pages/EntityEditor.tsx:1` | 3,900 | Frontend Editor | Extract per-entity form sections (`CampaignForm`, `FlowForm`, `OfferForm`, `LandingForm`), shared validation hook, and action toolbar into `web/src/pages/entity-editor/` |
| 2 | `web/src/components/MantineEntityList.tsx:1` | 3,514 | Frontend List Primitive | Separate column builders, bulk action handlers, filter/search state hook, and row actions into `web/src/components/entity-list/` |
| 3 | `src/routes/click.ts:1` | 3,018 | Worker Hot Path | Split into `src/routes/click/` (`resolve-context.ts`, `flow-eval.ts`, `outbound-dispatch.ts`, `telemetry-waituntil.ts`) while preserving `P95 < 200ms` invariant (`AGENTS.md §3.3`) |
| 4 | `src/routes/admin.ts:1` | 1,933 | Admin API Router | Decompose by resource sub-router (`admin-entities.ts`, `admin-logs.ts`, `admin-settings.ts`, `admin-ops.ts`) mounted behind `requireAdmin` |
| 5 | `src/lib/live-config-cache.ts:1` | 1,762 | Config Cache Layer | Separate snapshot serialization, KV/Cache-API tiering, and invalidation emitters under `src/lib/live-config/` |
| 6 | `src/lib/entities.ts:1` | 1,505 | Entity CRUD / Validation | Split schema normalization, D1 persistence queries, and dependency checks per entity family |
| 7 | `web/src/pages/CreateReport.tsx:1` | 1,315 | Frontend Reports | Extract dimension/metric picker, filter builder, saved preset bar, and query hook |
| 8 | `web/src/lib/report.ts:1` | 1,088 | Report Client SDK | Separate query serialization, export adapters, and response normalizers |
| 9 | `src/lib/report-object.ts:1` | 1,007 | Worker Report Engine | Split SQL/AE query builders from aggregation & formatting helpers |

**Ratchet enforcement**: `MONOLITH_BASELINE` in `ops/scripts/dev/check-arch-standards.mjs:29` blocks any **new** `> 1,000`-line file from being introduced.

---

## 2. Dimension B — TSDoc & Comment Standards Roadmap (32% → 100%)

- **Wave 1 (`shared/`, completed)**: Increased `shared/` exported symbol TSDoc coverage from **32% (116/363)** to **100% (364/364)** across all **43/43** non-test files, with `@module` responsibility headers on every file.
- **Module-level headers (repo-wide)**: Currently **481 / 874 (55%)** files carry a leading responsibility header (`// ...` or `/** ... */`).
- **Suppression directives**: `check-arch-standards.mjs:238` enforces justification comments on `@ts-ignore`, `@ts-expect-error`, and `eslint-disable`. Only **2** baselined bare directives remain (`web/src/components/FlowBotUaEditor.tsx:30`, `web/src/components/SearchObjectHits.tsx:27`); any new unjustified directive fails the gate.

### Phased TSDoc Rollout

1. **Wave 1 (Done)**: `shared/**` — 100% `@module` + TSDoc enforced as a hard gate (`check-arch-standards.mjs:215`).
2. **Wave 2 (Next)**: `src/infra/db/**`, `src/infra/cache/**`, and `src/lib/**` public exports (`@param`, `@returns`, `@throws`).
3. **Wave 3**: `web/src/lib/**` hooks/SDKs and `ops/scripts/dev/**` shared gate helpers.

---

## 3. Dimension C — Frontend UI Consistency (Mantine v9 vs. Raw HTML)

Per `AGENTS.md §3.9` and `#881`, `web/src/` should converge on `@mantine/core` v9 primitives and `TcDataTable` rather than mixing raw `<button>`, `<select>`, `<input>`, and `<table>` elements.

- **Wave 1 (`Logs.tsx`, completed)**: Replaced all 14 raw HTML controls (`8 <button>`, `3 <select>`, `2 <input>`, `1 <table>`) in `Logs.tsx` with Mantine v9 `Anchor`, `Button`, `NativeSelect`, `TextInput`, `UnstyledButton`, and `Table` (plus `TcDataTable`), lowering repo-wide raw HTML outside allowed primitive wrappers (`TcDataTable`, `MantineEntityList`, `Modal`, `CursorPager`, `ConfirmDialog`) from **370** to **352** across **80** files (`190 <button>`, `42 <select>`, `118 <input>`, `2 <table>`).
- **Top remaining drift hotspots** (outside primitive wrappers):
  1. `web/src/pages/EntityEditor.tsx:1` — 20 raw (`8 <button>`, `12 <input>`)
  2. `web/src/components/FilterDialog.tsx:1` — 16 raw (`9 <button>`, `4 <select>`, `3 <input>`)
  3. `web/src/components/LandingRoutingPanel.tsx:1` — 14 raw (`5 <button>`, `3 <select>`, `6 <input>`)
  4. `web/src/pages/CreateReport.tsx:1` — 14 raw (`10 <button>`, `2 <select>`, `2 <input>`)
  5. `web/src/pages/maintenance/ImportConversions.tsx:1` — 13 raw (`11 <button>`, `1 <select>`, `1 <input>`)
  6. `web/src/pages/settings/CustomMetrics.tsx:1` — 10 raw (`3 <button>`, `3 <select>`, `4 <input>`)

**Ratchet enforcement**: `RAW_HTML_TOTAL_BASELINE = 352` in `ops/scripts/dev/check-arch-standards.mjs:68` fails the gate if raw HTML controls outside primitive wrappers increase.
