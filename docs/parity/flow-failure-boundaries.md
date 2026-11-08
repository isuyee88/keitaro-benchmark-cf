# Flow Failure Boundaries (#195)

## Behavior

Flow creation with schema rows writes the parent and children in one D1 batch.
A failed child INSERT rolls back the parent and all rows. A subsequent successful
retry creates one Flow. This does not promise request idempotency after a lost
success response.

The batch inserts exactly one AUTOINCREMENT parent first and does not insert
other Flows. Child INSERTs select the highest Flow ID inside the same transaction.
This relies on D1's sequential transactional batch execution and the existing
AUTOINCREMENT schema. The returned parent ID comes from the first batch result,
never connection-scoped `last_insert_rowid()`.

Flow detail and runtime snapshot loading propagate schema-row read failures.
A failed read cannot appear as a successful empty schema or replace a complete
KV snapshot with a degraded one. KV publication remains best effort after D1
commit; this is not a cross-service transaction.

The shared entity editor hides its form and blocks saves until detail loading
succeeds. Failed loads offer Retry. Flow cloning awaits detail success before
issuing a POST, retaining schema rows on successful clones.

## Verification

- Real SQLite fault injection covers parent/child rollback, failed PUT
  replacement, child SELECT errors, deleted AUTOINCREMENT high-water IDs,
  consecutive creates, omitted versus empty rows, archived child retention,
  the direct URL/rows exclusion, and KV preservation on read failure.
- Browser tests mock failed detail responses for Campaign, Flow, Offer and
  Domain editors, verify blocked saves and retry, and assert that failed Flow
  clone reads issue no POST.
- Official D1 contract: <https://developers.cloudflare.com/d1/worker-api/d1-database/#batch>.

These are local tests. No production fault injection, production test-object
creation or deployment was performed. Live paired Keitaro comparison and cloud
Preview acceptance are separate evidence.
