# Landing delivery and external continuation

Status: implementation in progress, 2026-11-14. Tracks the Redirect portion of
#294 and the type-specific behavior in #108/#144. This document is a contract,
not acceptance evidence. LP clicks/LP CTR, local/ZIP preview, and the remaining
delivery methods retain their own unfinished acceptance items.

## Reference evidence

The original `campaign-audit-20261111-live` gallery's L06/L11/L16 shows separate
Redirect type, URL and Offer link areas. L16's JS/PHP/KClient PHP tabs belong to
Offer-link integration examples, not Redirect subtypes. L07's expanded screenshot
shows HTTP redirect (302), Meta, JS, Double-meta, and Redirect without Referer.
Its accessibility text reports 12 results, but the screenshot does not establish
the names of the other seven. Do not invent that enumeration or call HTTP/JS
alone full parity.

The official [Redirect descriptions](https://docs.keitaro.io/en/campaigns-and-streams/redirects.html#descriptions)
also describe CURL, FormSubmit, iframe and REMOTE. They are not interchangeable:
CURL/REMOTE fetch external content on the server and need separate bounded-fetch
and destination-safety contracts. The integration compatibility table mixes
redirects and actions; it is not the Landing selector's exact enumeration.

The official [external Landing integration](https://docs.keitaro.io/en/landing-pages-and-offers/landing-page-redirect.html#setting-up-offer-link)
passes continuation context to the external page and returns it to the tracker
when the visitor clicks an Offer link. Our public Campaign entry remains the
readable `/c/<id>` URL. External continuation must preserve the original click
and select only authorized targets; client-supplied destination/Offer overrides
are not a substitute for that contract.

## Immutable delivery versions

- Keep existing HTML/v1 history, hashes and `cta1` tokens unchanged.
- Add a Landing delivery v2 table with a full canonical payload hash. Never place
  Redirect configuration inside the old HTML column or mutate migration 0042.
- A v2 Landing contains either controlled local HTML with the explicit
  `a[href="{offer}"]` contract, or a Redirect URL, subtype and reserved `_cta`
  continuation parameter. Inactive fields must not coexist in a stored variant.
- Persist URL and subtype through an expand-only Landing schema migration.
  URL validation rejects credentials, non-HTTP(S), controls and whitespace
  normalization. Tracker-origin/loop checks additionally use the live audience.
- Flow v2 reuses `runtime_flow_versions`, with an explicit `mode` discriminant.
  Independent pools remain separate. Paired snapshots preserve effective rows,
  row identity, order, position, weight and original Landing/Offer pairing.
- Legacy live selection explicitly accepts numeric v1 only. New/unknown rows in
  the same history table must not displace a usable v1 pointer. A dedicated v2
  reader validates the complete payload, identity and hash before execution.
- Versions are prepared by management publication, never inserted during clicks.
  Current mutable routing and target eligibility continue to use primary D1.

Existing paired local Before behavior remains on its compatible path, including
existing HTML links and empty-HTML direct-Offer fallback. It is not silently
migrated to the more restrictive controlled-CTA contract. Paired After and
Redirect require the new continuation path; rejecting independent Redirect is
not an acceptable substitute for implementing it.

## Selection and continuation

1. Before selects the original Offer at entry and retains it in the capability.
   At delivery, current capacity policy may select an actual alternative Offer;
   attribution uses that actual target without rewriting original affinity.
2. Paired After chooses a Landing group using the sum of its original row
   weights. CTA selects only among that Landing's paired rows. No-Landing groups
   select/deliver an Offer at entry. Never create the Cartesian product of pools.
3. Independent After chooses from its immutable Offer pool at CTA time.
4. SL/SLO binding must support paired entry and CTA stages in the Durable Object,
   including current eligibility and old/new entry ordering. Changing only the
   caller's stage flag is insufficient: the current DO rejects these requests.
5. `cta2` has a separate cryptographic domain and strict mode/version binding.
   Before requires a chosen Offer; After forbids one. Keep audience, bounded TTL,
   key rotation, root click, source, macros, privacy and collection context.
6. Old valid CTA revisions may finish against their immutable snapshot, subject
   to current Campaign/Flow mode and active target checks. Do not expire normal
   in-flight navigation merely because a newer schema revision was saved.
7. The external-page transport must retain attribution across multiple tabs and
   must not use a last-click cookie. The existing best-effort ClickContext store
   cannot be the required navigation store. Signed payloads are not encrypted;
   exposing macros in an external-page URL is a data boundary to resolve before
   enabling issuance. A short handle requires acknowledged durable storage, not
   KV or a best-effort diagnostic record.

## Configuration and accounting boundaries

The editor exposes mutually exclusive type-specific fields and an Offer-link
integration example. Save, reopen, clone/import, activate and dependent edits
must enforce the same executable contract. The final atomic write compares all
delivery fields and referring Flow revisions. Paired effective snapshots also
guard Campaign-default fallback changes; a concurrent writer receives 409,
without partially changing parent/children or an active publication pointer.

Landing Redirect produces a Landing view, not an Offer visit. Extend the shared
progression contract and capture eligibility together; paired events must not be
silently rejected by an independent-only capture gate. CTA adds no entry click,
cost or uniqueness observation. Repeat CTA behavior remains explicit rather than
silently making capabilities single-use. Check current privacy and collection
switches at continuation as well as the signed entry context. All routing and
continuation responses remain `no-store`.

## Delivery sequence and evidence

Foundation tests/types/storage are implementation checkpoints on the same
feature branch. They are not a standalone release or a proven rollback floor.
A release accepting v2 issuance must already execute v2 entry and continuation,
including paired DO behavior. An earlier parser-only build is not a safe rollback
target. Keep expanded D1 schema on rollback; the permitted binary floor must
understand every issued configuration and unexpired capability.

| Boundary | Required evidence before accepted delivery |
| --- | --- |
| Version history | v1 golden compatibility; v2 canonical hashes; strict variants; immutable UPDATE/DELETE/REPLACE; v1/v2 coexistence |
| Actual navigation | paired/independent × Before/After × supported Redirect types; external LP → CTA → actual Offer → postback |
| Legacy behavior | local v1, paired HTML with existing links, empty paired HTML fallback |
| Allocation | weighted pairing, Offer-only groups, SL/SLO, changed eligibility and capacity alternatives |
| Management | mode changes, URL/subtype validation, save/reopen/clone/import, concurrent activation/dependent edits |
| Security/accounting | audience/TTL/mode/version tampering, multi-tab isolation, one entry count/cost, current privacy, no-store |
| Release | reviewed exact HEAD, one preflight, real remote stage, normal PR merge, guarded deployment, production 8/0/0 plus targeted acceptance |

Reuse unchanged evidence. Each implementer runs focused RED/GREEN; the stage
owner runs the final exact-HEAD gate once. Do not close #294 until its other
explicit items are also accepted, or claim all Redirect methods are complete
from a smaller supported set.
