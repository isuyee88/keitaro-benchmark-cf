# Full-site Audit Evidence, 2026-11-09

## Scope And Evidence

Targets: https://p.isuyee.com and https://demo.keitaro.io/admin/#!/dashboard/.
Flow reference: https://docs.keitaro.io/en/campaigns-and-streams/streams.html.

This is an initial evidence checkpoint, not a completed full-site comparison or a production acceptance report. The requested scope includes layout, business workflows, interactions, APIs, and persisted field semantics for every page. Production test-object creation, editing and archiving is authorized, but no objects were created during this checkpoint.

The built-in browser observed the production Campaign list, the Keitaro Dashboard, and the official Streams documentation. Subsequent tab discovery timed out. Source inspection and local tests below must not be interpreted as live reproduction on either site. No comparative visual score is assigned without paired page evidence.

## Coverage Matrix

Every pending workflow requires paired desktop/mobile layout observations, relevant tabs/dialogs, loading/error/empty/populated/disabled/saving states, request/response inspection with credentials removed, and persistence checks after reload. CRUD verification must use clearly named `Codex Audit` objects and finish with recoverable archive cleanup.

| Surface | Workflow and contract to compare | Current evidence | Still required in built-in browser |
| --- | --- | --- | --- |
| Login, shell, navigation | Session expiry, return URL, search, help, account, system status, keyboard/focus | Local regression suite exists | Both sites, responsive layout and session transitions |
| Dashboard `/` | Date/timezone/campaign scope, KPI/chart agreement, recent clicks, links | Source confirms scope mismatch | Paired historical window and campaign reproduction |
| Campaigns `/campaigns`, `/campaigns/new`, `/campaigns/:id` | Search/sort/filter/page/export, groups, clone/state/archive, five editor tabs, tracking URL, parameters, S2S, nested Flows | Production list observed; source and focused local tests for catalogs | Create/edit/reload/clone/archive, dirty navigation, domain/source linkage |
| Flows `/flows`, `/flows/new`, `/flows/:id` | Campaign ownership, priority/order, schema destinations/weights, filters, monitoring, notes, clone/archive | Official docs observed; API tests for scope and malformed rows | Forced/regular/default routing, ordering, schema modes, import/export/equalize, persistence and runtime |
| Offers `/offers`, `/offers/new`, `/offers/:id` | URL/macros, payout/currency, network/group, cap and lifecycle | Source confirms shared catalog (no campaign ownership field) | Complete CRUD and runtime destination behavior |
| Landings `/landings`, `/landings/new`, `/landings/:id` | URL/folder/ZIP/preview, groups, archive/restore and Flow linkage | Source catalog consumers inspected | Complete CRUD, file validation, preview and routing |
| Sources `/sources`, `/sources/new`, `/sources/:id` | Templates, tracking parameters, postback fields, group/filter | Source catalog consumers inspected | Template editing, CRUD/reload and Campaign propagation |
| Networks `/networks`, `/networks/new`, `/networks/:id` | Templates, postback URL/macros, offer linkage | Source catalog consumers inspected | CRUD/reload and outbound postback behavior |
| Domains `/domains`, `/domains/new`, `/domains/:id` | Batch create, validation, assignment/replacement, health/status | Local regression suite exists | Complete CRUD, invalid/duplicate input and dependency handling |
| Groups `/groups`, `/groups/new`, `/groups/:id` | Type/scope, assignment, cross-page bulk operations | Complete catalog loading included in fix | CRUD, assignment persistence and restore behavior |
| Trends `/trends`, `/reports/trends` | Date granularity, timezone, Campaign scope and navigation | Routes inventoried | Paired aggregation and drill-down |
| Create Report `/reports/create` | Groupings, metrics, filters, sort, saved/exported output | Local regression suite exists | Paired field inventory and result/API reconciliation |
| Click Log `/reports/clicks` | Columns, filters, cursor paging, export and detail | Local regression suite exists | Real request boundaries, field semantics and linked entities |
| Conversion Log `/reports/conversions` | Status/revenue/payout, filtering, paging and export | Local regression suite exists | Real attribution and postback-to-row reconciliation |
| Exported Reports `/reports/exported` | History, pagination, download, error/empty states | Source confirms first-100 limit | Real history navigation and file/content checks |
| Settings `/settings/main`, `/settings/bots`, `/settings/system`, `/settings/privacy` | Field validation, save/reload, runtime effect, save failure | Source inspected; existing runtime tests | Paired settings inventory and isolated runtime checks |
| Settings `/settings/branding`, `/settings/appearance` | Capabilities, theme/branding persistence | Routes inventoried | Paired UI and persistence; avoid altering shared configuration |
| Settings `/settings/custom-metrics`, `/settings/conversion-types`, `/settings/geo-dbs` | CRUD, expressions/types/data sources and reporting effect | Routes inventoried | Field validation, dependency handling and reporting/runtime effect |
| Maintenance `/maintenance/geo-profiles` | List CRUD, bulk values and filter linkage | Routes inventoried | CRUD/reload and Flow filter integration |
| Maintenance `/maintenance/logs` | Search, level/date filters, summaries and paging | Source confirms first-100/client-filter limitation | Real older-record reachability and summary reconciliation |
| Maintenance `/maintenance/archive` | Object dependencies, archive/restore, selection | Local regression suite exists | Authorized test-object archive/restore; no permanent purge |
| Maintenance `/maintenance/import` | CSV validation/preview, partial failure, idempotency | Local regression suite exists | Isolated test-conversion import and result reconciliation |
| Users `/users` | Roles, permissions, account lifecycle and denial states | Source shows capability limitations | Paired inventory; access changes require their own authorization |
| Integrations `/integrations` and six details | Google Ads, TikTok, Facebook cost/conversion, Cloudflare, Namecheap; configuration, sync, failures | Routes inventoried; disabled capabilities require existing-Issue reconciliation | Paired configuration and status flows; do not create credentials |
| Global dialogs/actions | Filtering lists, postback, object actions, date picker, columns, bulk selection, status/about | Catalog consumers inspected; local regressions exist | Open each entry, cancel/confirm, focus return, errors and persisted effects |

## Confirmed Source Findings

- Campaign Flow selection fetched one global page and then filtered locally. Server-side campaign filtering must precede pagination and count. Relationship catalogs also truncated at one page.
- Offers are shared objects; filtering them by a nonexistent `campaign_id` removed valid schema destinations.
- Flow row parsing could throw outside the validation response or silently skip non-array input. Validation must finish before any mutation.
- Dashboard summary does not carry the same campaign/end-time scope as charts; recent-click scope also needs reconciliation.
- Maintenance Logs and Exported Reports cannot reach records beyond their first 100 through the current UI/API contract.
- Flow creation can persist the parent before schema-row persistence fails. Flow detail masks schema-row read errors as an empty schema. These require a separate atomicity/error-handling fix.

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

Coverage percentage was not measured. Full local/Preview E2E and live acceptance evidence must be recorded separately. No deployment or merge has been performed.
