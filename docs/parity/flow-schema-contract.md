# Flow Schema and Offer delivery contract

## Schema configuration

The global Flow editor and Campaign inline form share three choices: Landing
pages & offers, Direct URL, and Action. These three choices are derived from the
target fields. Within Landing pages & offers, migration 0033 adds an explicit
`landing_offer_mode` (`paired` by default, or `independent`). Historical `schema_type`
(`redirect`, `preload`, `action`) remains separate legacy delivery metadata.

Saving Direct or Action explicitly clears schema rows and inactive target fields.
Direct requires an external HTTPS URL without credentials; Action requires a
supported action. The API rejects Direct + Action, Direct + nonempty rows, and
Action + nonempty rows before writing. Top-level Offer/Landing references remain
compatible legacy fallbacks, rather than being treated as conflicting rows.

On PUT, omitted `rows` retains the existing children; `rows: []` clears them;
an array replaces them in the same D1 transaction as the parent update. Switching
to a standalone target with omitted, existing children is rejected. An atomic
UPDATE guard also covers child insertion after the preflight read. A concurrent
schema writer now returns 409 when its revision loses the compare-and-swap;
the winning parent and children remain intact. D1 batches cannot interleave,
so the validated parent and replacement children commit or
roll back together; no error response is returned after partially committing
a parent because a child INSERT was skipped.

Old conflicting targets remain visible when loading or importing. Their existing
runtime priority is preserved: valid external Direct, supported Action, then
rows/top-level/token Offer. Saving requires an explicit mode choice; cloning
requires repairing the source. Signing and clicks share the same Direct/Action
resolver and use the request URL for loop prevention, including DNS trailing dots.

An active Flow with its own Offer or positive-weight Offer row can issue a link
without a Campaign default. Signing does not choose a Flow/row or consume a
rotation decision. An explicitly supplied missing Offer still returns 404.

## Independent pools and activation

Independent pools can be activated when their Campaign exists, at least one
positive-weight active Offer is eligible, and selected Landings have controlled
local HTML with an explicit supported CTA. Inactive drafts may retain paused
targets. Existing paired rows are retained as pairs: L1/O1 and
L2/O2 must never be silently expanded to include L1/O2 and L2/O1.

The Flow detail response includes `schema_rows`, `landing_pool`, `offer_pool`,
`landing_offer_mode`, and the server-generated opaque `schema_revision`.

| Field | Contract |
| --- | --- |
| `landing_pool` | Up to 50 `{landing_id, weight, position}` entries |
| `offer_pool` | Up to 50 `{offer_id, weight, position}` entries |
| Pool target IDs | Required positive object-ID strings, distinct within each pool; target exists and is not archived |
| `weight`, `position` | Integers 0–10000; omitted values default to 100 and 0 respectively |
| Omitted mode or collection on PUT | Preserve the current value |
| Explicit `[]` on PUT | Clear that collection |
| `schema_revision` on POST | Forbidden; generated for the new object |
| `schema_revision` on PUT when the existing or requested mode is independent | Required and must match the current revision; otherwise 409 |

Paused Landing/Offer targets can be stored in an inactive draft. Independent
mode conflicts with nonempty paired rows, top-level Landing/Offer references,
Direct URL, and Action fields. Changing modes requires clearing those conflicts
explicitly. The editor explains the clearing before the allocation choice.

Schema, pool, Offer-selection, or Campaign changes generate a new revision;
renaming alone preserves it. Supplied revisions are checked for paired updates
too. All parent and child changes use one D1 batch. Child replacement is tied
to the successful new revision, so a failed concurrent update cannot delete or
insert children. Pool target eligibility is checked again inside that transaction.
Archiving/restoring a Flow preserves its pools; permanent Flow deletion cleans
all three child collections. This cleanup is part of the existing deletion
operation, not an additional production acceptance step.

KV publication reads the parents and all three child collections in one D1
batch, then publishes a complete Campaign snapshot. A read failure preserves
the prior complete value. This prevents mixed revisions within a snapshot; it
does not guarantee immediate KV visibility or ordering of concurrent publishers.
Snapshots with no mode retain paired behavior; unknown modes fail closed.
Independent snapshots carry an immutable content-hash runtime pointer; publication
persists all referenced Landing/Flow versions before changing the KV snapshot.
Signing accepts runnable independent Flows without a Campaign default Offer.
Missing or corrupt pointers fail closed, without using the token Offer as a
fallback. Visitor binding checks current eligibility before persisting a new
choice; stale bindings can select another eligible Flow. Campaign selection may perform uniqueness
checking before refusing a selected unavailable Flow; this is not a zero-write
guarantee for rejected traffic.

Compatibility change: a signed link containing an explicit Flow ID that is
missing from the Campaign snapshot now returns 404 instead of falling back to
the token Offer. Ct3 has no historical mode claim, so a missing Flow cannot be
safely classified as paired. Campaign links without an explicit Flow retain
their legacy selection and fallback behavior.

Flow JSON export uses version 2 and carries both pools; version 1 imports as
paired. Import/clone strips source IDs and revisions. Editing an existing object
keeps that destination object's revision for CAS. Clones start inactive and
Regular. A 409 leaves the editor draft available for review before reloading.

Shared Favourite insertion uses a server-side transaction rather than browser
export/import. The Campaign chooser searches favourites across unarchived
Campaigns and displays their source. Inserting creates an inactive Regular Flow
in the destination Campaign, with new parent/child identities and revisions,
and preserves the complete schema, Filters and Notes. Monitoring configurations
are copied together, with new task identities/revisions and paused state; run
history and leases are not copied. The destination's Send to Campaign and target
eligibility checks apply again. Source configuration, children and task version
sets are guarded inside the write transaction. Unknown write results require
checking the Campaign before another insert. The existing administrator scope
shares this catalogue; object-level permissions remain tracked by #70.

Once an independent draft is first persisted, rollback must retain code that
understands the mode and fails closed if it cannot execute it. Inactive state alone
does not make a pre-0033 application safe: an older editor can default it to
active while ignoring the new mode. Keep the expanded schema; see the deployment
runbook's rollback boundary.

## Offer delivery

### Original URL readiness and successful delivery

Offer create/update requires a nonempty absolute HTTP(S) URL with a hostname.
Validation preserves the stored path/query macro template rather than replacing
it with URL serialization. Offer API input retains its existing boundary trim;
stored references with boundary whitespace or embedded C0/DEL controls are
invalid, rather than relying on URL parsing to silently remove them. Paired
syntax validation does not adopt independent
mode's separate credential or tracker-domain restrictions and makes no external
health request.

Creating, activating or changing routing targets requires every effective
original Offer URL to be valid (positive row, Flow and Campaign fallback order).
This includes a Campaign default used without any Flow. A currently exhausted
cap and healthy alternative do not exempt the original URL: resetting capacity
can send traffic back to it. The exact checked original URL, active state and
archive state are guarded again inside the management write. A concurrent target
change rejects the save; it cannot commit new Flow children with an unvalidated
parent. Historical pure name/notes edits retain the existing repair workflow,
without changing routing or promising that the configuration is ready. Tracking
link diagnostics always check readiness, including after those metadata edits.

Historical runtime data follows a different boundary: preserve the original
tuple and affinity, resolve capacity alternatives first, then validate the actual
delivery response. Both no Landing and an active Landing with null/empty HTML
use the direct Offer fallback. HTTP 200 through 399 is successful delivery,
including normal 301/302 redirects. A failed final response retains 404 and
no-store but emits no terminal target AE, no successful decision callback and no
ct cookie. With binding disabled it emits no cookies; an SL/SLO browser identity
and previously recorded uniqueness/affinity may already exist. This is not a
zero-write guarantee or a rollback of visitor binding.

### Current paired target eligibility

Each click reads mutable Campaign and Flow configuration from primary D1. For
the selected paired Landing/Offer Flow, effective original tuples are expanded
first (row, Flow and entry Offer fallbacks), then filtered before weighted
selection. One bounded primary metadata batch checks Landing state and Offer
status, existence and archive flags. It does not read Landing content or cache
an allocation decision in KV. Campaign transfers use the destination's current
default; legacy signed entries retain their explicit Offer fallback.

The remaining tuples keep their original order, relative weights and pair
identity. Empty Landing means Offer-only delivery. Empty active Landing HTML
retains its existing direct-Offer fallback. An active original Offer with no URL
is not excluded before capacity resolution: a valid capacity alternative may
still supply the final destination. Final live Landing and actual Offer checks
remain in place.

Ordinary selection and SL/SLO visitor binding use the same eligible tuple set,
including the proposal, version hash and Durable Object request. Eligibility
changes invalidate the prior target-set version. Capacity alternatives never
replace the original configured Offer in affinity. Existing Flow affinity and
uniqueness records are business state, not response caches.

A metadata read failure returns 503, without successful target attribution or
a new target bundle. Flow selection may already have established browser
identity. If every configured positive tuple is unavailable, the selected Flow
remains fail-closed (404); it does not silently switch to another Flow or invent
a Campaign-default tuple. Management guards continue to reject new invalid
active configurations. Click responses remain `no-store`, and Flow click-limit
decisions bypass the report statistics KV cache.

This runtime slice of #144 does not complete Landing type-specific behavior or
the associated Offer count column. Its local, remote and production evidence
must be recorded separately before claiming accepted scope.

### Final response

Normal Offer saves publish `redirect_type` in the KV snapshot as `redirectType`.
The resolved Offer controls the final response: HTTP 301/302, Meta refresh, or
JavaScript `location.replace`. All use `Cache-Control: no-store`. The final URL
is built once, preserving attribution token, query, fragment, Cookie and one
analytics event. Landing HTML still takes precedence; Direct Flow remains 302.
HTML attributes and JavaScript strings use separate escaping, and invalid or
non-HTTP(S) legacy KV destinations are rejected.

With a D1 binding, the paired click path resolves the final Offer's current
destination and redirect type through primary D1 capacity/eligibility checks;
an alternative Offer supplies its own response type and destination. Redirect
type changes do not depend on republishing the KV snapshot on that path.
Only the legacy no-DB/KV fallback uses snapshot redirect metadata: old snapshots
without a recognized type retain 302 behavior, and historic non-302 Offers need
a normal save or a separately controlled snapshot rebuild. KV expiry alone
does not republish changed configuration fields.

## Comparison and remaining work

On 2026-11-10 (Asia/Shanghai), the existing Keitaro Demo Flow Schema showed the
three radio choices, separate Landing/Offer pools, and Before/After Click.
The official [Flow documentation](https://docs.keitaro.io/en/campaigns-and-streams/streams.html#schema)
also distinguishes split targets, Direct Redirect and Action. The separate
[redirect documentation](https://docs.keitaro.io/en/campaigns-and-streams/redirects.html)
is the reference for response types.

Independent execution, Before/After Click and bounded Send to Campaign are
implemented in this integration branch. Before retains its original pool Offer
choice in a signed CTA; After chooses at CTA time. Both resolve current capacity
and attribute the actual final Offer. CTA preserves the entry root and adds no
entry clicks, cost or uniqueness checks. Send follows at most eight internal
transfers, checks current target eligibility, rejects cycles and shares the root.
Its accounting contract is in [campaign-transfer-contract.md](campaign-transfer-contract.md).

Paired After Click, Offer/Landing type-specific preload/action engines and
permanent business progression rollups remain incomplete. Issues #104 and #108
retain those residual scopes. Implementation tests do not complete cloud or
production acceptance; issue closure requires the corresponding live evidence.

Verification includes real SQLite transaction/failure tests, signed link-to-click
tests, browser form payload/save/reopen/import tests, and real local Chromium
Meta/JavaScript navigation with quotes, ampersands, script terminators and Unicode
line separators. Preview and production evidence must be recorded separately.
