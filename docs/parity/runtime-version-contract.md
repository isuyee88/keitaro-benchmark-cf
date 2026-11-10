# Immutable Landing/Flow runtime versions and CTA capabilities

These modules implement configuration history and signed references for the
Campaign/Flow batch. They do not by themselves activate independent pools or
produce progression events. Route, Durable Object, Preview and production
acceptance are separate evidence.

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
actual anchor attribute with Cloudflare HTMLRewriter, then verify that a usable
CTA was produced; arbitrary string or regular-expression replacement is outside
this contract.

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
does not claim once-only progression accounting. Repeated CTA navigation, Before
versus After selection timing, visitor binding, current eligibility and actual
Offer attribution must be enforced by the integrating route and Durable Object.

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
