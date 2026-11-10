# Campaign visitor binding (`s`, `sl`, `slo`)

Visitor affinity has two separate decisions: which Regular Flow receives a
Campaign visit, and which targets an already selected Flow serves.

| Policy | Regular Flow affinity | Target affinity within a selected Flow |
| --- | --- | --- |
| `s` | Same eligible Regular Flow | Ordinary Landing/Offer rotation |
| `sl` | Same eligible Regular Flow | Same Landing; Offer can rotate among its legal candidates |
| `slo` | Same eligible Regular Flow | Same Landing and original selected Offer |

## Flow selection and target selection

Regular Flow affinity participates in weighted Campaign selection. Matching
Forced flows run first and leave the Regular binding untouched. Explicit Flow
links and Default selections do not create a Regular Flow binding. A valid
Regular binding bypasses filters and weight changes, including weight zero;
inactive, archived, removed, non-Regular, wrong-Campaign or unexecutable Flows
cannot be reused. New visitors select only matching positive-weight Regular
Flows. With no eligible Regular candidate, the RPC may clear a stale binding
before the Default Flow runs.

This Flow order follows the Keitaro stream documentation. Target affinity is a
separate project contract: `sl`/`slo` can retain targets within a Flow selected
by an explicit link, Forced/Default priority, or random/sequential rotation as
well as weighted rotation. Those visits do not create a Regular Flow binding.
Direct URL and Action schemas have no Landing/Offer bundle to retain. A missing
selected Flow does not create a target binding.

For **paired rows**, selection always returns an original complete pair. Given
L1/O1 and L2/O2, `sl` retains L1 and can select only rows containing L1; it must
never invent L1/O2. With L1/O1 and L1/O2, `sl` can rotate between those Offers.
`slo` retains an existing complete legal pair. Mixed Landing and Offer-only
rows can retain their chosen no-Landing branch under `sl` while rotating only
its original Offer-only rows; an entirely Offer-only Flow needs no `sl` target
record. Paired delivery retains its legacy entry-time row selection.

For **independent pools**, Landing and Offer candidates are independently
configured. Before Click binds the chosen targets at entry. After Click with
a Landing binds the Landing at entry and the Offer at the verified CTA;
Offer-only delivery selects and binds immediately at entry. An old CTA cannot
overwrite a newer generation, version or Landing bundle. Before Click CTA
keeps its signed Offer. CTA binding requires an existing authenticated browser
cookie and reads current Campaign/privacy/cookie authority from primary D1;
an unavailable authority or a one-second read deadline disables that affinity
attempt while normal navigation eligibility checks still apply.

Both modes bind the original configured Offer. Capacity fallback is resolved
after selection and may deliver an alternative Offer; that alternative is
recorded as the actual delivery but never replaces the sticky original target.
If the original target becomes available later, the next visit can deliver it.

## Identity, expiry and privacy

- A random UUID browser identity is authenticated by HMAC-SHA256 using `CLICK_TOKEN_SECRET` and the independent `track:visitor-binding:v1` domain separator. The previous secret can verify an old cookie; renewal uses the current secret. Invalid or duplicate cookies get a new identity.
- The host-only `__Host-cvb` cookie uses `Path=/; Secure; HttpOnly; SameSite=Lax` and a sliding one-year browser lifetime. This identity is shared by Campaigns on the same tracking host. A Campaign with a short binding TTL cannot shorten another Campaign's browser identity.
- Records contain the SHA-256 visitor key, Flow/target references, policy,
  version/generation and expiry as applicable. They contain no IP or User-Agent.
  Existing IP/UA uniqueness records and fixed windows remain separate.
- A binding expires after `cookies_ttl` seconds without a participating visit, defaulting to **24 hours**. Every reuse renews that Campaign record. The field remains seconds (`3600` = one hour); there is no storage-unit migration. The old uniqueness default remains 30 minutes.
- `privacy.allowCollectingData=false` or `main.trackingCookies=false` prevents reading, creating and renewing visitor bindings or the identity cookie. Existing browser cookies and records expire normally. This change does not alter the legacy `ct` cookie behavior.
- Persisted `binding_generation` changes when `bind_visitors` or `cookies_ttl`
  changes. Display metadata saves preserve it. Old snapshots without a valid
  generation use ordinary rotation until a current snapshot is published;
  KV propagation still bounds visibility at each edge.
- Target bundles also require the same policy and target version. Independent
  versions use the published runtime snapshot; paired versions hash effective
  original rows, fallback references and schema/runtime revisions. Editing
  those targets resets their bundle rather than mixing configurations.

## Consistency, capacity and failures

`UniqueShard.selectVisitorFlow` validates, selects and renews a Regular binding
in one RPC and transaction. `selectVisitorBundle` does the same for targets;
paired requests carry complete weighted rows and a stable per-click seed, so
the choice and persistence cannot split into independent Landing/Offer races.
Concurrent first visits sharing an authenticated identity converge on the first
valid binding. Visits without a shared identity represent separate browsers.

Flow records use `visitor_binding:v1:` keys. Target records use
`visitor_bundle:v1:` keys scoped by visitor and Flow. Each collection is capped
at 50,000 records per Campaign and scans at most 32 expired/malformed records
per RPC using its own persisted cursor. There is no extra Cron or active-record
eviction. Cleanup/cursor progress commits even when a full collection refuses
a new record; existing valid bindings can renew at capacity.

Flow or target binding failures return the unavailable-Flow HTTP **404** and do
not silently select an unbound destination. The separate legacy uniqueness
RPC still has its HTTP **500** failure boundary. Target AE delivery is not
emitted when target selection fails. Binding commits precede Offer/HTML delivery,
so an unavailable target can fail after a binding renewed; disabling the Flow,
correcting the target, or changing the relevant policy/version resolves that
path. A later failed target does not undo already committed Flow affinity.

## References and local verification

- [Keitaro flow ordering and bound weight-zero behavior](https://docs.keitaro.io/en/campaigns-and-streams/streams.html)
- [Cloudflare Durable Object storage transactions](https://developers.cloudflare.com/durable-objects/api/legacy-kv-storage-api/)
- [Cloudflare Durable Object concurrency guidance](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)

Run the focused suites with
`npx vitest run src/routes/visitor-binding.test.ts src/routes/UniqueShard.test.ts src/lib/paired-visitor-binding.test.ts src/lib/independent-visitor-binding.test.ts src/lib/cta-visitor-binding.test.ts src/routes/click-visitor.test.ts --maxWorkers=1`,
then the repository preflight and required cloud/browser gates. Local tests do
not establish deployed browser parity or replace Preview/production acceptance.
