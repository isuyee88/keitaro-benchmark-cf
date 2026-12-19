# Web Performance (CF Native RUM) Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrate Cloudflare Web Analytics (RUM) Core Web Vitals (`ttfbP75`, `lcpP75`, `clsP75`, `inpP75`, `fcpP75`, `rumSamples`) into D1 (`rum_vitals_hourly`) via hourly Cron sync and surface them—alongside existing 302 `ttbAvg`—across `Trends`, `Create Report`, `Campaigns`/`Landings` entity lists, and `Dashboard`, while reserving Phase 2 contracts for `landing-site` and `EMDASH`.

**Architecture:** An hourly Cron job (`src/lib/cf-rum-sync.ts`) queries Cloudflare GraphQL `rumWebVitalsEventsAdaptiveGroups` (3h lookback), converts microseconds to milliseconds, attributes `(request_host, request_path)` and `/c/:id` to `campaign_id`/`landing_id`, and upserts into `rum_vitals_hourly`. A single D1 query/weighted-aggregation module (`src/lib/rum-vitals-query.ts`) feeds `report-over.ts`, `report.ts`, `stats-range.ts`, `stats-summary.ts`, and `dashboard.ts`, with full outer join on time buckets beyond 90-day `AE_RETENTION_DAYS` and RUM-only capability gating for `rumHost`/`rumPath`.

**Tech Stack:** Cloudflare Workers (Hono, D1, Cron), TypeScript, Zod, Vitest, React 19 + Mantine 9 + Tailwind 4.

**Spec:** [2026-12-16-web-performance-rum-design.md](file:///d:/suyee/affiliate/track/docs/superpowers/specs/2026-12-16-web-performance-rum-design.md)

## Global Constraints

- D1 access MUST go exclusively through `src/infra/db/` (no raw `.prepare()` / `.batch()`).
- D1 migrations are expand-only; next migration number is `0080` (`migrations/0080_rum_vitals_hourly.sql`).
- Do NOT touch `/c` 302 hot-path sync DB reads or `CLICK_AE` 20-blob schema.
- Do NOT add `RUM_AE` or `RUM_RATE_LIMITER` bindings to `wrangler.jsonc` in Phase 1 (Phase 2 only).
- Admin endpoints MUST stay under `requireAdmin` in `src/app.ts` / `src/routes/`.
- Frontend quantile/average metrics (`ttfbP75`, `lcpP75`, `clsP75`, `inpP75`, `fcpP75`, `ttbAvg`) MUST return `null` in `Totals` rows (never summed).
- New UI controls/columns must pass `npm run lint` (`check-design-gates`, `check-ux-gates`, `check-backend-gates`) and `npm run typecheck`.

## Review Focus

- **CF GraphQL negative sentinel / missing quantiles**: CF returns negative numbers (e.g. `-1`) when a quantile has insufficient samples; must normalize to `null`, never `0` or negative ms.
- **Microsecond → millisecond conversion**: Time-based CF RUM quantiles are in microseconds (`µs`), while `cls_p75` is dimensionless; `cf-rum-sync.ts` must divide time metrics by `1000` (`Math.round(v / 1000)`) and leave `cls_p75` unscaled.
- **Zero-sample weighted division**: When all matching `rum_vitals_hourly` rows have `samples = 0` or `metric IS NULL`, `loadRumVitalsMetrics()` must return `undefined` (not `NaN` or `0`).
- **>90-day time-series full outer join**: When `since` is >90 days ago, `loadTimeSeriesOverReport` must still emit buckets from `rum_vitals_hourly` even when `CLICK_AE` returns 0 rows.
- **`rumHost`/`rumPath` capability gating**: Selecting `rumHost` or `rumPath` in `Create Report` must disable conversion/click/cost metrics (`—`) and block incompatible AE-only dimensions/filters in both backend validation and `shared/report-capabilities.ts`.

---

### Task 1: D1 Migration & Shared Phase 2 Contract (`0080_rum_vitals_hourly.sql` + `shared/rum-contract.ts`)

**Files:**
- Create: `migrations/0080_rum_vitals_hourly.sql`
- Create: `shared/rum-contract.ts`
- Test: `shared/rum-contract.test.ts`

**Interfaces:**
- Produces:
  - D1 table `rum_vitals_hourly` (`hour_utc`, `source_kind`, `request_host`, `request_path`, `campaign_id`, `landing_id`, `country`, `device`, `browser`, `samples`, `ttfb_p50_ms`, `ttfb_p75_ms`, `lcp_p75_ms`, `cls_p75`, `inp_p75_ms`, `fcp_p75_ms`, `updated_at`)
  - `RumVitalsMetrics` type (`ttfbP50?`, `ttfbP75?`, `lcpP75?`, `clsP75?`, `inpP75?`, `fcpP75?`, `rumSamples?`)
  - `LpRumPayloadV1` Zod schema & type in `shared/rum-contract.ts` (Phase 2 reservation for `landing-site` & `EMDASH`)

- [ ] **Step 1: Write the failing test**

Create `shared/rum-contract.test.ts` testing `LpRumPayloadV1Schema.safeParse` for:
- valid `landing-site` payload (`sourceKind: "lp_beacon"`, `v: 1`, `host`, `path`, `dwellMs: 4200`, `maxScrollPct: 80`, `isHardBounce: false`, `isEngaged: true`, `ctaClicked: true`, `ttfbMs: 120`, `lcpMs: 1100`, `cls: 0.02`)
- valid `EMDASH` cross-origin payload with `siteKey`
- invalid version (`v: 2`) or out-of-range `maxScrollPct: 150` rejected.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run shared/rum-contract.test.ts`
Expected: FAIL (module `./rum-contract` not found).

- [ ] **Step 3: Create `migrations/0080_rum_vitals_hourly.sql` and `shared/rum-contract.ts`**

- Write `migrations/0080_rum_vitals_hourly.sql` with exact DDL from spec §4.1 (`PRIMARY KEY (hour_utc, source_kind, request_host, request_path, country, device, browser)` + 3 partial/composite indexes).
- Write `shared/rum-contract.ts` exporting `RumVitalsMetrics`, `RumSourceKind` (`"cf_rum" | "lp_beacon" | "auto"`), `RUM_METRIC_KEYS`, and `LpRumPayloadV1Schema` / `LpRumPayloadV1`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run shared/rum-contract.test.ts`
Expected: PASS (3/3).

- [ ] **Step 5: Commit**

```bash
git add migrations/0080_rum_vitals_hourly.sql shared/rum-contract.ts shared/rum-contract.test.ts
git commit -m "feat(rum): add 0080_rum_vitals_hourly migration and shared Phase 2 contract"
```

---

### Task 2: Cloudflare GraphQL RUM Sync & Attribution (`src/lib/cf-rum-sync.ts` + `src/cron.ts`)

**Files:**
- Create: `src/lib/cf-rum-sync.ts`
- Modify: `src/cron.ts` (wire hourly `syncCfRumVitals` under `runWithTimeout`)
- Test: `src/lib/cf-rum-sync.test.ts`

**Interfaces:**
- Consumes: `migrations/0080_rum_vitals_hourly.sql`, `src/infra/db/` (`execute`, `queryAll`), `src/lib/domain-orchestration.ts` credential env pattern (`CF_API_TOKEN | CF_DOMAIN_TOKEN | CLOUDFLARE_API_TOKEN`, `CF_ACCOUNT_ID | CLOUDFLARE_ACCOUNT_ID`).
- Produces:
  - `syncCfRumVitals(env: Env, hours: string[], opts?: { fetchFn?: typeof fetch }): Promise<{ attempted: boolean; skippedReason?: string; fetchedRows: number; upsertedRows: number }>`
  - `normalizeRumMetricMs(us: number | null | undefined): number | null`
  - `normalizeRumCls(val: number | null | undefined): number | null`

- [ ] **Step 1: Write the failing tests in `src/lib/cf-rum-sync.test.ts`**

Cover:
1. Skips gracefully (`attempted: false`, `skippedReason: "missing_credentials"`) when `CF_API_TOKEN` / `CF_ACCOUNT_ID` absent, or `"disabled"` when `CF_RUM_SYNC_ENABLED === "off"`.
2. Converts CF GraphQL microseconds (`timeToFirstByteP50: 150000`, `timeToFirstByteP75: 320400`, `largestContentfulPaintP75: 1850000`, `interactionToNextPaintP75: -1`, `firstContentfulPaintP75: 900000`) → `150`, `320`, `1850`, `null`, `900`, and `cumulativeLayoutShiftP75: 0.085` → `0.085` (negative → `null`).
3. Attributes `/c/<campaignId>` paths directly to `campaign_id`, and attributes `(request_host, request_path)` matching D1 `domains`/`landings` to `landing_id` (and `campaign_id` when uniquely linked), while keeping unmatched `(request_host, request_path)` with `''`.
4. Idempotent upsert into `rum_vitals_hourly` (re-running same hour updates metrics without duplicating rows).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/cf-rum-sync.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/lib/cf-rum-sync.ts` and wire into `src/cron.ts`**

- Implement `syncCfRumVitals` using `src/infra/db/` (`queryAll` / `batch`) and `fetch("https://api.cloudflare.com/client/v4/graphql", ...)`.
- Normalize `country` (uppercase 2-char), `device` (`Desktop`/`Mobile`/`Tablet`/`Other`), `browser`.
- In `src/cron.ts`, invoke `syncCfRumVitals(env, hours)` in the hourly block wrapped in `runWithTimeout(..., cronTaskTimeoutMs(env), "cf-rum-sync")` with try/catch logging `event: "cf-rum-sync"`.

- [ ] **Step 4: Run tests**

Run: `npx vitest run src/lib/cf-rum-sync.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/cf-rum-sync.ts src/lib/cf-rum-sync.test.ts src/cron.ts
git commit -m "feat(rum): add hourly Cloudflare GraphQL RUM sync and attribution"
```

---

### Task 3: Unified D1 RUM Query & Weighted Aggregation (`src/lib/rum-vitals-query.ts`)

**Files:**
- Create: `src/lib/rum-vitals-query.ts`
- Test: `src/lib/rum-vitals-query.test.ts`

**Interfaces:**
- Consumes: `rum_vitals_hourly`, `shared/rum-contract.ts` (`RumVitalsMetrics`, `RumSourceKind`), `src/infra/db/` (`queryAll`, `queryOne`).
- Produces:
  - `loadRumVitalsSummary(db: D1Database, params: { since: string; until?: string; campaignId?: string; landingId?: string; sourceKind?: RumSourceKind }): Promise<RumVitalsMetrics>`
  - `loadRumVitalsByBucket(db: D1Database, params: { since: string; until: string; bucket: "year" | "month" | "week" | "weekday" | "day" | "hour"; filters?: Record<string, string>; sourceKind?: RumSourceKind }): Promise<Map<string, RumVitalsMetrics>>`
  - `loadRumVitalsGrouped(db: D1Database, params: { since: string; until: string; dimensions: string[]; filters?: Record<string, string>; sourceKind?: RumSourceKind }): Promise<Array<{ key: Record<string, string>; metrics: RumVitalsMetrics }>>`

- [ ] **Step 1: Write the failing tests in `src/lib/rum-vitals-query.test.ts`**

Cover:
1. `samples`-weighted average across multiple rows (e.g., 100 samples @ 200ms + 300 samples @ 600ms → `500`ms) while ignoring rows where the metric is `NULL` (only weighting over rows with non-null metric).
2. Returns `{}` / `undefined` fields when `samples = 0` or all metrics `NULL` (never `NaN` or `0`).
3. `loadRumVitalsByBucket` groups accurately by `hour`, `day`, `weekday`, `month`.
4. `loadRumVitalsGrouped` supports `campaignId`, `landingId`, `country`, `device`, `browser`, `rumHost`, `rumPath` and filters.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/rum-vitals-query.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/lib/rum-vitals-query.ts`**

Use `SUM(metric * samples) * 1.0 / NULLIF(SUM(CASE WHEN metric IS NOT NULL THEN samples ELSE 0 END), 0)` in D1 SQL via `src/infra/db/`, rounding ms fields with `Math.round` and `clsP75` to 3 decimals.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/rum-vitals-query.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/rum-vitals-query.ts src/lib/rum-vitals-query.test.ts
git commit -m "feat(rum): add weighted D1 RUM vitals query and aggregation helpers"
```

---

### Task 4: Report Capabilities, >90d Outer Join, & `rumHost`/`rumPath` Backend Integration

**Files:**
- Modify: `shared/report-capabilities.ts`
- Modify: `shared/option-registry.ts` (register `rumHost`, `rumPath` dimensions if needed)
- Modify: `src/lib/report.ts` (add optional `ttfbP75`, `lcpP75`, `clsP75`, `inpP75`, `fcpP75`, `rumSamples` to `ReportRow` / `TimeSeriesPoint`)
- Modify: `src/lib/report-over.ts` (merge `loadRumVitalsByBucket` with full outer join beyond `AE_RETENTION_DAYS`, merge `loadRumVitalsGrouped` into dimension & grouped reports)
- Modify: `src/routes/report.ts` (route `rumHost` / `rumPath` queries directly to `loadRumVitalsGrouped` in RUM-only mode; validate incompatible AE-only dims/filters)
- Test: `src/routes/report-rum.test.ts`, `shared/report-capabilities.test.ts`

**Interfaces:**
- Consumes: `src/lib/rum-vitals-query.ts`, `shared/rum-contract.ts`.
- Produces:
  - `hasClickMetrics(dimensions, filters)` / `isRumOnlyQuery(dimensions, filters)` in `shared/report-capabilities.ts`
  - Extended `ReportRow` & `TimeSeriesPoint` with `RumVitalsMetrics`
  - `/api/report` & `/api/report/timeseries` & `/api/report/dimension` returning RUM vitals + `ttbAvg`

- [ ] **Step 1: Write the failing tests**

- In `shared/report-capabilities.test.ts`: `isRumOnlyQuery(["rumHost"]) === true`, `isReportMetricAvailable("clicks", true, null, { rumOnly: true }) === false`, `isReportMetricAvailable("lcpP75", false, null, { rumOnly: true }) === true`.
- In `src/routes/report-rum.test.ts`:
  1. Time-series query spanning >90 days returns D1 RUM buckets for >90d range even when `CLICK_AE` returns 0 rows.
  2. Grouped report with `dimensions: ["rumHost", "rumPath"]` returns D1 RUM rows without querying `CLICK_AE`, and rejects `dimensions: ["rumHost", "offerId"]` with `400`.
  3. Standard grouped report (`dimensions: ["campaignId"]`) merges `ttfbP75`, `lcpP75`, `clsP75`, `inpP75`, `fcpP75` onto matching campaign rows.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run shared/report-capabilities.test.ts src/routes/report-rum.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement capability gating, `report-over.ts` outer join, and `report.ts` RUM-only routing**

- Update `shared/report-capabilities.ts` and `shared/option-registry.ts`.
- Update `src/lib/report-over.ts` so `loadTimeSeriesOverReport` queries `loadRumVitalsByBucket` with untruncated `requestedSince` and performs a full outer join on bucket keys, and `loadDimensionOverReport` merges `loadRumVitalsGrouped`.
- Update `src/routes/report.ts` for `/group` to support `rumOnly` mode when `rumHost`/`rumPath` is selected and merge RUM vitals on shared dimensions (`campaignId`, `landingId`, `country`, `device`, `browser`).

- [ ] **Step 4: Run tests**

Run: `npx vitest run shared/report-capabilities.test.ts src/routes/report-rum.test.ts src/routes/report.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add shared/report-capabilities.ts shared/report-capabilities.test.ts shared/option-registry.ts src/lib/report.ts src/lib/report-over.ts src/routes/report.ts src/routes/report-rum.test.ts
git commit -m "feat(report): integrate RUM vitals into Trends and Create Report with >90d outer join and rumHost/rumPath mode"
```

---

### Task 5: Entity Stats (`Campaigns` / `Landings`) & `Dashboard` Backend Integration

**Files:**
- Modify: `src/lib/stats-range.ts` (merge `loadRumVitalsGrouped` by `campaignId` / `landingId` into entity stats rows)
- Modify: `src/lib/stats-summary.ts` (merge `loadRumVitalsSummary` into summary response)
- Modify: `src/routes/dashboard.ts` (include `rumVitals` summary + `ttbAvg` & RUM vitals in `dashboard-bootstrap` time series)
- Test: `src/routes/dashboard-rum.test.ts`

**Interfaces:**
- Consumes: `src/lib/rum-vitals-query.ts`.
- Produces:
  - Entity stats objects (`campaigns`, `landings`) populated with `ttfbP75`, `lcpP75`, `clsP75`, `inpP75`, `fcpP75`, `rumSamples`
  - `/api/dashboard/bootstrap` summary & time-series points including Web Performance metrics + `ttbAvg`

- [ ] **Step 1: Write the failing test in `src/routes/dashboard-rum.test.ts`**

Test that:
1. `/api/dashboard/bootstrap` returns `summary.ttfbP75`, `summary.lcpP75`, `summary.clsP75`, `summary.ttbAvg` and time-series points carry RUM fields.
2. Entity stats for `campaigns` and `landings` include `lcpP75` / `ttfbP75` when `rum_vitals_hourly` has matching rows.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/routes/dashboard-rum.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement backend merges in `stats-range.ts`, `stats-summary.ts`, and `dashboard.ts`**

- Add `loadRumVitalsGrouped` lookup for `campaign` / `landing` entity stats in `src/lib/stats-range.ts`.
- Add `loadRumVitalsSummary` to `src/lib/stats-summary.ts` and `src/routes/dashboard.ts`.

- [ ] **Step 4: Run tests**

Run: `npx vitest run src/routes/dashboard-rum.test.ts src/routes/dashboard.test.ts src/routes/stats.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/stats-range.ts src/lib/stats-summary.ts src/routes/dashboard.ts src/routes/dashboard-rum.test.ts
git commit -m "feat(dashboard,stats): expose RUM vitals in entity stats and dashboard bootstrap"
```

---

### Task 6: Frontend Catalog, Entity Lists, `Trends`, `CreateReport`, & `Dashboard` UI

**Files:**
- Modify: `web/src/lib/report.ts` (add RUM fields to `ReportRow` & `TimeSeriesPoint`)
- Modify: `web/src/lib/report-catalog.ts` (register `ttfbP75`, `lcpP75`, `clsP75`, `inpP75`, `fcpP75`, `rumSamples` with CWV thresholds)
- Modify: `web/src/lib/entity-metrics.ts` (formatters + `null` in `totalsText` for all 5 quantile metrics)
- Modify: `web/src/lib/entity-ui.ts` (add `ttfbP75`, `lcpP75`, `clsP75`, `inpP75`, `fcpP75` to `campaigns` & `landings` with `defaultVisible: false`)
- Modify: `web/src/lib/column-auto-width.ts`, `web/src/locales/zh-CN.json`, `web/src/locales/en-US.json`
- Modify: `web/src/pages/Trends.tsx`, `web/src/pages/CreateReport.tsx`, `web/src/pages/Dashboard.tsx`
- Test: `web/src/lib/entity-metrics.test.ts`, `web/src/lib/report-catalog.test.ts`

**Interfaces:**
- Consumes: `shared/report-capabilities.ts`, `shared/rum-contract.ts`, backend API responses from Tasks 4–5.
- Produces: Complete Web Performance UI across `Trends`, `Create Report`, `Campaigns`/`Landings` entity tables, and `Dashboard` summary card + chart metric selector.

- [ ] **Step 1: Write failing unit tests in `web/src/lib/entity-metrics.test.ts` and `web/src/lib/report-catalog.test.ts`**

Assert:
1. `totalsText` returns `null` for `ttfbP75`, `lcpP75`, `clsP75`, `inpP75`, `fcpP75`.
2. `clsP75` formats with 3 decimals (`0.085`), ms metrics format as integer ms, missing values format as `—`.
3. `report-catalog.ts` exposes all 6 RUM keys and `rumHost`/`rumPath` capability gating disables click/conversion columns.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run web/src/lib/entity-metrics.test.ts web/src/lib/report-catalog.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement frontend catalog, formatters, entity columns, and page integrations**

- Update `report.ts`, `report-catalog.ts`, `entity-metrics.ts`, `entity-ui.ts`, `column-auto-width.ts`, and locale JSONs.
- Update `Trends.tsx` (chart metric selector + table columns + CSV export), `CreateReport.tsx` (`rumHost`/`rumPath` capability notice & column disabling + CSV export), and `Dashboard.tsx` (Web Performance summary strip with `TTB Avg`, `TTFB P75`, `LCP P75`, `CLS P75` + chart metric option).
- Ensure all new interactive controls meet `>= 36px` height and zero horizontal overflow (`check-design-gates` / `check-ux-gates`).

- [ ] **Step 4: Run unit tests, lint, and typecheck**

Run:
- `npx vitest run web/src/lib/entity-metrics.test.ts web/src/lib/report-catalog.test.ts`
- `npm run lint`
- `npm run typecheck`
Expected: All PASS with exit code 0.

- [ ] **Step 5: Commit & update `docs/README.md`**

Add spec and plan links to `docs/README.md`, then commit:
```bash
git add web/ docs/README.md
git commit -m "feat(web): integrate Web Performance metrics across Trends, Create Report, Entity Lists, and Dashboard"
```

---

## Self-Review

1. **Spec coverage**:
   - `migrations/0080_rum_vitals_hourly.sql` + `source_kind` → Task 1
   - `shared/rum-contract.ts` (`LpRumPayloadV1` for `landing-site` & `EMDASH`) → Task 1
   - `cf-rum-sync.ts` (3h lookback, µs→ms, negative→null, attribution, `src/cron.ts`) → Task 2
   - `rum-vitals-query.ts` (`samples`-weighted aggregation) → Task 3
   - `Trends` + `Create Report` (>90d outer join + `rumHost`/`rumPath` RUM-only mode) → Task 4 & Task 6
   - `Campaigns` & `Landings` entity lists + `Dashboard` → Task 5 & Task 6
2. **Type consistency**: `RumVitalsMetrics`, `ttfbP75`, `lcpP75`, `clsP75`, `inpP75`, `fcpP75`, `rumSamples`, `rumHost`, `rumPath` are consistent across all 6 tasks.
3. **Review Focus coverage**: Every item in Review Focus has an explicit test in Tasks 2, 3, 4, and 6.
