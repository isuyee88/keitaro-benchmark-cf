# Parity Execution TODO

Date: 2026-11-20
Owner: main agent
Reference: Keitaro demo, frozen screenshots, current code, GitHub Issues

## Rules

- Use one page on both systems.
- Use one viewport on both systems.
- Use one input set on both systems.
- Use one action order on both systems.
- Record every output.
- Record every error.
- Use rendered browser evidence.
- Do not use `curl` as browser evidence.
- Do not use a static screenshot as interaction evidence.
- Keep mock, remote, and production evidence separate.
- Do not delete remote data.
- Do not run a raw `wrangler deploy`.
- Keep unrelated user changes.

## Round Protocol

1. Read the parity card.
2. Freeze the route and viewport.
3. Freeze the fixture data.
4. Run the same actions on both pages.
5. Capture DOM, fields, URL, console, network, and screenshot data.
6. Write a failing test.
7. Fix the smallest module scope.
8. Run focused tests.
9. Run the same browser steps again.
10. Compare outputs.
11. Request independent QA.
12. Record the command and exit code.

## Evidence Contract

Each parity run must write:

- route and full URL;
- browser and viewport;
- input fixture name;
- ordered action list;
- DOM and field snapshot;
- screenshot for each stable step;
- console errors and warnings;
- relevant network responses;
- output values;
- difference list;
- command and exit code;
- unresolved items.

## Phase 0: Baseline

- [ ] Confirm current branch and exact worktree changes.
- [ ] Confirm GitHub Issues #436, #437, and #438.
- [ ] Confirm current route map.
- [ ] Confirm the frozen Keitaro screenshot set.
- [ ] Confirm the Edge CDP endpoint at `127.0.0.1:9222`.
- [ ] Restore the CC GUI browser path when its host is available.
- [ ] Mark CDP fallback evidence as browser-rendered evidence.
- [ ] Record a baseline for the shell at 1280x720 and 1440x900.
- [ ] Record a baseline for Dashboard.
- [ ] Record a baseline for Campaign editor.
- [ ] Record a baseline for Click log.
- [ ] Record a baseline for Domains.
- [ ] Record a baseline for Settings Main.
- [ ] Record a baseline for Tracking Link.

Exit condition:

- The baseline has route, viewport, fixture, screenshot, DOM, and console data.
- The baseline does not claim unverified behavior.

## Phase 1: Shared Shell

Scope: `AppShell`, router, navigation, theme, global search, help, account, notification.

- [ ] Compare top bar geometry.
- [ ] Compare navigation order.
- [ ] Compare group expansion.
- [ ] Compare active route state.
- [ ] Compare global search behavior.
- [ ] Compare help and notification behavior.
- [ ] Compare account menu behavior.
- [ ] Compare dark and light states.
- [ ] Compare narrow viewport behavior.
- [ ] Add shell parity tests.
- [ ] Add shell CDP capture steps.
- [ ] Run independent QA.

Exit condition:

- Navigation reaches every in-scope route.
- Active and expanded states match the reference.
- Console error count is zero for the tested flow.

## Phase 2: Reports

Scope: Dashboard, Trends, Create report, Click log, Conversion log, Exported reports.

- [ ] Compare KPI blocks.
- [ ] Compare chart axes and tooltip steps.
- [ ] Compare report filters.
- [ ] Compare column picker.
- [ ] Compare column order and persistence.
- [ ] Compare sort and pagination.
- [ ] Compare export output.
- [ ] Compare empty state.
- [ ] Compare loading state.
- [ ] Compare error state.
- [ ] Compare no-permission state.
- [ ] Compare report time zone.
- [ ] Add report parity tests.
- [ ] Run the shared fixture through UI, API, storage, and export.
- [ ] Run independent QA.

Exit condition:

- The same fixture produces the same visible values and export values.
- The same action order reaches the same stable state.

## Phase 3: Objects and Campaign Flow

Scope: Campaigns, Flows, Landings, Offers, Sources, Networks, Domains.

- [ ] Compare list toolbar.
- [ ] Compare search and state filters.
- [ ] Compare table columns.
- [ ] Compare row actions.
- [ ] Compare create flow.
- [ ] Compare edit flow.
- [ ] Compare save status.
- [ ] Compare reopen and readback.
- [ ] Compare copy and archive.
- [ ] Compare relation selectors.
- [ ] Compare campaign tabs.
- [ ] Compare Flow conditions.
- [ ] Compare weights and pools.
- [ ] Compare landing and offer selection.
- [ ] Compare CTA and final attribution.
- [ ] Add object and campaign parity tests.
- [ ] Run the full business journey.
- [ ] Run independent QA.

Exit condition:

- Create, save, reopen, use, and report steps pass with one fixture.
- No field is stored without a consumer or a documented limitation.

## Phase 4: Settings, Maintenance, Users, Integrations

Scope: settings pages, maintenance pages, user page, integration pages.

- [ ] Compare Settings Main fields and aliases.
- [ ] Compare save, retry, and error states.
- [ ] Compare Branding and Appearance.
- [ ] Compare Bot lists and Geo DBs.
- [ ] Compare Conversion types and Custom metrics.
- [ ] Compare Privacy and System.
- [ ] Compare Maintenance Status, Logs, Archive, and Import.
- [ ] Compare Users and access states.
- [ ] Compare Integration list and detail pages.
- [ ] Verify every setting consumer.
- [ ] Verify dangerous actions are guarded.
- [ ] Add settings and maintenance parity tests.
- [ ] Run independent QA.

Exit condition:

- Each setting has a read path, write path, consumer, and failure state.
- Dangerous actions do not delete data during automated verification.

## Phase 5: Tracking and Conversion

Scope: inbound parameters, outbound tracking links, click path, conversions, postbacks.

- [ ] Compare inbound parameter editor.
- [ ] Compare outbound URL builder.
- [ ] Compare macro list and validation.
- [ ] Compare generated URL output.
- [ ] Compare save and readback.
- [ ] Compare click context.
- [ ] Compare conversion payload.
- [ ] Compare idempotent postback behavior.
- [ ] Compare S2S status mapping.
- [ ] Compare cost, revenue, and payout values.
- [ ] Compare attribution and export values.
- [ ] Add unit and integration tests for each contract.
- [ ] Run a real remote business journey.
- [ ] Run independent QA.

Exit condition:

- One click and one conversion can be traced from input to report.
- A repeated callback does not create a duplicate fact.

## Phase 6: Cloudflare Native Advantage and Performance

- [ ] Verify Worker routing and cache headers.
- [ ] Verify D1 query shape and indexes.
- [ ] Verify KV cache semantics and tombstones.
- [ ] Verify Analytics Engine projection limits.
- [ ] Verify Durable Object lifecycle and idempotency.
- [ ] Measure click path p50, p95, and error rate.
- [ ] Measure report and log response time.
- [ ] Record region, timestamp, version, and sample count.
- [ ] Keep local, remote, and production numbers separate.
- [ ] Add only measured SLO gates.
- [ ] Run Cloudflare review.

Exit condition:

- Every performance claim has a command, sample count, environment, and exit code.
- No single session is used as a general reliability claim.

## Phase 7: Tooling and Evidence

- [ ] Make `page-parity.mjs` reusable for all core routes.
- [ ] Make campaign tab capture deterministic.
- [ ] Add same-input action scripts.
- [ ] Add DOM and field fingerprints.
- [ ] Add screenshot and console capture.
- [ ] Add network response capture.
- [ ] Add machine-readable difference output.
- [ ] Add script self-tests.
- [ ] Add an evidence index.
- [ ] Add a parity report per module.

Exit condition:

- A new page can be added with one route entry and one action fixture.
- A failed step reports the exact action and output.

## Phase 8: Final QA and Delivery

- [ ] Run focused unit tests.
- [ ] Run affected integration tests.
- [ ] Run affected E2E tests.
- [ ] Run CDP parity captures.
- [ ] Run build and bundle checks.
- [ ] Run typecheck.
- [ ] Run lint.
- [ ] Run Codex checks.
- [ ] Run one exact-HEAD preflight.
- [ ] Run the reviewed remote stage journey.
- [ ] Request independent reviewer approval.
- [ ] Request Cloudflare review for Worker, D1, KV, AE, or DO changes.
- [ ] Record unresolved gaps.
- [ ] Prepare one module-level PR.
- [ ] Use the guarded release path only after merge.
- [ ] Run one final online system review after all modules.

Final acceptance:

- The result is either `PASS`, `PASS WITH DOCUMENTED ADVANTAGE`, or `OPEN`.
- `OPEN` must list the exact missing evidence.
- The report must not claim 100% when a required evidence class is missing.

