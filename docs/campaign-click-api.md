# Campaign Click API

`GET /click_api/v3` authenticates a Campaign credential and runs the same click
executor as `/c/:token`. A request performs one click execution; it is not a dry
run. The returned JSON contains the actual browser response and optional decision
information. It does not redirect the API caller itself.

## Credentials

Campaign General provides Generate/Rotate, Disable and Revoke controls. These
actions save immediately, independently of the Campaign form Save button. New and
existing Campaigns have Click API disabled until a credential is generated.

- Credentials contain 256 random bits and are shown only after generation. Copy
  the value before leaving the page. Only its SHA-256 digest is stored in the
  separate `campaign_click_api_tokens` table added by migration `0045`.
- Rotation replaces the digest; the previous credential stops authenticating.
  Disable preserves the digest and returns 409 for that credential. Revoke clears
  the digest and returns 401. Neither operation deletes a database row.
- Management and authentication use primary D1 reads. Missing storage or primary
  session support fails closed with 503.
- The legacy `campaigns.token` field is retained for compatibility and grants no
  Click API access. It is distinct from the generated credential and the signed
  click/CTA tokens.
- Management requires the existing admin JWT at
  `GET/POST /api/admin/campaigns/:id/click-api-token`. POST accepts only
  `{"action":"rotate"}`, `{"action":"disable"}` or `{"action":"revoke"}`.

## Request and response

Prefer `Authorization: Bearer <CAMPAIGN_API_TOKEN>` so the credential is absent
from the URL. `?token=` is also supported. Conflicting credentials, repeated
control parameters and invalid control values return 400. Invalid credentials
return 401; a recognized disabled credential returns 409. Inactive or archived
Campaigns cannot authenticate.

Supported controls are `version=3`, `info=0|1`, `log=0|1`,
`force_redirect_offer=0|1`, `ip`, `user_agent`, `language`, `landing_id`,
`uniqueness_cookie` and `x_requested_with`. Control parameters and Authorization
are removed from the click input before Campaign/Source parameter processing.
Other query parameters enter the existing inbound mapping and outbound rules.

When `ip` is explicitly supplied, the caller's Cloudflare edge metadata is omitted
from visitor processing. Country, city and ASN are unknown; they are not inferred
from the calling server. Without an IP override, the original edge metadata is retained.

`landing_id` declares the caller's origin Landing. It never selects the page to
serve or changes the actual Landing attribution. With `info=1`,
`info.origin_landing_id` echoes this caller-declared ID, whose resource ownership
has **not** been verified. `info.landing_id` and Analytics Engine's actual Landing
field continue to describe the selected destination. Origin Landing statistics
and geographic enrichment for an overridden IP remain unimplemented under #135.

The JSON fields `headers`, `status`, `body` and `contentType` describe the browser
response. Browser redirects and cookies stay inside that envelope; the outer
response is JSON with `Cache-Control: no-store`. `cookies_ttl` uses hours, rounded
up from the persisted seconds. Return `uniqueness_cookie`, when supplied, on later
requests to preserve the visitor identity used by binding.

`info=1` adds the actual Campaign, Flow, Landing, Offer, click ID, signed click
token, bot classification and available campaign uniqueness. `log=1` adds a
concise execution summary. Neither contains the API credential. Campaign transfers
retain the shared executor's existing accounting semantics.

For a successful redirect decision, `force_redirect_offer=1` places the validated
HTTP(S) destination in `body`, including Offer 301, 302, meta and JavaScript
responses. `info.url` uses the same destination. It preserves Landing HTML and
action bodies and never substitutes a target into a failed 4xx/5xx response.

## Compatibility boundary

The [Keitaro Click API reference](https://docs.keitaro.io/en/development/click-api.html)
defines the comparison contract. This implementation does not claim full wire
compatibility with Keitaro: campaign credentials and signed Offer/CTA token formats
are project-specific; its log is a summary rather than Keitaro's filter trace.
Only `info.uniqueness.campaign` is implemented, and it is omitted under privacy
suppression. Stream/global uniqueness are not inferred from campaign uniqueness.

Dedicated Click API rate limits await a measured traffic baseline, following
`api-plan.md` section 6. No arbitrary quota is imposed in this delivery. Remaining
compatibility and abuse-control work belongs to #135; completed production binding
samples remain evidence and are repeated only when affected by a behavior change.
