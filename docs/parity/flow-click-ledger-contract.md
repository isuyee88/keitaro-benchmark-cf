# Flow Click Ledger Contract (#190)

This module provides a durable historical copy of Flow entry-click aggregates. It is deliberately separate from `flow-click-counts.ts`: that module remains a bounded, cached Analytics Engine read used by soft click filters.

## Scope

`rollupFlowClickHour` accepts a server-selected `resourceRole`, campaign ID and a UTC hour start. It reads one closed half-open interval `[hourStartUtc, hourStartUtc + 1 hour)` from the fixed `CLICK_AE` dataset and groups by `blob3` (the Flow ID). The query uses `COUNT()` only. Analytics SQL applies aggregate sampling automatically; the implementation never multiplies `_sample_interval`.

The function does not write on the click path. It rejects open or malformed hours, missing bindings, query failures, malformed responses and a `LIMIT 1001` overflow sentinel. A valid empty response is a completed zero hour; an absent or failed hour is unknown.

New source rollups are conservatively limited to hour starts within the last 31 days. This is this repository's backfill policy, not a claim that Cloudflare retains Analytics Engine data for only 31 days. An older source range returns `source_range_unavailable` before querying or allocating a receipt, so expired data cannot silently become a zero hour. Published ledger history remains readable indefinitely. Missing historical coverage outside the permitted source window stays unknown.

## Publication

Migration `0041_flow_click_ledger.sql` creates three append-oriented tables. A per-campaign/hour fence is allocated before reading Analytics Engine. The final snapshot rows, count groups and publication pointer are committed in one D1 batch. A delayed query whose fence has been superseded cannot replace the current pointer. A transport failure after the batch is reported as `publication_unknown`, because the caller cannot prove whether the transaction committed.

Each published snapshot includes query timing and Analytics SQL statistics. Snapshot rows are immutable; a later re-rollup creates a new fence and pointer. Existing `click_stats_hourly` rows are intentionally not imported or treated as evidence.

## Historical reads and coverage

`readFlowClickHistory` reads only published ledger snapshots. Coverage and Flow totals are fetched in one D1 batch so both statements observe the same publication pointers. It returns:

- `available` and a map only when every complete hour from `sinceHourUtc` through the cutoff is backed by a valid receipt;
- `partial` with `counts: null` when at least one hour is covered but another is missing or invalid;
- `unavailable` with `counts: null` when no requested hour is covered;
- a disjoint `[cutoff, untilIso)` tail for the caller to query from Analytics Engine.

Unknown historical gaps never become zero. The open tail is not included in the durable map. A caller may combine the durable map with a separately queried tail only after preserving this coverage and cutoff metadata.

## Cost and precision boundary

The ledger writes one bounded snapshot header plus one row per Flow group per closed-hour rerun. It does not write one D1 row per click. Values are Analytics Engine sampled estimates and may be fractional; they are suitable for historical display and soft limits, not a financial exact counter. `MAX_FLOW_CLICK_GROUPS` is 1000 per campaign/hour. A campaign exceeding that bound remains unavailable for the hour instead of publishing a truncated result.

Production integration must schedule this module from the existing Cron落点 and must select the historical start from the Flow/Campaign creation boundary. It must not infer coverage from deployment time, retained AE rows, or a missing row.
