# Entity enum display labels

Issue #330 changes the labels of Offer `redirect_type` and Campaign
`flow_rotation`. `shared/entity-display-labels.ts` owns the labels; the entity
field configuration retains the existing option order and persisted values.

| Field | Stored / API value | Display label |
| --- | --- | --- |
| Offer redirect type | `301` | HTTP 301 — Permanent redirect |
| Offer redirect type | `302` | HTTP 302 — Temporary redirect |
| Offer redirect type | `meta` | HTML meta refresh |
| Offer redirect type | `js` | JavaScript redirect |
| Campaign flow rotation | `weighted` | Weight-based |
| Campaign flow rotation | `sequential` | Position-based (first match) |
| Campaign flow rotation | `random` | Random (equal weight) |

Defaults remain `302` and `weighted`. Visibility rules, API payloads, runtime
routing and existing data are unchanged. The `rowToForm` and `fieldValue` helpers
continue preserving unknown stored values without guessing a replacement.

The reference gallery O31 shows the HTTP redirect label, and 065 shows
Position-based / Weight-based. The full option menus were not captured; the
remaining labels describe this project's existing behavior and are not claimed
as verbatim Keitaro labels. Cost model semantics remain outside this change;
CPA/fixed execution is tracked in #135.

Unit contracts cover labels, order, defaults and value round-trips. The existing
Campaign/Offer browser journeys check selection by label, original API values and
saved values after reopening. Real remote and production acceptance belong to
the stage evidence and are not implied by these source contracts.
