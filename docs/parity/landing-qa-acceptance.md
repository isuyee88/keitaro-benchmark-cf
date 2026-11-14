# External Landing acceptance receiver

This auxiliary service supports the Landing delivery v2 business acceptance in
`landing-delivery-contract.md`. It is not part of tracker routing, a generic
callback service, or evidence that Landing parity is complete. The separate
guarded QA release must finish before Release B's real external browser matrix.
Local QA tests do not establish a tracker conversion or outbound delivery.

## Fixed resources and limits

The only planned service is `keitaro-landing-qa`, on the separately checked
Custom Domain `landing-qa.isuyee.com`. Its only state binding is `QA_JOURNAL`,
class `LandingQaJournal`, SQLite migration tag `landing-qa-v1`. Every admitted
request uses the same object name, `landing-qa-journal-v1`. Health, invalid
routes, and unauthenticated administration do not obtain a Durable Object.
Unknown run/case identifiers never select or create another object.

There are no D1, AE, KV, R2, queues, service/proxy bindings, Cron triggers,
alarms, automatic deletion, purge routes, or arbitrary fetch destinations.
Workers.dev and preview URLs are disabled. The fixed CPU limit is 50 ms.
The compatibility date is 2026-11-10, supported by the installed local workerd;
an unsupported later date must not be hidden by testing a different date.

| Budget | Fixed limit |
| --- | ---: |
| Runs retained in the one journal | 32 |
| Registered cases per run | 96 |
| Events per case | 64 |
| Events per run | 1,024 |
| Events in the journal | 32,768 |
| Run TTL | 60–86,400 seconds |
| Run registration body, UTF-8 | 16,384 bytes |
| Receiver body, UTF-8 | 8,192 bytes |
| Complete request URL, UTF-8 | 16,384 bytes |
| Opaque capability / signed subid | 8,192 characters |
| Event facts before fixed receiver labels | 1,024 bytes |

This accommodates the 20-case navigation matrix plus negatives, recovery,
binding/capacity cases, and separate Campaign/Source outbound checks in one run.
These are application storage/admission limits, not a Cloudflare billing cap or
a load-testing allowance. Retained data and SQLite indexes have bounded input
sizes. Run capacity returns 507; event capacity returns 429. Reads remain
available at capacity. Expiry returns 410 for navigation and receiver writes;
expired evidence remains readable. There is no automatic retention cleanup.
Any later remote deletion requires its own explicit authorization.

## Routes and credentials

The service accepts only the following exact route shapes. Run and case IDs use
`^[a-z0-9][a-z0-9-]{0,63}$`; trailing slashes, encoded separators, extra path
segments, unknown query fields, and duplicate query fields are rejected.

| Route | Method | Contract |
| --- | --- | --- |
| `/health` | GET | No query; fixed service/protocol/limits and observed version metadata |
| `/admin/runs` | POST | Literal `Authorization: Bearer <QA_ADMIN_TOKEN>`; JSON registration |
| `/admin/runs/:run` | GET | Same admin authorization; no query; bounded manifest and journal read |
| `/lp/:run/:case` | GET | Exactly one nonempty `_cta`; active registered case |
| `/offer/:run/:case` | GET | Exactly one bounded signed-format `subid`; active registered case |
| `/receive/:run/:case` | GET or POST | Explicit receiver registration, method, credential, and bounded fields |

The two independent URL-safe secrets are `QA_ADMIN_TOKEN` and
`QA_RECEIVER_TOKEN`, each 32–128 characters. They are not stored in a run or
event. Credential comparison hashes to a fixed size and examines every digest
position. A bare token without the Bearer scheme is not admin authentication.
The QA Worker never receives the tracker `CLICK_TOKEN_SECRET`, previous CLICK
secret, or `POSTBACK_KEY`.

The tracker outbound implementation supports URL parameters and URL-encoded
POST bodies, not custom authorization headers. Therefore the receiver accepts
`key=<QA_RECEIVER_TOKEN>` in the GET query or POST form body. POST rejects query
parameters and requires `application/x-www-form-urlencoded`. The credential is
discarded before creating an event. The only accepted attribution fields are
`click_id`, `conversion_id`, `campaign_id`, `offer_id`, `status`, with optional
bounded decimal `revenue`, `payout`, and `cost`. Duplicate/unknown fields fail.

Run registration has one strict schema:

```json
{
  "run": "release-b-example",
  "ttlSeconds": 3600,
  "cases": [
    { "id": "paired-before-302" },
    {
      "id": "campaign-postback",
      "receiver": { "method": "POST", "outcome": "success", "scope": "campaign" }
    },
    {
      "id": "source-failure",
      "receiver": { "method": "GET", "outcome": "failure", "scope": "source" }
    }
  ]
}
```

The original normalized manifest is immutable. An identical registration,
including reordered identical cases, is idempotent and does not renew expiry;
different content for the same run returns 409. Run, case, event, and budget
updates use synchronous SQLite transactions. Admission rejects unknown,
expired, wrong-method, or exhausted cases before appending an event. The
preregistered failure outcome records an attempted receiver delivery and
returns 503; success records the attempt and returns 200. Repeated receiver
attempts are separate bounded events, so actual tracker retries stay visible.

## Navigation and privacy boundary

The LP relays the opaque `_cta` only through its `#offer-link` to the fixed
`https://p.isuyee.com/cta/<capability>` endpoint. It accepts no destination,
origin, or Offer override. The anchor uses `rel=noreferrer` and explicit
`referrerpolicy=no-referrer`. The page removes the incoming query from browser
history after extracting the continuation into the fixed anchor.

The Offer route validates token shape and a fixed ct3 payload schema. It
**does not verify a tracker signature** because it has no tracker signing key.
It journals SHA-256 hashes of the token and root click ID plus bounded,
explicitly unverified Campaign/Offer/Landing/Flow/Source attribution facts.
Receiver events hash click and conversion IDs. Neither route stores full
ct3/cte2 values, credentials, a Referer value, or a full navigation URL. The
journal records only whether a Referer was present.

The Offer's script exposes `window.__landingQa.subid` to the acceptance browser
process in memory, removes the query from browser history, and leaves no token
in returned HTML, cookies, localStorage, or sessionStorage. The acceptance
process must independently verify this actual token, then simulate the
affiliate's real conversion to the fixed tracker. Tracker credentials remain
in that process; they are never sent to this Worker. Seeing an Offer event is
not evidence that token signature validation or a conversion succeeded.

Every response uses `Cache-Control: no-store`, `Referrer-Policy: no-referrer`,
and `X-Content-Type-Options: nosniff`. HTML uses a fresh script nonce and permits
same-origin scripts for Cloudflare's detection integration. No `no-transform`
header or detection bypass is added. Worker logs, invocation logs, traces,
issues, Logpush, and tail consumers are disabled; query redaction is enabled
as additional protection. The Worker emits no console or exception logs.
These are the QA application's journal/Worker log guarantees, not a claim
about every separate zone/account security telemetry product.

## Local and remote verification

The QA source has its own `tsconfig.json` and `vitest.config.ts`; the tracker's
root Vitest include and tsconfig do not discover `qa/`. The parent delivery
gates must explicitly invoke the QA checks. Focused commands from repo root:

```powershell
npm exec -- tsc -p qa/landing-receiver/tsconfig.json
npm exec -- vitest run --config qa/landing-receiver/vitest.config.ts --coverage
npm exec -- eslint qa/landing-receiver
```

`qa/landing-receiver/verify-local.mjs` is the fixed local business check used by
the separate guarded QA stage entry. It requires `QA_STAGE_TREE`,
`QA_STAGE_ARTIFACT_CONFIG`, and `QA_STAGE_EVIDENCE_FILE`; the stage owns the
clean exact-source/artifact/archive checks. Its config must point to the actual
compiled JS artifact. Wrangler 4.157 `--outfile` emits multipart upload data;
it must not be executed as JavaScript. The stage compiles with an absolute
`--outdir` and validates the actual module before freezing the artifact.

The local verifier runs that bundle in real workerd with its real SQLite DO,
tests immutable/idempotent registration and object eviction, checks concurrent
event capacity, both receiver outcomes, expiry/read behavior, and captures
runtime/browser logs to check that controlled sensitive values do not appear.
Its Chromium smoke renders the actual QA LP and Offer endpoints, verifies the
fixed tracker href without sending a tracker request, reads the signed fixture
only in browser memory, and confirms browser URL/DOM/storage boundaries.
The in-process fixture signature is independently checked with its ephemeral
local key. It is not a production tracker token.

The report says `environment: local-workerd`, `remoteBindings: false`,
`mocked: false`, **`trackerChainTested: false`**, and `cloudflareJsdTested: false`.
`mocked: false` describes the QA service and storage under test; it does not
claim a remote tracker/Postback was exercised. Every failed check is retained
and the command exits nonzero. Failed workerd startup is not converted into a
browser success or silently retested at a different compatibility date.

Only after the reviewed exact main passes the QA stage and its separate
guarded auxiliary release can the owner run the real external navigation
acceptance. Cover paired/independent × Before/After × the five evidenced
302/meta/js/double-meta/without-referrer methods, plus bounded allocation and
security cases from the main contract. Each selection semantic needs actual
attribution, conversion, and outbound receipt. Campaign outbound takes priority;
Source fallback requires a separate real configuration. Inspect progress by
authenticated journal reads; do not replay entry or conversion effects merely
to resume observation. Keep local, real remote, and production evidence apart.
LP metrics, local/ZIP preview, and unimplemented redirect methods remain outside
this receiver's acceptance and must not be marked complete by its release.
