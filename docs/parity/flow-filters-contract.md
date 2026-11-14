# Flow filters and inbound parameters

Issue #190 belongs to the unified Campaign/Flow batch #233. This document records
the implemented contract and remaining differences; it is not a production
acceptance receipt. Reference documents were checked on 2026-11-10:
[Filters](https://docs.keitaro.io/en/campaigns-and-streams/filtering.html),
[Flows](https://docs.keitaro.io/en/campaigns-and-streams/streams.html), and the
[Keitaro Admin API](https://admin-api.docs.keitaro.io/).

## One contract at every boundary

`shared/flow-filters.ts` owns catalog, v2/legacy parsing and value validation.
`shared/inbound-parameters.ts` owns the lightweight alias contract. The frontend
uses these same functions; it does not keep a second list of valid filters.
The alias module has no Zod/IP dependency, so generic object forms do not pull
the complete filter validator into the initial application bundle.

V2 is `{version:2, mode:"AND"|"OR", rows:[...]}`. Each row has its own
`mode` (`IS` or `IS_NOT`), `valueMode` (`AND` or `OR`), matching method and values.
Repeated filter types remain separate rows. Valid known rows with no values are
ignored. Unknown or malformed rows cannot become unconditional matches. Legacy
known rows retain their old interpretation; legacy Keyword keeps contains while
new Keyword defaults to exact. Original invalid imported configuration remains
visible for repair and cannot be saved as executable rules.

The runtime evaluates match / no_match / unavailable. Missing Geo, trusted IP,
enrichment, uniqueness or counter data remains unavailable, including under
`IS_NOT`. `@empty` matches a known empty value. With OR, another real match may
satisfy the expression; otherwise an unavailable expression skips that Flow and
emits a structured warning without raw query values. Default Flow remains an
unfiltered fallback. Explicit link and visitor-binding selection retain their
own selection rules.

## Default Flow configuration

The standalone and Campaign inline editors hide Filters and Position for Default;
the standalone editor also hides Weight because it does not affect fallback
selection. These fields remain stored. Switching back to Regular or Forced
restores the same draft, including incomplete filter inputs. The Filters editor
stays mounted while hidden. The original position-based comparison screenshots
prove the Filters/Position difference; they do not establish weight-based parity.

All API Flow types accept only `string | null` Filters with at most 32768 UTF-16
code units before the existing trim normalization. Default may retain bounded
unknown or malformed dormant conditions. Regular and Forced must pass executable
filter validation, including when inactive. PUT validates the final merged type;
changing only the type revalidates the inherited conditions. Inserting a Favourite
as Regular also revalidates its formerly dormant conditions. Position and Weight
remain integers from 0 to 10000. Hidden storage errors are shown on Main with a
path to temporarily choose Regular and repair the fields. Creation recovery
retries its original payload and UUID without rebuilding it.

## Official feature comparison

| Family | Current input and behavior | Limits / differences |
| --- | --- | --- |
| Date between | Inclusive ISO date or date interval; explicit IANA timezone, Campaign timezone, then UTC | No server-local timezone inference |
| Day of week | ISO Monday=1 through Sunday=7 | Values use the configured timezone |
| Timetable | Start-inclusive/end-exclusive HH:mm-HH:mm; overnight intervals; equal endpoints represent a full day | A deliberate explicit boundary contract |
| Country, region, city, continent | Trusted Cloudflare request metadata; country alpha-2, region `COUNTRY_REGION` | Missing metadata is unavailable, not an empty country |
| IP / IPv6 | Trusted edge IP only; address, CIDR, ordered full-address range; mapped IPv6 normalized | Query and X-Forwarded-For cannot override it; IP masks/PCRE are not supported |
| ISP / ASN | Cloudflare organization and numeric ASN | Organization does not establish a mobile operator |
| Proxy, mobile operator, connection type | Existing rows remain visible with provider-required explanations | No configured trusted provider; new choices disabled; the editor blocks executable saves until these rows are removed, while Default can retain them dormant |
| Device, model, OS/version, browser/version | Parsed request User-Agent and configured Bot rules | Unidentified fields remain unavailable; this is observable metadata, not device attestation |
| UserAgent, language, browser locale | Request headers; Accept-Language quality ordering | Bounded normalized strings |
| Bot / Campaign uniqueness | Actual Bot rule decision / actual uniqueness result | Boolean value sets retain every value and their AND/OR relation |
| Traffic source, Keyword, external/creative/ad Campaign IDs | Canonical inbound fields after alias resolution | New Keyword exact; legacy contains preserved |
| Parameter / Sub ID 1–30 | Canonical field name or actual query parameter; independent Sub ID slots | Legacy `subid` remains first-slot compatibility; outbound signed click token is separate |
| Referrer / Empty referrer | Actual Referer header | A `se_referrer` query parameter does not replace the observed header |
| Search engine | Explicit `se_referrer` URL first; actual Referer fallback only when absent | Explicit empty/invalid values do not silently fall back; known host classification prevents suffix spoofing |
| Site / X-Requested-With | Referer host (source fallback) / request header | No fabricated enrichment |
| Text masks / regular expressions | Safe whole-value `*` (any span), `?` (one ASCII digit), exact, contains, `@empty` | User patterns never compile to regex; PCRE explicitly rejected pending a compatible bounded engine |
| Limit clicks per hour | Trailing 60 minutes at the click time, not the current wall-clock hour | Sample-aware soft limit, not a strong admission reservation |
| Limit clicks rolling 24 hours | Trailing 24 hours | Same soft-limit boundary |
| Limit clicks total | Permanent receipt-backed hourly history plus the disjoint current-hour AE tail, labelled “Lifetime total” | Complete coverage since the Flow's creation is required; missing history makes this limit unavailable, while another matching OR condition may still select the Flow |

Short-window counters and the current-hour tail use one Analytics SQL query per
Campaign cache miss and fixed dataset selection. Lifetime filters additionally
read the permanent D1 ledger described in [the ledger contract](flow-click-ledger-contract.md).
Only complete, validated historical coverage since the Flow's creation produces
a numeric lifetime total; unknown or expired gaps never become zero. SQL COUNT/SUM apply automatic sampling weights; multiplying by
`_sample_interval` would weight them twice. All three windows must be finite,
nonnegative and within safe numeric bounds; known totals must be monotonic. Duplicate rows, truncated
results (more than 1000 groups), invalid responses and read timeouts are
unavailable. A validated empty AE response establishes short-window zero; lifetime
zero also requires complete ledger coverage. Non-routing callers may reuse the
five-second logical cache; real-time click allocation explicitly bypasses both
KV reads and writes. The mutable routing graph is loaded from primary D1 on each
click, and click/CTA responses use `no-store`. A 1.5-second deadline covers count
reads. Late SQL completion cannot publish the expired result. AE sampling and ingestion delay mean
these limits can overshoot; they cannot serve as a billing/capacity ledger.

## Inbound mapping and lifecycle

Campaign and Source `inbound_parameters` are independent of Campaign outbound
`parameters` and Source `api_config`. Mapping precedence is Campaign > configured
Source > canonical name > global alias. An explicit empty value wins at its
precedence level. Only the Campaign's configured Source selects the Source map;
an inbound source dimension cannot choose another Source's mapping.

API accepts a validated map or historical JSON text, persists normalized JSON
text, and returns it independently through GET. Aliases reject prototype-related
names. Source, cost and currency are bounded to 128 characters; other canonical
values to 2048. Filters, attribution and outbound placeholders use the same
normalized input.

Source create/update/restore publish configuration; archive/purge publish an
inactive tombstone. A missing/expired/broken Source KV entry can read the indexed
D1 record within a bounded total deadline. Click reads never write configuration
back to KV, preventing a delayed read from overwriting a newer archive or edit.
After TTL expiry this fallback may increase D1 reads until the next Source save;
it is not presented as a strongly consistent global cache.

## Local evidence and remaining acceptance

Real SQLite/API tests cover save → independent GET → published aliases → signed
click → selected Flow/outbound parameter, lifecycle, timeout and late-read races.
Pure tests cover all input/condition families and malformed/unknown behavior.
Chromium fixtures cover structured editing, invalid save gates, multivalue
booleans, incomplete drafts across Tabs and independent Source/Campaign maps.
Fixture browser results do not prove remote schema or business availability.

Each delivery stage requires exact-HEAD local preflight and real remote-binding
acceptance, a reviewed PR, and the guarded production release with drift/migration
checks and online business verification. Actions/Preview is not a release gate.
The full live filter-to-destination matrix, permanent-ledger coverage and
provider-backed parity need their own evidence; Default configuration acceptance
does not establish these wider capabilities. Issue state remains in GitHub.
