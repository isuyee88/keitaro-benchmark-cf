# Affiliate Template and Sub ID Flow Implementation Plan

> **For agentic workers:** Read the approved spec and this plan. Use `superpowers:subagent-driven-development` or `superpowers:executing-plans`; appoint an affiliate-operations reviewer to validate real template semantics.

**Goal:** Make affiliate network templates, source parameters, click attribution, outbound substitution, postbacks, logs, and reports agree end to end.

**Architecture:** Reuse the existing Settings `templates` schema, MaxConv-derived template sync, campaign/source inbound alias handling, network offer parameter parser, outbound Sub ID encoding, and postback consumer. Build a traceable mapping matrix first, then fix only broken producers/consumers and verify one configured click-to-postback chain with authorized test data.

**Tech Stack:** TypeScript, React, Zod, Hono, D1, Workers Analytics Engine, Vitest, Playwright, existing `sync-maxconv.mjs` tooling.

**Spec:** `docs/superpowers/specs/2026-11-27-operations-quality-and-efficiency-design.md` §6

## Global Constraints

- Do not use a mock-only test as proof of the end-to-end chain.
- Do not automatically delete remote test records.
- Preserve all pre-existing staged, unstaged, and untracked changes.
- Do not bypass PR, migration, release, or evidence gates.

## File Map

- `src/lib/settings.ts`: source/network template schemas and settings API contract.
- `web/src/pages/EntityEditor.tsx`, `web/src/lib/entities.ts`, `web/src/lib/template-options.ts`: network/source/template editor and import UX.
- `ops/scripts/dev/sync-maxconv.mjs`: MaxConv-derived sources/network templates; upstream currently has no template API.
- `docs/inbound-parameters.md`, `src/lib/campaign-config.ts`, `src/lib/source-config.ts`, `src/routes/click.ts`: inbound alias resolution and click-time source parameters.
- `src/lib/network-offer-parameters.ts`, `src/lib/runtime-outbound.ts`, `src/lib/outbound-subid.ts`, `src/lib/click-url.ts`: outbound mapping and protected click reference.
- `src/routes/postback.ts`, `src/lib/postback-outbound.ts`, `src/routes/postback.integration.test.ts`: callback attribution and outbound postback behavior.
- `src/routes/click.test.ts`, `src/routes/tracking-links.test.ts`, `src/routes/postback.integration.test.ts`, related web tests and E2E specs: validation and full chain.
- `docs/parity-todo.md` and a versioned parameter-mapping matrix: canonical gap and evidence record.

### Task 1: Freeze the Mapping Matrix and Reconcile Existing Changes

- [ ] Inspect current worktree diffs in entity schemas, click, postback, and editor files; identify which are unrelated or already implement the intended mapping.
- [ ] Enumerate supported source/network templates and document for each field: UI name, imported value, canonical input, storage field, runtime consumer, outbound macro, postback key, report field, and missing-value behavior.
- [ ] Confirm whether “red fields” means required fields in each relevant affiliate platform/template; record platform-specific evidence rather than applying one global rule.
- [ ] Read #491, #544, #276, #281, #290, #291, #295, #296, #301 and related open state; consolidate each unique acceptance requirement under one primary module issue.
- [ ] Mark unsupported upstream template APIs explicitly; do not describe MaxConv-derived values as upstream-native templates.

### Task 2: Validate Template Import and Editor Boundaries

**Files:** `src/lib/settings.ts`, `web/src/pages/EntityEditor.tsx`, `web/src/lib/template-options.ts`, and focused tests.

- [ ] Add failing tests for valid import, malformed field, unknown canonical key, duplicate key, reserved key, empty required value, optional empty value, and legacy template round-trip.
- [ ] Validate every imported row against the selected template version before persistence and return row/field-specific errors.
- [ ] Keep template defaults immutable; applying a template must create a new configuration object and preserve operator overrides unless replacement was explicitly selected.
- [ ] Add form-level required/optional indicators and error recovery using existing UI patterns.
- [ ] Run settings schema, editor mapping, and import tests.

### Task 3: Validate Inbound Source and Sub ID Production

**Files:** `docs/inbound-parameters.md`, `src/lib/campaign-config.ts`, `src/lib/source-config.ts`, `src/routes/click.ts`, and related tests.

- [ ] Add failing tests for alias precedence, source-versus-campaign mapping, each supported Sub ID slot, empty values, duplicate aliases, and unknown parameters.
- [ ] Verify the generated tracking link preserves network macros while URL-encoding literal values and stores actual resolved Sub IDs at click time.
- [ ] Fix producer/normalizer mismatches without changing canonical Sub ID storage semantics.
- [ ] Verify logs/reports expose the same stored value that the campaign filter and template preview claim was captured.

### Task 4: Validate Outbound Offer and Postback Round Trip

**Files:** `src/lib/network-offer-parameters.ts`, `src/lib/runtime-outbound.ts`, `src/lib/outbound-subid.ts`, `src/lib/click-url.ts`, and `src/routes/postback.integration.test.ts`.

- [ ] Add failing tests that build the real configured offer URL and assert each required macro resolves exactly once, reserved click identifiers cannot be overridden, and literal values remain correctly encoded.
- [ ] Create a traceable click through the authorized remote-development path and record click ID, selected Campaign/Offer/Network, and actual outbound URL with secrets removed.
- [ ] Submit the corresponding valid postback through the actual endpoint and verify idempotency, attribution, stored conversion fields, and log/report visibility.
- [ ] Verify invalid/missing callback identifiers fail safely and do not attribute to a different click.
- [ ] Do not delete the resulting remote test records; record their identifiers for later reconciliation.

### Task 5: Cross-Functional Review and Handoff

- [ ] Affiliate-operations reviewer validates the mapping matrix against the source platform configuration and expected callback semantics.
- [ ] Backend/security reviewer checks validation at boundaries, parameter allowlists, encoding, reserved-key protection, and attribution scope.
- [ ] QA repeats the UI import → tracking-link → click → postback → report workflow and checks failure/retry states.
- [ ] Run focused Vitest, typecheck, relevant Playwright, build, and exact-HEAD remote stage.
- [ ] Update canonical docs/issues with tested templates, actual request values (redacted), exact evidence, limitations, and one module PR.
