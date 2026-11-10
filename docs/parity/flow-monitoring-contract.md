# Flow monitoring execution contract

Issue #172 is implemented with a shared manual/Cron runner, task leases, task and
Flow revision guards, public-URL checks, bounded network reads and separate
condition/action receipts. This document describes the current code, not final
Preview/production acceptance.

References checked on 2026-11-10:
[Flow monitoring](https://docs.keitaro.io/en/campaigns-and-streams/stream-monitoring.html)
and [Admin API](https://admin-api.docs.keitaro.io/) `TriggersStreamRequest`.
The OpenAPI description of `scan_page` is specifically AV page-content scanning.

| Setting / result | Current meaning |
| --- | --- |
| URL down / not responding | Network failure, HTTP 404/410 or 5xx meets the condition. Other HTTP client errors are not automatically called down. Unsafe URLs, blocked redirects and uninspected responses are unavailable. |
| Contains / not contains | Bounded streamed text inspection; an unavailable/oversized page never becomes a false “not contains” match. |
| Always | A true condition; action outcome still reported independently. |
| Do nothing | Evaluates the configured condition and records the run; a met condition records `not_applied` with `configured-do-nothing`. It does not mutate the Flow or publish a Campaign configuration. |
| AV detected | No trusted AV provider is configured; returns unavailable, applies no action and does not fetch a page. |
| Scan page | Stored AV option, shown only for AV; does not control ordinary text checks or link extraction. Either value remains unavailable without an AV provider. |
| Disable Flow | Guarded runtime mutation; persisted Flow becomes inactive and Campaign publication is queued. |
| Replace direct URL | Valid HTTPS primary, or first supplied alternative when primary is absent. At most 16 total candidates. It does not claim candidate health rotation or Offer/LP replacement. |
| Grab new URL from page | Concrete URL/domain text or one unambiguous safe link; does not execute scripts. |
| Webhook | Public destination, manual redirects, bounded request, event idempotency key; delivery uncertainty is not reported as successful. |
| Interval | Integer 1–1440 minutes; manual and bounded Cron share the same lease. |

The five-second network deadline covers headers and streamed body; text reads
are capped at 64 KiB. Macros, private/internal destinations and credential-bearing
URLs are rejected. Flow actions also reject the request/tracker origins and
configured tracking domains to prevent loops.

Condition outcome, action state and publication are separate facts. A true
condition with an unavailable/failed action is not an applied action. Unknown D1
mutation responses are resolved through receipts without replaying business
writes. KV failure leaves durable publication work; the existing Cron compensates
it. Every Campaign Flow publisher uses the same generation/lease queue so a late
admin write cannot silently overwrite a Monitoring decision. Archive/restore
generation suppression prevents stale Flow snapshots from reviving a Campaign.

The UI preserves unsaved Flow and Monitoring drafts across Tabs. A successful
runtime action invalidates cached detail and blocks an obsolete Flow Save; only
explicit Reload replaces its draft. History is independently paginated in stable
pages of 20 with visible unavailable/retry states.

Local real-SQL tests include 404/410 landing removal, disable/replace/grab actions,
normal API alternatives-only execution, AV zero-fetch behavior, lease/Flow
conflicts, publication failure and late-write races. Chromium fixture tests cover
settings, task revision, Run feedback, history and draft preservation. Remote
Cron/action/click-path evidence and broader Keitaro target families remain to be
checked; no remote task deletion or test cleanup is implied by this validation.
