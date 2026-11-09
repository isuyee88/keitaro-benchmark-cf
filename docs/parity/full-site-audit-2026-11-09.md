# Full-site Audit Evidence, 2026-11-09

## Scope And Evidence

Targets: https://p.isuyee.com and https://demo.keitaro.io/admin/#!/dashboard/.
Flow reference: https://docs.keitaro.io/en/campaigns-and-streams/streams.html.

This is an evidence checkpoint, not a completed full-site comparison or a production acceptance report. The requested scope includes layout, business workflows, interactions, APIs, and persisted field semantics for every page. Named production test objects were created, edited, reloaded and archived through the UI; this is limited CRUD evidence, not full-site acceptance.

The original production browser tab was stale. Reloading showed production build `a4b3705` at that checkpoint; this is not a claim that deployment stayed fixed for the entire audit. The built-in browser inspected selected Campaign, Flow, Offer, Landing, Source, Network, Domain, report, settings, maintenance, Users and integration views on both sites. Source inspection and local tests below are not live reproduction. No comparative visual score is assigned without measured paired page evidence.

## Coverage Matrix

Every pending workflow requires paired desktop/mobile layout observations, relevant tabs/dialogs, loading/error/empty/populated/disabled/saving states, request/response inspection with credentials removed, and persistence checks after reload. CRUD verification must use clearly named `Codex Audit` objects and finish with recoverable archive cleanup.

| Surface | Workflow and contract to compare | Current evidence | Still required in built-in browser |
| --- | --- | --- | --- |
| Login, shell, navigation | Session expiry, return URL, search, help, account, system status, keyboard/focus | Local regression suite exists | Both sites, responsive layout and session transitions |
| Dashboard `/` | Date/timezone/campaign scope, KPI/chart agreement, recent clicks, links | Source confirms scope mismatch | Paired historical window and campaign reproduction |
| Campaigns `/campaigns`, `/campaigns/new`, `/campaigns/:id` | Search/sort/filter/page/export, groups, clone/state/archive, five editor tabs, tracking URL, parameters, S2S, nested Flows | Production create POST 201, edit/reload and archive verified; paired creation controls observed | Search/sort/filter/page/export, clone/state, all editor tabs and full responsive/error-state coverage |
| Flows `/flows`, `/flows/new`, `/flows/:id` | Campaign ownership, priority/order, schema destinations/weights, filters, monitoring, notes, clone/archive | Production create POST 201, edit/reload and archive verified; paired schema and monitoring controls observed | Forced/regular/default routing, ordering, import/export/equalize, full responsive/error-state coverage and runtime |
| Offers `/offers`, `/offers/new`, `/offers/:id` | URL/macros, payout/currency, network/group, cap and lifecycle | Paired list/create views; Offer2 create/edit/reload/archive verified; stale detail reproduced (#207) | Restore, linked destinations, full field/error coverage and runtime |
| Landings `/landings`, `/landings/new`, `/landings/:id` | URL/folder/ZIP/preview, groups, archive/restore and Flow linkage | Paired list/create views inspected; no test object created | Complete CRUD, file validation, preview, persistence and routing; investigate existing items 108/144 without treating them as a new defect |
| Sources `/sources`, `/sources/new`, `/sources/:id` | Templates, tracking parameters, postback fields, group/filter | Source192 create/edit/reload/archive; second live stale-detail reproduction | Template selection, full field/error coverage and Campaign propagation |
| Networks `/networks`, `/networks/new`, `/networks/:id` | Templates, postback URL/macros, offer linkage | Paired list/create fields observed | CRUD/reload and outbound postback behavior |
| Domains `/domains`, `/domains/new`, `/domains/:id` | Batch create, validation, assignment/replacement, health/status | Paired list/add fields observed | Complete CRUD, invalid/duplicate input and dependency handling |
| Groups `/groups`, `/groups/new`, `/groups/:id` | Type/scope, assignment, cross-page bulk operations | Complete catalog loading included in fix | CRUD, assignment persistence and restore behavior |
| Trends `/trends`, `/reports/trends` | Date granularity, timezone, Campaign scope and navigation | Paired chart/table and granularity controls observed | Aggregation reconciliation, date changes and drill-down |
| Create Report `/reports/create` | Groupings, metrics, filters, sort, saved/exported output | Paired builder observed; own Campaign grouping submitted; Keitaro Filters opened/cancelled | All grouping combinations, saved/export and result/API reconciliation |
| Click Log `/reports/clicks` | Columns, filters, cursor paging, export and detail | Paired columns and own Filters observed; production has three rows | Request boundaries, field semantics, export and linked entities |
| Conversion Log `/reports/conversions` | Status/revenue/payout, filtering, paging and export | Paired empty log and column inventory observed | Attribution and postback-to-row reconciliation |
| Exported Reports `/reports/exported` | History, pagination, download, error/empty states | Paired empty history observed; source first-100 limit remains untested live | Populated history navigation and file/content checks |
| Settings `/settings/main`, `/settings/bots`, `/settings/system`, `/settings/privacy` | Field validation, save/reload, runtime effect, save failure | Paired current values and controls observed; no shared settings written | Save/reload, validation and isolated runtime checks |
| Settings `/settings/branding`, `/settings/appearance` | Capabilities, theme/branding persistence | Paired Branding controls; own Appearance five themes/three accents, immediate localStorage persistence | Branding upload validation and persistence; avoid altering shared configuration |
| Settings `/settings/custom-metrics`, `/settings/conversion-types`, `/settings/geo-dbs` | CRUD, expressions/types/data sources and reporting effect | Paired lists observed; Custom metric create opened/cancelled | Persistence, expressions, dependency handling and reporting/runtime effect |
| Maintenance `/maintenance/geo-profiles` | List CRUD, bulk values and filter linkage | Paired lists/create dialogs observed/cancelled | CRUD/reload and Flow filter integration |
| Maintenance `/maintenance/logs` | Search, level/date filters, summaries and paging | Paired log view observed; Keitaro has Load more; source confirms own first-100 limitation | Older-record reachability and summary reconciliation |
| Maintenance `/maintenance/archive` | Object dependencies, archive/restore, selection | Campaign4, Flow2/Flow3 and Offer2 archive confirmed in UI | Restore behavior and broader dependency/selection coverage; no permanent purge |
| Maintenance `/maintenance/import` | CSV validation/preview, partial failure, idempotency | Own CSV entry and Keitaro text import dialog observed/cancelled | Isolated test import and reconciliation |
| Users `/users` | Roles, permissions, account lifecycle and denial states | Paired inventory; Keitaro Access tabs observed without saving; own chunk failure recovered by reload | Denial tests; no access changes authorized |
| Integrations `/integrations` and six details | Google Ads, TikTok, Facebook cost/conversion, Cloudflare, Namecheap; configuration, sync, failures | Paired catalog and all six detail views observed; Add account disabled in own views | Sync/status workflows and provider-specific correctness; no credential creation |
| Global dialogs/actions | Filtering lists, postback, object actions, date picker, columns, bulk selection, status/about | Catalog consumers inspected; local regressions exist | Open each entry, cancel/confirm, focus return, errors and persisted effects |

## Built-In Browser Evidence, 2026-11-09

- Campaign4: initial create with blank TTL returned HTTP 400. Retrying with TTL `86400` created inactive `Codex Audit 20261109 Campaign` (HTTP 201). The UI archived it; it appeared in Maintenance Archive. Evidence: `shots/full-site-2026-11-09/campaign-archived.jpg` and `campaigns-cleaned.jpg` (ignored local artifacts).
- Flow2: created (HTTP 201), edited while inactive and renamed `Edited`; set `direct_url=https://example.com/codex-audit`, then reloaded and confirmed persistence. Flow3: cloned through detail GET 200 then POST 201; copied inactive state, direct URL and Notes, then persisted. Flow2 and Flow3 were archived through the UI and confirmed in Maintenance Archive. Evidence: `shots/full-site-2026-11-09/flows-archived.jpg`.
- During paired Campaign creation, Keitaro demo provided searchable domain/source selects, inline creation, group creation, generated alias and TTL in hours. Production used raw domain ID/source inputs and TTL in seconds; blank TTL failed, and Flow creation stayed disabled until Campaign save. Issue 203 records the live TTL HTTP 400 and source-confirmed cause `Number('') === 0`; the analogous `daily_cap` path is source/test evidence. PR 204 fixes optional numeric serialization and validation feedback. It was merged by another workflow; this audit did not deploy it or treat merge as production acceptance.
- Paired Flow schema controls: Keitaro exposed mutually exclusive `landings & offers`, `direct`, and `action` modes with before/after click radio controls. Production displayed direct and action controls simultaneously and had offer selection disabled. This is an observed UI difference; untested routing behavior remains pending.
- Paired Flow monitoring: production showed URL/Offer targets, disable/replace/webhook actions and a 15-minute default. Keitaro showed URL scan/landing/offer/alternative targets, reverse action and a 60-minute default. Neither task form was submitted; this is control inventory, not a runtime comparison.
- Paired Offer list/create: visited Main, Settings and Values. Production exposed raw network ID, JSON countries and flat cap fields on Main; Keitaro used searchable relationships, mode tabs and structured country/payout/cap Settings.
- Paired Landing list/create: Keitaro began with ZIP upload; production offered a new local HTML textbox. Existing items 108/144 merit investigation, but are not asserted as a newly observed defect.
- Paired Source list/create: Keitaro exposed a template, postback, seven predefined parameters and `sub_id_1`-`sub_id_30`; production exposed template, manual/API/cost-pull options and an add-row control.
- Networks and Domains: paired list/create fields observed and cancelled. Production uses structured network offer-parameter rows; Keitaro uses a parameter string and generated postback URL. Domain defaults differ (Keitaro HTTPS-only on, production unchecked). Runtime and persisted-default effects remain pending under existing issue 147.
- Reports: paired builder, Clicks log, Conversions log, Exported reports and Trends observed. Production builder disables Connection/IP/Params and filter/saved-report controls; Clicks filters provide a fixed field set. Keitaro exposes a filter-builder dialog. Both export histories were empty, so issue 194 was not reproduced live.
- Settings: paired Main, Bots, System, Privacy, Branding, Custom metrics, Conversion types and Geo DBs observed. No shared settings or permissions were changed. Production explicitly discloses several persisted-only settings; runtime acceptance remains separate under issues 145/146. Keitaro conversion-type rows include capacity increase/decrease and allowed transitions; production list omits those columns (issue 143).
- Users: production navigation displayed `Unexpected Application Error!` and a failed dynamic import for the Users chunk; reload recovered the page. Source confirms the same missing recovery boundary for reports/settings/entities/integrations. Issue 205 records this live failure and shared route surface; failed asset root cause remains undetermined. Screenshot: `shots/full-site-2026-11-09/users-chunk-error.jpg`. Keitaro user Access/resources tabs were inspected without changing permissions; production user creation and API key management were disabled (issue 70).
- Archive API: production `GET /api/admin/archive?entity=campaigns` returned 200 with `ok`, `entity`, `retentionDays`, `purged`, `counts`, `rows`. Keitaro `POST /admin/?batch` returned 200 for GET query objects including `campaigns.deleted`, `streams.deleted` and the other archive entity types. Request credentials were excluded from recorded evidence.
- Integrations: all six paired detail views observed. Keitaro allows adding Google Ads/TikTok/Facebook accounts; production disables Add account. Cloudflare and Namecheap use provider-specific username/status and account/status/balance columns in Keitaro; production reuses generic Name/Status/Next update columns and cost/conversion copy. Historical integration items #8/#27 were closed NOT_PLANNED on November 5: these differences require that decision to be respected, not automatic reopening. No external account or credentials were created.
- Appearance: own five-theme and three-accent controls disclose immediate localStorage persistence. Keitaro Settings has no matching Appearance entry; this is not asserted as a parity defect.
- Mobile Campaign list at 390 x 844: own sidebar can be collapsed, controls wrap and the table scrolls internally; measured document width was 390. Keitaro's same-width capture showed scaling, so no quantitative visual ranking is assigned. Other mobile workflows remain pending.
- Offer2: paused create returned POST 201 with blank daily cap. Rename and explicit cap 0 persisted after reload, but immediately reopening through the SPA showed stale original values (#207). Shared detail cache stayed fresh after mutation; the fix removes only the exact saved detail query, so Flow children are fetched completely. Offer and Source repeated-edit regressions failed before the fix and passed afterward. Offer2 is confirmed in Archive with Restore, screenshot `shots/full-site-2026-11-09/offer-archived.jpg`.
- Campaign list independently reproduced an EntityList dynamic-import failure, extending the Users evidence. Screenshot `shots/full-site-2026-11-09/campaign-list-chunk-error.jpg`. PR 206 adds shared route recovery, tested for Users, Trends and EntityList (3/3 locally); full Preview E2E passed run 42539917503. Another workflow merged it; production recovery still needs separate acceptance.
- Matrix rows not updated above remain pending. No full-site completion claim or unmeasured comparative score is made.

## Confirmed Source Findings

- Campaign Flow selection fetched one global page and then filtered locally. Server-side campaign filtering must precede pagination and count. Relationship catalogs also truncated at one page.
- Offers are shared objects; filtering them by a nonexistent `campaign_id` removed valid schema destinations.
- Flow row parsing could throw outside the validation response or silently skip non-array input. Validation must finish before any mutation.
- Dashboard summary does not carry the same campaign/end-time scope as charts; recent-click scope also needs reconciliation.
- Maintenance Logs and Exported Reports cannot reach records beyond their first 100 through the current UI/API contract.
- Flow parent/schema persistence and schema-read error handling were addressed in PR 202, merged by another workflow. Merge alone does not verify production failure behavior.

GitHub Issues are the source of truth for ownership, priority and current status. This document records evidence, not a duplicate work queue. Search existing Issues before filing capability gaps or analogous defects.

## Catalog And Validation Fix

The focused change adds validated, bound campaign filtering before count/pagination, complete relationship-catalog loading, shared Offer selection, and distinct Flow loading/failure/retry/empty states. Malformed POST/PUT Flow rows return 400 before persistence. It makes no schema migration or production configuration change.

Evidence:

- `src/routes/campaign-scope.test.ts`: real SQLite with interleaved foreign/target Campaign catalogs, counts, archive behavior, paging and invalid scope inputs.
- `src/routes/flow-validation.test.ts`: malformed POST/PUT row payloads and no-write assertions.
- `web/src/lib/entity-options.test.ts`: subsequent pages, incomplete catalogs and later-page failures.
- `e2e/campaign-catalog.spec.ts`: 251 Flows/Offers, Campaign scope, selection past page one, failure presentation and retry. API responses are mocked; this is not production CRUD proof.
- `npm test`: 60 files, 712 tests passed, exit 0.
- `npm run lint`: exit 0, 39 existing warnings and no errors.
- `npm run typecheck`, `npm run build`, `npm run check:bundle`: exit 0; entry gzip 120.97 KiB against a 128 KiB budget.
- `npm audit --omit=dev --audit-level=high`: exit 0, zero production vulnerabilities.
- Independent read-only review found no actionable issues; it did not execute tests.

Coverage percentage was not measured. Full local/Preview E2E and live acceptance evidence are separate. This audit did not merge or deploy; PRs 202, 204 and 206 were merged by other workflows.

## Shared Editor Cache Regression

Issue 207 records the production Offer reproduction. The shared editor fix discards the exact detail cache only after successful update; a later open must fetch the complete record. Partial mutation rows are not promoted to complete Flow detail.

Validation for the code change: the Offer and Source cases failed before the fix; focused cases passed afterward, and the affected object-fields/object-line suites passed 37/37. Build passed. The full local preflight on d0581dab16311e72ca094d83d75facb29599ef49 passed 740 tests and 82 ops self-tests, with lint/typecheck/Codex policy checks, exit 0; local/preflight was published. Documentation edits require a fresh exact-HEAD receipt. Independent review could not start because the configured agent model was unavailable; no APPROVED verdict is claimed. Cloud Preview and production acceptance remain separate pending evidence.

## Report Projection Cache Follow-Up

Issue 210 extends the stale-read audit beyond entity editors. Two SPA journeys failed before the fix: opening export history before generating a report kept the new export hidden, and visiting the report builder before saving a custom metric kept its runtime column definition missing. These are deterministic browser fixtures, not production setting mutations.

Confirmed export insertion now invalidates export history queries. Successful custom-metric settings saves also invalidate the separate runtime metric query. Failure leaves cached history intact and propagates the insertion error. All export callers share recordExport, including report tables, object lists, click/conversion logs and Trends. Branding already refreshes both admin/public projections; monitoring tasks, Geo profiles and postback settings already refresh their own shared read keys.

Both new regressions passed after the fix; reports/settings browser suites passed 36/36, export cache unit tests 2/2, build and bundle checks passed (entry gzip 121.49 KiB against 128 KiB). Full exact-HEAD preflight, independent review and Preview evidence remain separate PR gates. No migration, production setting edit or measured coverage percentage is claimed.

Independent review identified a second cache layer: runtime metrics and currency both allowed HTTP responses to stay fresh for 60 seconds. The two projections now return no-store; browser fetches also bypass already-stored responses. Header/client policy regressions failed before this follow-up and passed afterward (runtime/export cases 12/12). Five browser cases passed, including actual unmocked HTTP requests to both runtime routes and SPA metric/export refresh. This removes HTTP reuse, not the separate eventual-consistency limitations of runtime KV snapshots.

Follow-up evidence: PR 208 final HEAD b73c93471577d028d724a5bae0e72b002f5a3e66 passed a fresh full preflight, verify, drift and full Preview E2E (run 42543796302). It was merged by another workflow; this audit did not merge or deploy.

Source192 was created through the built-in browser (POST 201), with traffic loss 12.5 and sub_id_1=codex-audit. PUT 200 saved the edited name, explicit traffic loss 0 and changed parameter. Immediate SPA reopen still displayed all three old fields; reload returned the saved fields. No detail GET occurred on the stale reopen. Source192 is confirmed in Archive with Restore. Local screenshots: `shots/full-site-2026-11-09/source-stale-detail.jpg` and `source-archived.jpg`.

## Analogous Mutation Paths

Issue 209 covers alternate writes omitted by the normal-save fix: bulk group assignment, Offer domain replacement, Campaign filtering lists, editor and inline Flow archive, Archive restore/purge, Group rename cascades and Dashboard Campaign choices. Three focused browser regressions failed before implementation: old Offer URL after replacement, old Campaign filtering rules, and editable cached detail after archive/back navigation.

The shared cache helper removes complete detail snapshots only after confirmed writes, refreshes list/catalog and archive keys, handles Group cascades, and refreshes the separate Dashboard Campaign chooser. Batch partial failures preserve failed IDs; successful IDs are refreshed. Partial Flow mutation responses do not replace complete schema detail. Additional regression coverage exercises partial success, restore/reopen and Flow schema rows. Fixtures verify browser cache contracts; they do not establish production acceptance or 80 percent measured coverage.

Related inspection: monitoring tasks already refresh their task key; Run currently records evaluation only, so no Flow action mutation is assumed. Landing ZIP metadata explicitly refetches after upload. Branding refreshes both its admin and public projections. Export history insertion and custom-metric runtime projections use separate caches and require independent follow-up, rather than being conflated with entity-detail state.

The affected object-fields, object-line and settings browser suites passed 63/63 locally, including all five new cache regressions; the cache contract unit suite passed 3/3. Typecheck, build and bundle passed; entry gzip was 121.50 KiB against 128 KiB. Production dependency audit reported zero vulnerabilities. Final independent read-only review returned `VERDICT: APPROVED`; full exact-HEAD preflight and Preview results are recorded on the PR, not inferred from these focused checks. No coverage percentage was measured.

Separate source findings are tracked in issue 210 (export history/custom metric projection freshness) and issue 211 (global Flow duplication copies list data without schema children, unlike inline clone). Neither is asserted as a newly reproduced production failure.

Preview run 42546652846 exposed a real regression in the initial issue 209 change: two Offer deletion journeys produced an extra detail GET/404 while the editor was still mounted (182 passed, 2 failed). The follow-up marks mounted detail snapshots stale without refetching and removes inactive snapshots. On reopen, the shared editor waits for the complete fresh detail before initializing the form and enabling Save. This preserves both archive behavior and complete Flow schema reads. A QueryObserver regression failed before this fix and passed afterward (4/4 unit cases); the initial affected browser rerun passed 54/54. Final exact-HEAD and Preview acceptance remain separately recorded on PR 212.
