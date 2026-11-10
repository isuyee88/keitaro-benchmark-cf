# Immutable Landing/Flow runtime versions and CTA capabilities

The Campaign/Flow integration publishes immutable configuration history, mounts
the signed CTA route, connects visitor Durable Objects and checks current primary
D1 capture authority at both entry and CTA. Deployment admission and explicit
scope enablement are separate steps. Local, Preview and production acceptance
remain separate evidence.

## Configuration history

Migration `0042_runtime_versions.sql` adds two append-only tables. They contain
configuration versions, never one D1 row per click or visitor.

| Version | Identity | Content |
| --- | --- | --- |
| Landing | `landingId + SHA256(original UTF8 HTML)` | Original HTML and controlled `{kind:"anchor_href", placeholder:"{offer}"}` metadata |
| Flow | `flowId + flowVersionId` | `v`, Campaign/Flow IDs, schema revision, Before/After Click, independent Landing and Offer pools |

The Flow snapshot contains internal target IDs, weights, positions and Landing
content hashes. It excludes mutable names, state, filters, runtime revisions,
destination URLs and visitor decisions. `flowVersionId` is the SHA256 of the
strict payload with recursively sorted object keys; array order is retained.
It is separate from the Flow's edit `schemaRevision`. A Landing edit can create
a second runtime snapshot with the same schema revision and a new content hash;
already issued capabilities still reference the complete old snapshot. Reads
never combine an old pool with the current mutable Landing HTML. Current entity
eligibility must be checked separately by the runtime.

Both writes use bound prepared statements and a single D1 batch for
`INSERT ... ON CONFLICT DO NOTHING` followed by an independent read-back. Identical
re-publication succeeds. Same-key different content throws `Runtime version
conflict`. Database UPDATE/DELETE triggers also reject changes to historical
versions, including SQL issued outside the module. A BEFORE INSERT guard rejects
same-key different content even for SQLite `INSERT OR REPLACE`, which can bypass
ordinary DELETE triggers. There are no foreign-key
cascades or automatic history cleanup. Any future retention/contraction needs
its own approved migration and compatibility policy.

Landing HTML is retained byte-for-byte. A conservative lexer recognizes an
explicit `<a href="{offer}">` placeholder, excluding comments, raw-text elements,
declarations, duplicate href attributes and inert select/option/template/frameset contexts. It does
not replace text. A page without a supported explicit CTA returns `null`, so
legacy paired HTML can retain its existing behavior. Delivery must replace the
actual anchor attribute with Cloudflare HTMLRewriter. The guard recognizes a
supported CTA structure; it does not prove visual visibility or arbitrary
Landing JavaScript behavior. Arbitrary string or regular-expression replacement
is outside this contract.

Reads validate schema, identity and content hash. Missing rows return `null`;
corrupt history and D1 errors throw fixed validation errors or propagate the
transport error. Neither case silently falls back to mutable content.

## CTA capability

`signCtaToken(payload, secret)` and
`verifyCtaToken(token, currentSecret, previousSecret, {audience, now})` are separate
from ct3. `now`, `issuedAt` and `expiresAt` are integer Unix seconds. Omitting
`now` uses the current clock. Failure to verify returns `null` without a detailed
oracle; signing invalid input throws `Invalid CTA`.

The wire format is `cta1.BASE64URL(canonical JSON).BASE64URL(HMAC-SHA256)`. Signing
covers the domain separator `track:cta:v1\n` and the encoded payload. It uses the
complete 256-bit MAC and WebCrypto verification; ct3 tokens do not interchange
with it, even when key material is shared. Current or previous configured secrets
are accepted; blank, short (under 32 characters) and oversized secrets are not.

The strict version-1 payload has purpose `landing-cta` and binds the canonical
current origin as audience. HTTPS origins and HTTP loopback development origins
are accepted. Paths, credentials, noncanonical origins and other audiences are
rejected. TTL must be positive and at most 86400 seconds; expiry is exclusive and
issuance may be at most 300 seconds ahead of verification. Tokens are limited to
8192 ASCII characters, and noncanonical base64 or JSON is rejected.

References are Campaign, Flow, Flow content hash (`flowVersionId`), schema
revision, Landing, Landing content hash,
root click ID, UUID nonce and Source ID. No configured Source is represented by
an empty Source ID. Other internal IDs must be nonempty and at most 128
characters. `stage=before_click` requires a chosen Offer ID;
`stage=after_click` forbids it. A before-click choice is a prior decision, not
evidence of actual Offer delivery.

Only `source`, `keyword`, `cost`, `currency`, `external_id`, `creative_id`,
`ad_campaign_id`, and `sub_id_1` through `sub_id_30` are allowed in `macros`.
Each string is at most 512 characters; the JSON map is at most 4096 UTF8 bytes.
An included cost must be a finite, nonnegative decimal. Explicit empty string
inputs remain empty. Unknown keys, destination URL fields, raw IP/UA fields,
prototype keys and extra top-level fields are rejected. `privacy` and
`collectClicks` are required booleans. These capabilities are signed references,
not encrypted storage: callers must supply only approved normalized dimensions.

The nonce identifies a Landing capability. This module has no replay ledger and
does not claim once-only progression accounting. Repeated valid CTA navigation
is a new Offer-visit observation under the same root click, rather than a new
entry click. Visitor affinity belongs to the integrating Durable Object.

## Runtime and route

`prepareIndependentEntry(env, input)` consumes an already-published
`FlowRuntimeVersion`, the root Ct3 payload, a canonical audience, approved macros,
privacy/collection flags, event dimensions and a trusted capture generation or
`null`. It re-reads the immutable version and current Campaign/Flow eligibility.
It returns a prepared response, Landing ID, pool-selected Offer ID, actual
capacity-resolved Offer ID, selection stage and signed entry token; unavailable
states return a fixed failure without falling back to a mutable target.

Before Click chooses an Offer from the immutable pool before returning the LP.
The CTA retains that original pool choice. After Click serves the LP first and
chooses an Offer from the old pool at CTA time. No-Landing flows go directly to
an Offer in either mode. Each final Offer resolution uses current capacity and
bounded alternative resolution. Actual attribution uses the resulting Offer,
while the selected pool reference remains separate. Final Ct3 tokens carry
`attributionLocked: true` and preserve the root click ID.

`prepareIndependentContinuation(env, input)` loads the complete historical Flow
and Landing version referenced by the authenticated capability. It checks the
snapshot stage and pool membership, current active Campaign/Flow, independent
mode, active local Landing and current active Offer eligibility. Changing
mutable schema revisions or LP HTML does not combine old decisions with new
content. Paused, archived, missing or corrupt targets fail closed. Final URLs
must be HTTP(S), lack credentials and use a different normalized hostname/port
from the tracker to prevent tracking loops.

`rewriteLandingCta` uses actual HTMLRewriter `a[href]` handlers and changes only
an exact `{offer}` href to the absolute same-origin `/cta/<capability>` URL.
Text, scripts, comments and unrelated links retain their values. Personalized
HTML is private/non-cacheable and uses `Referrer-Policy: no-referrer`.

`createCtaRouter({captureGeneration?, binding?})` exposes `GET /:token` for the
application to mount under `/cta`. It verifies signature/audience/time before
storage access, ignores raw CTA query parameters for attribution and expands
current Campaign templates only from signed normalized macros. CTA event
dimensions describe the CTA request; raw IP, User-Agent and referrer never enter
the capability. The optional binding callback can select only currently
eligible snapshot targets and cannot change a fixed Before choice.

The helpers never write `CLICK_AE`, rerun uniqueness or charge entry cost.
Progression observes only prepared Landing views and Offer visits. It requires
privacy and collection permission plus a supplied valid business generation;
missing authority, `probe:` generations and unavailable capture bindings skip
the producer. Observation failures do not retry or change navigation. The
router's default authority is `null`. The application supplies `readTrustedCapture`
with the actual immutable schema revision. A current admitted Worker version,
active scope epoch, privacy and collection permission are all required; an old
KV snapshot or CTA cannot enter a new schema's capture epoch. Missing authority
or a primary read deadline skips observations while navigation continues.

The application also supplies `ctaVisitorBinding`, which revalidates the existing
signed visitor cookie and primary Campaign policy/epoch/TTL. Independent `sl`
binds the Landing; `slo` also binds the original pool Offer, at entry for Before
and at CTA for After. Capacity fallback remains an actual outbound decision and
does not replace the stored original pool choice. CTA does not create a visitor
identity, issue a cookie or rerun uniqueness.

## Local verification

`npx vitest run src/lib/cta-token.test.ts src/lib/runtime-versions.test.ts
--silent --maxWorkers=2` passed 113 tests on 2026-11-10. Tests apply the real
migration to the full SQLite chain and cover concurrent conflicting writers,
read-back, corruption, immutable historical rows including SQL REPLACE,
coexisting Landing revisions under the same Flow schema revision, hostile token schemas,
cross-purpose signatures, key rotation, audiences and time boundaries.

V8 focused coverage: 98.7% lines, 92.23% branches overall; CTA branches 94.59%
and runtime-version branches 90.9%. This is module evidence, not end-to-end or
deployment acceptance. No remote writes, migrations or cleanup were performed.

`npx vitest run src/lib/independent-runtime.test.ts src/routes/cta.test.ts
src/lib/landing-cta.test.ts --silent --maxWorkers=2` passed 56 tests locally on
2026-11-10. Coverage includes real SQLite and actual workerd HTMLRewriter through
the installed Miniflare runtime. Focused V8 coverage for the runtime and route
was 98.06% lines, 96.15% branches and 100% functions. Application route integration
additionally has real SQLite entry/CTA tests for affinity, explicit capture
enablement, current privacy, exact serving version and stale revisions. Preview
E2E and live deployment acceptance must be verified independently.
