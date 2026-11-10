# Progression metrics and controlled capture

Issue #246 B1 established the `progression.v1` contract, isolated Analytics Engine
bindings, a bounded query health check and a Preview-only synthetic probe. That
infrastructure diagnostic does not enable or report business scope capture;
its responses retain `captureState: "not_enabled"`.

The Campaign/Flow integration adds server-side independent Landing/Offer
observations, immutable runtime versions and primary D1 capture epochs. No scope
is enabled automatically. Entry `CLICK_AE`, costs and uniqueness remain separate
from progression. A successful probe is infrastructure evidence, not completion
of Landing/Offer business metrics. Permanent business hourly rollups and live
acceptance remain outstanding under #104.

## Dataset and environment boundaries

| Worker `ENVIRONMENT` | `PROGRESSION_AE` dataset | Status GET | Probe POST |
| --- | --- | --- | --- |
| `prod` | `keitaro_progression_events` | Read-only SQL | Authenticated 404 before binding access |
| `staging` | `keitaro_progression_events` | Read-only SQL | Authenticated 404 before binding access |
| `preview` | `keitaro_progression_events_preview` | Read-only SQL; optional `probe_id` | Exactly two fixed synthetic points |
| Missing or any other value | None selected | 503 `environment_unknown` | Authenticated 404 before binding access |

Staging and production share the existing Worker and resources. Staging is not an
isolated experiment environment. Preview redeclares both Analytics Engine bindings;
`CLICK_AE` remains `keitaro_click_events` / `keitaro_click_events_preview`.
`ANALYTICS_SQL` keeps its existing account-scoped Worker binding. No account token,
account identifier or browser input chooses a dataset. The two progression names
are compile-time constants shared by the configuration tests and query helper.

The configuration test proves the declared separation. A real Preview probe and
query are still required to prove deployed binding access, account entitlement,
dataset materialization and eventual visibility.

## Versioned contract

`shared/progression-contract.ts` is the strict source schema. Changing a physical
slot's meaning requires a new schema version. `encodeProgressionEvent()` validates
the complete object and returns new arrays without truncating or mutating input.
Unknown properties reject the whole event with the generic message
`invalid progression event`; no rejected values are included in the error.

| Field | Allowed value / meaning |
| --- | --- |
| `schema` | Literal `progression.v1` |
| `kind` | `landing_view` or `offer_visit` |
| `eventId` | UUID identifying an observation; not an Analytics Engine deduplication key |
| `clickId` | Internal entry UUID; never the signed Ct3 token |
| `campaignId`, `flowId` | Positive decimal string, at most 20 digits, no leading zero |
| `flowSchemaRevision` | Published Flow schema UUID, or the exact historical sentinel `legacy`; never a Flow ID or numeric revision |
| `landingId`, `actualOfferId`, `sourceId` | Same bounded internal ID or empty string where allowed |
| `occurredAt` | Canonical UTC `Date.toISOString()` string; server response preparation time |
| `selectionStage` | `before` or `after`, from the decision snapshot |
| `captureGeneration` | 1–128 ASCII characters matching `[A-Za-z0-9:_-]`; separate from flow revision |
| `responseKind` | `html`, `http301`, `http302`, `meta` or `js` |
| `country` | Empty or two uppercase ASCII letters |
| `device` | Empty, `unknown`, `desktop`, `mobile`, `tablet` or `bot` |
| `os`, `browser` | At most 64 ASCII characters, matching `[A-Za-z0-9 ._-]`; normalized machine labels |
| `fromLanding` | Boolean indicating whether an actual outbound was reached through a Landing |

Flow schema writes in `src/lib/flow-drafts.ts` generate `crypto.randomUUID()` when
the schema changes. `src/lib/flow-config.ts` publishes that revision unchanged.
Migration `0033_flow_independent_drafts.sql` and historical snapshot mapping use
the exact sentinel `legacy` for flows without a versioned schema. Preserve this
sentinel as an explicitly unknown historical revision: it cannot identify a
particular immutable schema or distinguish successive historical configurations.
Do not replace it with a Flow ID, a counter or a newly invented UUID. The encoder
requires an explicit UUID or `legacy`; missing, numeric and arbitrary values fail
before a write. The runtime producer uses the revision from its immutable decision
snapshot, with separate acceptance for stale or missing snapshot handling.

A `landing_view` requires a Landing ID, empty actual Offer ID, `html`, and
`fromLanding: false`. An `offer_visit` requires an actual Offer ID and an outbound
response kind. Its `fromLanding` must match whether a Landing ID is present.
For runtime producers, Before selection alone is not an Offer visit; a
Landing event's Offer slot stays empty even if selection has already happened.

This contract describes server observations of prepared responses. It does not
prove browser rendering, target receipt or completed navigation. Source/dimension
values must come from normalized server context, not arbitrary sub-ID fields.
No URL, destination, token, cookie, IP, raw user-agent, arbitrary metadata, money
or unique flag is accepted. Capture enablement requires the independent release
admission and scope controls described below.

## Physical Analytics Engine layout

| Slot | Value |
| --- | --- |
| `index1` | `campaignId` |
| `blob1` | `schema` |
| `blob2` | `kind` |
| `blob3` | `eventId` |
| `blob4` | `clickId` |
| `blob5` | `flowId` |
| `blob6` | `landingId` |
| `blob7` | `actualOfferId` |
| `blob8` | `sourceId` |
| `blob9` | `occurredAt` |
| `blob10` | `flowSchemaRevision` |
| `blob11` | `selectionStage` |
| `blob12` | `captureGeneration` |
| `blob13` | `responseKind` |
| `blob14` | `country` |
| `blob15` | `device` |
| `blob16` | `os` |
| `blob17` | `browser` |
| `blob18`–`blob20` | Reserved, not emitted |
| `double1` | Constant 1 |
| `double2` | `fromLanding` as 0 or 1 |
| `double3`–`double20` | Reserved, not emitted |

The bounded ASCII fields keep this payload below 4 KiB and the index at most 20
bytes. Cloudflare currently permits 20 blobs, 20 doubles, one index, 16 KiB total
blobs and a 96-byte index. One writer call submits one point without waiting or
retrying. `writeDataPoint()` returns `void`; returning from it is not an ingestion
receipt. Analytics Engine may sample events; event IDs do not establish exactly-once
delivery, and absence from a query does not prove loss. Retention is currently
three months; this foundation adds no persistent audit ledger.

## Authenticated status endpoint

`GET /api/admin/analytics/progression/status`

Use the existing administrator Bearer authentication. No request body is needed.
All responses use `Cache-Control: no-store`. The only allowed query parameter is
one `probe_id=<UUID>`, and only in Preview. Unknown keys, duplicate IDs, invalid
UUIDs and any prod/staging probe ID return 400 `invalid_query` before SQL or AE
access. Do not put credentials into the URL.

Each accepted request uses the existing admin rate limiter with the dedicated
`analytics-progression` key, at the configured 10 requests per 60 seconds. This key
is separate from login; it is shared by status/probe requests. Rate limiting is an
operational bound, not a globally exact quota. Denial returns 429
`rate_limited` and `Retry-After: 60`; limiter failure returns 503
`limiter_unavailable`, with no query/write.

The helper requires both progression and SQL binding shapes, then performs one
parameterized aggregate SELECT over the fixed five-minute interval
`[checkedAt - 5 minutes, checkedAt)`. It filters `blob1=progression.v1` and the two
known event kinds, and returns at most one aggregate row. Optional Preview probing
adds `blob12=probe:<UUID>`. No caller time range, SQL, dataset, dimensions or
pagination is accepted. Normal status returns readiness metadata without counts
or individual event rows.

The schema-qualified table is `events.analyticsEngine."<fixed dataset>"`.
The Worker SQL binding supplies account scope; the query has no `accountTag`,
`scope` or `FORMAT`. Analytics SQL applies sample weights to COUNT/SUM itself, so
this query does not multiply `_sample_interval`. This differs from the separate
native Analytics Engine HTTP SQL API.

Example of an actual successful empty query:

```json
{
  "ok": true,
  "captureState": "not_enabled",
  "datasetRole": "production",
  "schema": "progression.v1",
  "checkedAt": "2026-11-10T00:05:00.000Z",
  "window": {
    "since": "2026-11-10T00:00:00.000Z",
    "until": "2026-11-10T00:05:00.000Z"
  },
  "queryState": "ready",
  "reason": null,
  "workerVersion": { "id": "deployed-version-id", "tag": "release-tag", "timestamp": "deployment-time" }
}
```

`workerVersion` is `null` if version metadata is absent; otherwise only the
platform's `id`, `tag` and `timestamp` are projected. `ready` always follows a real
successful query and valid response envelope, including a genuine zero aggregate.
A missing/empty envelope never becomes a fabricated zero. Validation requires
exactly one data row, `rows=1`, finite nonnegative statistics and aggregate values,
and consistency between the total and the two kind aggregates. SQL null sums
become zero only when COUNT explicitly equals zero.

The helper waits at most 4 seconds and never retries or caches success. Its timeout
bounds the HTTP wait; the binding has no cancellation API, so the in-flight query
may finish later. `LIMIT 1` bounds output rows, while the fixed time window bounds
the scan period; neither promises a fixed scan cost.

## Preview-only probe

`POST /api/admin/analytics/progression/probe`

The authenticated Preview endpoint accepts no query string and no body, even an
empty JSON object. A transport-created zero-byte stream is allowed only after
confirmed EOF. Positive or invalid `Content-Length` rejects before body access;
declared zero, missing length and chunked transfer still validate actual bytes.
Verification permits at most eight reads and one second total, with no whole-body
buffering. Any content, invalid chunk, read failure, missing EOF or timeout returns
400 before limiter/writer/query access. Reader cancellation is not awaited. The
prod/staging/unknown-environment 404 occurs before body access.

It generates separate probe, shared synthetic click and shared
synthetic Flow schema revision UUIDs, then submits one `landing_view` and one
`offer_visit` with different event UUIDs. Both points preserve that same revision;
it is independent of their Flow ID and capture generation. Reserved references:

| Reference | Reserved value |
| --- | --- |
| Campaign | `24600000000000000001` |
| Flow | `24600000000000000002` |
| Landing | `24600000000000000003` |
| Offer | `24600000000000000004` |
| Flow schema revision | Generated UUID shared by the two synthetic events |
| Capture generation | `probe:<generated UUID>` |

These are not real Campaign/Flow decisions. The probe never writes `CLICK_AE`, D1
or KV and never performs an SQL query. Its 202 response includes:

```json
{
  "ok": true,
  "probeId": "63bbce50-868b-4a2b-b02f-a44b9ddedbd0",
  "pointsSubmitted": 2,
  "ingestion": "unconfirmed",
  "captureState": "not_enabled",
  "workerVersion": null
}
```

After 202, a bounded acceptance harness may read
`GET /api/admin/analytics/progression/status?probe_id=<returned UUID>`. Successful
queries include `probe: { id, state, landingViews, offerVisits }`. The probe is
`visible` only when both kinds have positive aggregates; zero or one visible kind
stays `pending`. Visibility does not require aggregates to equal exactly two and
does not promise exactly-once delivery. Ingestion delay, sampling and the rolling
five-minute window limit this evidence. A later query can be pending again after
the observation leaves the window. Do not retry POST automatically when pending.

Future business queries must exclude the entire reserved `probe:` generation
prefix, not just one known UUID. B1 status intentionally includes v1 synthetic
observations when no probe filter is supplied because it reports query readiness,
not a business count.

## Failure and acceptance semantics

| Result | HTTP | Interpretation |
| --- | --- | --- |
| Unauthenticated / forged token | 401 | Auth runs before any query, writer or limiter |
| Invalid query/body | 400 | No query or write |
| Probe outside explicit Preview | 404 | No writer, SQL or limiter access after auth |
| Rate-limited | 429 | No query or write; wait at least Retry-After |
| `environment_unknown` | 503 | No dataset selected |
| `binding_missing` | 503 | Required binding shape is unavailable |
| `query_failed` | 503 | Binding rejected; no raw platform error is exposed |
| `invalid_response` | 503 | Result envelope/aggregate validation failed |
| `timeout` | 503 | HTTP wait exceeded 4 seconds; no retry |
| `write_failed` | 503 | Synchronous probe write failed; one point may already have been submitted |

Failures never enable capture. The helper's defensive `invalid_probe` reason is
also unavailable; HTTP validation rejects the same invalid inputs with 400 first.
A synchronous second-write failure is not transactional: it can leave one point,
returns no `pointsSubmitted` success claim and performs no repair/retry.

Cloudflare creates an Analytics Engine dataset on its first write. Merely adding
the production binding does not prove that the dataset exists or is queryable.
Missing/unmaterialized datasets, entitlement/permission failures and other SQL
errors therefore remain 503 `query_failed`; the implementation does not guess a
cause by matching error-message text and never converts failure to `ready/0`.

Release evidence must separately show: exact local test/type/build results, real
isolated Preview probe visibility, production/staging authenticated read-only status,
and capture remaining `not_enabled`. Do not create a production/staging sample to
force readiness. If production query readiness is unavailable after release,
#246 stays open with `needs-verification`, and #104 stays open. Local mocks,
configuration assertions and published documentation cannot replace that cloud
acceptance evidence.

## Single saved Flow reader (#250 / #104 B2-read)

`GET /api/report/progression` requires administrator Bearer authentication and
exactly one each of `campaign_id`, `flow_id`, `since_iso` and `until_iso`. Unknown
or duplicate keys are rejected. IDs are positive canonical decimal strings of at
most 20 digits; timestamps are canonical UTC with milliseconds. The half-open
range `[since, until)` must be positive, at most 31 days and not in the future.
The environment, dataset, schema and generation are server-owned. After input
validation, the independent `report-progression` limiter and one bounded D1 read
verify that the nonarchived Flow belongs to the nonarchived Campaign. Missing or
malformed bindings, limiter results and membership results remain safe failures.
All responses use `Cache-Control: no-store`; this route performs no writes.

The strict `progression-report.v1` envelope contains requested scope/range,
capture/coverage/query state, source, sampling, timestamps and four nullable
metrics. LP views count `landing_view`; Offer visits count `offer_visit`; LP clicks
count only `offer_visit` with `fromLanding=true`. LP CTR is `100 * clicks / views`.
A known zero remains zero, a zero denominator yields null CTR, and repeat CTA
observations can legitimately produce CTR above 100%. Unknown, unavailable,
pending or partially covered values remain null, with a reason; none becomes zero.
Counts may be fractional sampled estimates. These are server-prepared-response
observations, not browser loads, unique visitors or an entry-click cohort.

The actual read engine issues one parameterized COUNT/SUM/CASE aggregate over the
fixed dataset/schema and requested Campaign/Flow/time/generation. Business SQL
excludes the entire `probe:` generation prefix before aggregation. Its strict
decoder requires one row, valid finite nonnegative aggregate/statistics values,
consistent kind totals and clicks no greater than Offer visits. SQL-null sums
normalize to zero only after an explicit successful zero COUNT. Analytics SQL
applies sampling weights automatically; the engine neither multiplies weights nor
rounds counts. It waits at most four seconds without retry; this bounds HTTP wait,
not cancellation or scan cost. Filtering uses Analytics Engine `timestamp`
(`timeAxis: analytics-engine-timestamp`), rather than event `occurredAt` in `blob9`.

Without an admitted deployment and explicitly enabled scope, a valid saved Flow
returns `not_enabled`, four null values, unknown coverage and
`queryState: not_queried`, with no Analytics Engine business query. Dataset
readiness, existing entry clicks, deployment time and synthetic probe visibility
cannot enable business capture. The Campaign Flows tab expands one
saved Flow summary at a time. Scope, schema, range and report version identify the
query; selection, range changes and manual refresh replace the frozen range.
There is no row-wide N+1 querying, polling, automatic retry or old-scope placeholder.
Loading, failure and null states hide prior successful values. Browser fixtures
exercise all states independently of real production availability.

The authenticated Preview-only
`GET /api/admin/analytics/progression/read-diagnostic` exercises that same engine
against the already accepted historical #246 probe. It accepts only `probe_id`,
`since_iso` and `until_iso`, pins the accepted probe UUID and reserved scope, and
restricts the interval to at most 15 minutes inside
`2026-11-09T20:35:00.000Z..20:50:00.000Z`, containing the accepted observation at
`20:38:47Z`. Production/staging reject 404 before parameters, limiter or resources.
An independent diagnostic limiter permits at most two sequential SQL reads;
failure stops the comparison. The include and exclude queries have identical
parameters, with exclusion adding only the full-prefix predicate. Results are
explicitly synthetic and retain `captureState: not_enabled`. This diagnostic adds
no event-submission authorization: #246's write budget is exhausted. Actual cloud
acceptance must be recorded separately with exact source/version and a finite
GET-only request budget; local fixtures are not that evidence.

The original reader delivery closed only #250. The current integration connects
the signed local-LP CTA and independent Before/After runtime to the control plane
below. Parent #104 still requires permanent business hourly persistence and real
business available/partial/pending acceptance. The fixed #255 synthetic snapshot
diagnostic remains isolated from business capture and keeps its existing budget.

## Trusted deployment and scope epochs

Migration `0044_progression_capture_authority.sql` adds release admission and
append-only scope epochs. The trusted release path checks a single 100% deployment,
exact version ID, `gh-<40-character SHA>` tag, provenance message and healthy
matching Worker response. Registration alone never enables a Flow. New
deployments and rollbacks revoke admission and close active epochs; a revoked
deployment record cannot be reused to reopen historical coverage.

The authenticated, rate-limited controls are
`POST /api/admin/analytics/progression/capture/:campaignId/:flowId/enable` and
`.../disable`. Both accept an empty body and no query parameters. Callers cannot
register a deployment, choose a generation, backdate enablement or assert an
ingestion watermark. D1 creates a fresh generation and current timestamp for each
enablement. Database triggers close the old epoch when privacy, collection,
mode, state, archive, Campaign membership or schema revision changes.

Entry and CTA read authority from `first-primary` using their actual immutable
schema revision. They require active Campaign/Flow, independent mode, collection
permission, current privacy and the admitted serving version. Missing authority,
malformed settings, missing primary sessions and a one-second authority deadline
skip progression observations without changing navigation. An old CTA can still
navigate its eligible immutable targets, but cannot enter a newly enabled schema
epoch. CTA preserves the root click ID and adds no entry cost or uniqueness check.

The business reader accepts only one completely covered generation in v1.
Cross-generation or uncovered ranges return partial/null without querying AE;
closed history remains readable for its covered interval. A valid positive AE
aggregate can return available estimates. A zero aggregate without independent
ingestion evidence remains pending/null. Query success, elapsed time and current
configuration never manufacture available zero or historical coverage. This is a
direct AE reader; it does not claim permanent hourly business persistence.

## Official references checked 2026-11-10

- [Analytics SQL Workers binding](https://developers.cloudflare.com/analytics/sql-api/workers-binding/): account scope, query request, default response and error/retry behavior.
- [Analytics SQL datasets](https://developers.cloudflare.com/analytics/sql-api/datasets/): schema-qualified Analytics Engine names and automatic aggregate sampling weights.
- [Analytics Engine get started](https://developers.cloudflare.com/analytics/analytics-engine/get-started/): first-write dataset creation and nonblocking event writing.
- [Analytics Engine limits](https://developers.cloudflare.com/analytics/analytics-engine/limits/): slots, byte limits, invocation limit and retention.
- [Analytics Engine native SQL API](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/): separate native HTTP API and its sampling semantics.

Locked tooling remains Wrangler 4.157.0 / workerd 1.20261103.1. The latest published
Workers types checked during implementation were 5.20261109.1; its
`AnalyticsEngineDataset.writeDataPoint(): void` and `AnalyticsSQLBinding.query()`
request/result shapes agree with the locked types. No dependency version changed.
`worker-configuration.d.ts` is regenerated by locked `wrangler types`, not edited
by hand. Local secret-variable declarations disappear when no `.dev.vars` file is
present; business `Env` keeps the existing required secret types in `src/types.ts`.
