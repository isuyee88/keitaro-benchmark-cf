# Sources/Networks workbench acceptance

`workbench-stage.mjs` is the strict candidate backend stage entrypoint. It starts this checkout's Vite application in `remote` mode on the supplied dedicated loopback port. It checks exact clean HEAD/tree, the generated D1/KV/AE bindings and Analytics SQL binding, actual healthy D1 schema, API results and authenticated browser behavior. It uses no deployed-backend proxy and makes no fixture writes. Authentication is the only POST; API and browser business requests are GETs. It does not change production routing or system network settings.

After review, commit and successful exact-HEAD preflight, invoke through the existing stage gate:

```powershell
$env:WORKBENCH_STAGE_MANIFEST = (Resolve-Path .gstack/workbench-manifest.json).Path
$env:WORKBENCH_STAGE_OBSERVATION_FILE = (Resolve-Path .gstack/workbench-installed-inventory.json).Path
$env:WORKBENCH_STAGE_CREDENTIAL_FILE = (Resolve-Path .dev.vars).Path
node ops/scripts/dev/stage-verify.mjs --base http://127.0.0.1:8819 --check ops/scripts/dev/workbench-stage.mjs
```

Credentials are read from a local UTF-8 environment file containing `ADMIN_USERNAME` and `ADMIN_PASSWORD`. Paths, credentials, business response bodies and error text are never printed by this script. Only fixed phase labels are emitted. The external manifest and optional observation are hashed into the success record. If `observationSha256` is supplied, the observation file is required and its bytes must match. Keep these ignored files local; the stage does not archive credential values or raw business rows.

The manifest is version 1 with an `observedAt` UTC ISO timestamp and both `sources` and `networks` scopes. Each scope contains `since`, `until`, `q`, optional `state: "active"`, optional `group`, and `members: [{ "id": "197", "clicks": 1 }, ...]`. Bounds are fixed, ordered and no later than the observation. IDs are unique positive integer strings; counts are observed nonnegative integers. Use 26–100 matching objects, including zeros and at least two different positive click counts. At least one search/state/group filter must be present. Empty search with an active-state filter is supported. Do not invent counts or create objects to satisfy this contract without separate authorized fixture work.

The API journey checks every 25-row page in both click directions, stable ascending ID ties, a warm request, a `limit=500` request, exact filtered membership and per-ID report clicks, and a separate zero-match query. It sends the same `q,state,group,since_iso,until_iso` bounds to lists and reports; Sources uses `/api/report/over?entity_scope=sources&dim=sourceId&metrics=1`, Networks uses `/api/report/networks?entity_scope=networks`. Fresh list requests exercise the candidate's uncached metric sorting path. The browser verifies visible metrics and matching-set click totals, both sort directions, the second page, URL page restoration after reload, refresh, reset to page one on sorting, size 500 and zero-match display. Its network guard fetches only scoped read requests and static resources with redirects and retries disabled, rejects every 3xx response, then fulfills the original response bytes. It never supplies mocked responses.

Startup is bounded at 180 seconds, listen at 15 seconds and individual HTTP requests at 30 seconds. Cleanup attempts both browser and Vite even after failure, bounded at 15 and 20 seconds respectively. A degraded health response, missing fixture, assertion, denied browser request, changed source/input or cleanup failure produces no success evidence. The stage gate's existing external process timeout remains authoritative; its timeout is not a passing result. Native remote startup and degraded health must be diagnosed separately from installed HTTP accessibility.

`runApiJourney(read, kind, scope)` and `runBrowserJourney(page, base, kind, scope)` are reusable acceptance assertions. A caller can apply them to a local fixture or an installed API, but that caller must label the actual environment and code identity. Such results do not certify candidate D1/AE bindings and cannot replace the strict entrypoint's stage record. The fixed Workbench entrypoint always reruns through the stage gate, including build and bundle, so a changed external manifest or observation cannot reuse a source-only receipt. Other standard stages retain their existing cache behavior.

Offline contract, API-journey and cleanup tests:

```powershell
node --test ops/scripts/dev/workbench-stage.test.mjs
```
