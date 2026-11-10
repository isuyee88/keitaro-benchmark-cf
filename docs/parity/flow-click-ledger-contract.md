# Flow Click Ledger Contract (#190)

This module provides a durable historical copy of Flow entry-click aggregates. It is deliberately separate from `flow-click-counts.ts`: that module remains a bounded, cached Analytics Engine read used by soft click filters.

## Scope

`rollupFlowClickHour` accepts a server-selected `resourceRole`, campaign ID and a UTC hour start. It reads one closed half-open interval `[hourStartUtc, hourStartUtc + 1 hour)` from the fixed `CLICK_AE` dataset and groups by `blob3` (the Flow ID). The query uses `COUNT()` only. Analytics SQL applies aggregate sampling automatically; the implementation never multiplies `_sample_interval`.

The function does not write on the click path. It rejects open or malformed hours, missing bindings, query failures, malformed responses and a `LIMIT 1001` overflow sentinel. A valid empty response is a completed zero hour; an absent or failed hour is unknown.

New source rollups are conservatively limited to hour starts within the last 31 days. This is this repository's backfill policy, not a claim that Cloudflare retains Analytics Engine data for only 31 days. An older source range returns `source_range_unavailable` before querying or allocating a receipt, so expired data cannot silently become a zero hour. Published ledger history remains readable indefinitely. Missing historical coverage outside the permitted source window stays unknown.

## Publication

Migration `0041_flow_click_ledger.sql` creates three append-oriented tables. A per-campaign/hour fence is allocated before reading Analytics Engine. The final snapshot rows, count groups and publication pointer are committed in one D1 batch. A delayed query whose fence has been superseded cannot replace the current pointer. A transport failure after the batch is reported as `publication_unknown`, because the caller cannot prove whether the transaction committed.

Each published snapshot includes query timing and Analytics SQL statistics. The module never updates a published snapshot: a later re-rollup appends a new snapshot and replaces the pointer. Migration 0041 does not install storage-level UPDATE/DELETE guards; independent SQL writers must not mutate ledger history. Existing `click_stats_hourly` rows are intentionally not imported or treated as evidence.

## Historical reads and coverage

`readFlowClickHistory` reads only published ledger snapshots. Coverage and Flow totals are fetched in one D1 batch so both statements observe the same publication pointers. It returns:

- `available` and a map only when every complete hour from `sinceHourUtc` through the cutoff is backed by a valid receipt;
- `partial` with `counts: null` when at least one hour is covered but another is missing or invalid;
- `unavailable` with `counts: null` when no requested hour is covered;
- a disjoint `[cutoff, untilIso)` tail for the caller to query from Analytics Engine.

Unknown historical gaps never become zero. The open tail is not included in the durable map. A caller may combine the durable map with a separately queried tail only after preserving this coverage and cutoff metadata.

## Cost and precision boundary

The ledger writes one bounded snapshot header plus one row per Flow group per closed-hour rerun. It does not write one D1 row per click. Values are Analytics Engine sampled estimates and may be fractional; they are suitable for historical display and soft limits, not a financial exact counter. `MAX_FLOW_CLICK_GROUPS` is 1000 per campaign/hour. A campaign exceeding that bound remains unavailable for the hour instead of publishing a truncated result.

## Limit-filter integration

`fetchFlowClickCounts` reads trailing one-hour and 24-hour counts in one request-level Analytics SQL query. It no longer queries the retained dataset as `all_time`. When the caller supplies `lifetimeFlows`, each entry carries its actual D1 `created_at` projected through the complete Flow KV snapshot. Old snapshots without that boundary supply an empty value and remain unknown. Deployment time is never a substitute.

The permanent read rounds each creation boundary down to its first hour and validates every complete hour through the current-hour cutoff. Each Flow is checked independently, so an older Flow's coverage gap does not hide a fully covered newer Flow. Requests are chunked into at most 40 boundaries and 84 bound parameters per statement, and all chunks execute in one D1 batch. The live query supplies the disjoint current-hour tail. Only a complete history plus a validated tail produces a numeric `all_time`; missing/corrupt coverage, unavailable D1, invalid creation dates and totals contradicting the trailing 24-hour count produce `null`.

Every requested lifetime Flow has an explicit result, including Flows absent from the live query. The fallback constant also uses `all_time: null`; it cannot turn a missing result into a historical zero. Short-window-only requests do not access D1 or require permanent coverage. The five-second cache is scoped by dataset, Campaign and the exact sorted lifetime boundaries. All reads, including the cache, share the existing 1500 ms request deadline. These remain sampled soft limits.

## Existing Cron integration

The existing scheduled entry invokes ledger work on UTC minute seven. No extra Cron trigger is added. Default work is at most two Campaigns and six hours per Campaign, with one 15-second budget covering KV, D1 scheduling reads and rollup calls. A dataset-scoped KV cursor rotates Campaign pages and advances before each Campaign's work, so a repeatedly slow Campaign does not block all later IDs. Cursor progress never proves coverage.

The scheduler uses the earliest actual creation time among each nonarchived Campaign's nonarchived Flows. It reprocesses up to three recent closed hours and spends the remaining allowance on the oldest missing hours inside the conservative 31-day source window. It never queries before that permitted window or publishes a known-zero receipt for expired prehistory. Backfill may require multiple runs; gaps that expire before recovery stay unknown. Archived objects are excluded from automatic scheduling. No remote test data is deleted.

## Local verification

On 2026-11-10, the seven focused ledger/counter/Cron files passed 106 tests using real SQLite migration fixtures and bounded source mocks. Combined V8 coverage was 92.38% statements, 90.63% branches, 96.61% functions and 95.5% lines; the new lifetime reader reached 100% and scheduler branches reached 88.52%. Typecheck, changed-file ESLint and `git diff --check` passed. These are local results; Preview SQL execution, route/browser integration and production acceptance remain separate release evidence.
