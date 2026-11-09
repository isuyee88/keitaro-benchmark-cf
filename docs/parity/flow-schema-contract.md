# Flow Schema and Offer delivery contract

## Schema configuration

The global Flow editor and Campaign inline form share three choices: Landing
pages & offers, Direct URL, and Action. The mode is derived from the target
fields, without a new database column or migration. Historical `schema_type`
(`redirect`, `preload`, `action`) remains separate legacy delivery metadata.

Saving Direct or Action explicitly clears schema rows and inactive target fields.
Direct requires an external HTTPS URL without credentials; Action requires a
supported action. The API rejects Direct + Action, Direct + nonempty rows, and
Action + nonempty rows before writing. Top-level Offer/Landing references remain
compatible legacy fallbacks, rather than being treated as conflicting rows.

On PUT, omitted `rows` retains the existing children; `rows: []` clears them;
an array replaces them in the same D1 transaction as the parent update. Switching
to a standalone target with omitted, existing children is rejected. An atomic
UPDATE guard also covers child insertion after the preflight read. D1 batches
cannot interleave, so the validated parent and replacement children commit or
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

## Offer delivery

Normal Offer saves publish `redirect_type` in the KV snapshot as `redirectType`.
The resolved Offer controls the final response: HTTP 301/302, Meta refresh, or
JavaScript `location.replace`. All use `Cache-Control: no-store`. The final URL
is built once, preserving attribution token, query, fragment, Cookie and one
analytics event. Landing HTML still takes precedence; Direct Flow remains 302.
HTML attributes and JavaScript strings use separate escaping, and invalid or
non-HTTP(S) legacy KV destinations are rejected.

Old snapshots without a recognized redirect type retain 302 behavior. The click
path reads KV without a D1 fallback: expiry alone does not populate new fields.
Historic non-302 Offers need a normal save or a separately controlled snapshot
rebuild before their new response behavior can be accepted.

## Comparison and remaining work

On 2026-11-10 (Asia/Shanghai), the existing Keitaro Demo Flow Schema showed the
three radio choices, separate Landing/Offer pools, and Before/After Click.
The official [Flow documentation](https://docs.keitaro.io/en/campaigns-and-streams/streams.html#schema)
also distinguishes split targets, Direct Redirect and Action. The separate
[redirect documentation](https://docs.keitaro.io/en/campaigns-and-streams/redirects.html)
is the reference for response types.

This change does not implement independent Landing/Offer pools, After Click
selection, Send to Campaign, or Offer/Landing type-specific preload/action
engines. Existing `after_click` values are preserved and honestly labelled;
new selection is disabled until the engine supports that behavior. Issues #104
and #108 therefore remain open with the exact residual scope.

Verification includes real SQLite transaction/failure tests, signed link-to-click
tests, browser form payload/save/reopen/import tests, and real local Chromium
Meta/JavaScript navigation with quotes, ampersands, script terminators and Unicode
line separators. Preview and production evidence must be recorded separately.
