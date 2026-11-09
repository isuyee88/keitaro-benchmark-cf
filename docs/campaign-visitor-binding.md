# Campaign visitor binding (`s`)

`bind_visitors=s` now keeps a returning browser on the same active Regular Flow when the Campaign uses weighted rotation. The Campaign click URL participates; an explicit Flow URL neither reads nor creates a visitor binding. Matching Forced flows run first and leave the Regular binding untouched. Default flows are not bound.

This follows Keitaro's documented order: check Forced flows, then reuse a bound Regular Flow before choosing a new weighted Regular Flow. A valid binding bypasses Regular filters and weight changes, including weight zero. An inactive, archived, removed, non-Regular or different-Campaign Flow cannot be reused. New visitors only select matching Regular flows with positive weight.

## Identity, expiry and privacy

- A random UUID browser identity is authenticated by HMAC-SHA256 using `CLICK_TOKEN_SECRET` and the independent `track:visitor-binding:v1` domain separator. The previous secret can verify an old cookie; renewal uses the current secret. Invalid or duplicate cookies get a new identity.
- The host-only `__Host-cvb` cookie uses `Path=/; Secure; HttpOnly; SameSite=Lax` and a sliding one-year browser lifetime. This identity is shared by Campaigns on the same tracking host. A Campaign with a short binding TTL cannot shorten another Campaign's browser identity.
- Each Campaign's Durable Object stores only the SHA-256 visitor key, Flow ID, configuration generation and expiry. New binding records contain no IP or User-Agent. The existing IP/UA uniqueness records and fixed windows retain their behavior.
- A binding expires after `cookies_ttl` seconds without a participating visit, defaulting to **24 hours**. Every reuse renews that Campaign record. The field remains seconds (`3600` = one hour); there is no storage-unit migration. The old uniqueness default remains 30 minutes.
- `privacy.allowCollectingData=false` or `main.trackingCookies=false` prevents reading, creating and renewing visitor bindings or the identity cookie. Existing browser cookies and records expire normally. This change does not alter the legacy `ct` cookie behavior.
- Campaign `updated_at` is the binding generation: **any Campaign save resets bindings**, including changes unrelated to rotation. Old snapshots without a generation continue ordinary rotation until a Campaign save publishes it. KV propagation still bounds how quickly a new generation reaches each edge.

## Consistency and capacity

`UniqueShard.selectVisitorFlow` performs selection, validation and sliding renewal in one RPC and one storage transaction. Concurrent first requests carrying the same authenticated browser identity converge on the first selected Flow. Requests without a shared browser cookie represent independent browser identities. Binding records use `visitor_binding:v1:` keys, separate from uniqueness keys.

Each RPC scans at most 32 binding records using a persisted cursor and removes expired or malformed records. There is no new Cron. Each Campaign is capped at 50,000 binding records. Existing valid bindings can renew at capacity; a new browser receives the same HTTP 500 behavior as other Durable Object failures until capacity is reclaimed. Cleanup and its cursor commit even when a new binding is rejected, so later expired pages remain reachable. Active bindings are not evicted to admit new browsers. Storage errors do not silently choose a different Flow.

Selection and renewal precede the selected Flow's target execution. A missing or paused Offer can therefore fail after the Flow binding has renewed; correcting the target, disabling the Flow, or saving the Campaign resolves that binding path. This PR does not add a second binding commit RPC.

## Remaining scope

`sl` and `slo` values still read and save without conversion, and retain their historical uniqueness dimensions. They do **not** implement real Landing/Offer target binding. The editor marks both modes incomplete. After Click Offer selection, independent Landing/Offer pools and the existing no-Flow fallback remain separate work.

## References and local verification

- [Keitaro flow ordering and bound weight-zero behavior](https://docs.keitaro.io/en/campaigns-and-streams/streams.html)
- [Cloudflare Durable Object storage transactions and bounded list options](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
- [Cloudflare Durable Object concurrency guidance](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)

Run `npx vitest run src/lib/visitor-binding.test.ts src/lib/campaign-config.test.ts src/routes/UniqueShard.test.ts src/routes/visitor-binding.test.ts src/routes/click.test.ts`, then `npm run typecheck`, `npm run lint`, `npm run build` and `npm run check:bundle`.
