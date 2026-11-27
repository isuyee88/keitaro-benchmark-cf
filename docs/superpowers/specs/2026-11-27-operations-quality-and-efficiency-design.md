# Operations Quality and Efficiency Design

- Date: 2026-11-27
- Status: Approved in conversation; awaiting written-spec review
- Scope: Consolidate related product gaps into sequential, business-complete modules
- Related baseline: `docs/module-delivery-plan.md`, `docs/parity-sweep-coverage-2026-11-24.md`, `docs/parity-todo.md`

## 1. Goals

Improve day-to-day affiliate operations by reducing navigation steps, making tables consistently sortable, connecting a Cloudflare account's available zones to domain management, diagnosing missed bot traffic from evidence, and verifying affiliate parameter templates through conversion reporting. Each module is reviewed from its page and component structure through API, persistence, runtime consumers, errors, and performance. Findings are recorded in a Markdown To Do or design plan with reproduction details and acceptance criteria.

Work proceeds in this order:

1. Operations workbench efficiency.
2. Cloudflare account and domain inventory integration.
3. Click quality and bot identification, followed by affiliate template and Sub ID flow.
4. Branch hygiene at each module handoff and delivery close.

Modules are delivered in sequence. Shared contracts are recorded before implementation, and a module is not considered complete from screenshots, isolated tests, or deployment health alone; evidence must cover the stated business path.

## 2. Cross-Functional Review

Each module has one implementation owner responsible for integrating the result. Specialist reviews are assigned by concern:

- UI/UX: visual hierarchy, layout, accessibility, discoverability, and interaction paths.
- Affiliate operations: campaign setup, affiliate network templates, source parameters, outbound substitution, postbacks, and reporting semantics.
- Backend/data: API contracts, validation, persistence, query behavior, sorting, and runtime consumers.
- Cloudflare/security: account scope, API permissions, credential handling, audit boundaries, and externally visible changes.
- QA: independent end-to-end workflows, error states, regression coverage, and evidence integrity.

Specialists provide bounded evidence and review findings. The module owner resolves conflicts and avoids concurrent edits to shared files. Reviews do not replace real workflow verification.

## 3. Module 1: Operations Workbench Efficiency

### User outcome

From reports, click logs, conversion logs, and object lists, an operator can open the referenced Campaign, Offer, Source, or other supported entity directly in its editable configuration. Data columns can be sorted consistently, and entity names have explicit input limits.

### Design

- Render entity names and IDs as links to the corresponding entity edit/configuration route. When a name is unavailable, show the ID fallback without linking to an incorrect entity.
- Keep the link target in an editable state. Preserve the existing return path or query context where the application already supports it.
- Define sortable columns by data type and server support. Numeric values such as clicks and cost, geographic values such as country and city, and other supported data fields receive ascending/descending sorting. Action and selection columns are not sortable.
- Keep frontend sort state, URL state, request parameters, server allowlists, and result ordering consistent. Use type-aware comparisons and deterministic tie-breakers.
- Enforce name limits at both the shared API/schema boundary and the form. Campaign names use the user-proposed maximum of 32 characters. Determine the Offer maximum after checking existing validation, storage constraints, UI behavior, and existing records; do not truncate historical names.
- Existing in-progress changes in the worktree are evidence to inspect and preserve, not an assumed completed implementation.

### Acceptance

- From each applicable log/report surface, Campaign, Offer, and Source references open the correct editable entity; missing labels remain safely readable.
- Every supported data column in the agreed object/report matrix sorts in both directions, with URL/API values and visible row order agreeing. Numeric and geographic cases are explicitly included.
- Boundary tests cover maximum length, one character over, whitespace normalization, API rejection, form behavior, and reading legacy longer records.
- Review responsive layout, keyboard operation, loading/error states, request count/latency, and large-name rendering on the whole affected page/module.

Existing issue candidates include #486, #141, and #555. Before implementation, confirm current remote state and move each unique acceptance requirement to one primary issue/module without duplicating completed work.

## 4. Module 2: Cloudflare Account and Domain Inventory

### User outcome

The domain management page can discover zones available to the configured Cloudflare account and let an operator register a chosen domain for a platform purpose such as tracking or landing-page hosting.

### Initial credential and permission boundary

- Use a Cloudflare API Token supplied as a Worker Secret for the first release. The UI reports connection status and discovered domains but never receives or returns the token.
- Start with read-only Zone access sufficient to list the intended account's zones. Keep account/resource scope as narrow as possible while still meeting the agreed inventory requirement.
- Use the Cloudflare Zones list API with pagination and explicit timeout/error handling.
- The first release only reads Cloudflare inventory and changes the platform's own domain-purpose association. It does not create or modify DNS records, WAF rules, or other Cloudflare configuration.
- Any future Cloudflare write operation requires a separate permission design, audit trail, and explicit release boundary.

### Acceptance

- Verify missing, invalid, revoked, and insufficiently scoped tokens; Cloudflare API timeout/rate/error responses; pagination; empty inventory; and successful account inventory.
- Verify existing-zone selection, duplicate/occupied platform domain handling, purpose changes, refresh behavior, and clear recovery states.
- Confirm secrets do not appear in browser responses, regular logs, persisted plaintext, or error details.
- Record UI state, request/response contract, backend behavior, and any unavailable Cloudflare account resources without implying write support.

## 5. Module 3A: Click Quality and Bot Identification

### Review window and evidence

Use a rolling 168-hour window ending at the execution time on 2026-11-27, record exact UTC bounds and Asia/Tokyo display bounds, and report the actual source and coverage. Analyze real click logs and available request context read-only. If real data or context is unavailable, record that gap; synthetic samples must not be presented as production findings.

### Diagnosis and changes

- Classify reviewed samples as likely bot/automation, known internal validation traffic, likely human, or insufficient evidence.
- Treat parameter mismatches as a diagnostic clue, not a standalone bot verdict.
- Cross-check user agent, IP/ASN, Cloudflare request fields, Campaign/Flow, source and Sub ID values, destination, click identity, and conversion/postback association.
- Identify false negatives and false positives, then turn reproducible examples into a versioned regression set with explicit evidence and expected verdict.
- Improve only the demonstrated root causes; verify changes against the regression set and run a broader omission review across adjacent bot signals.
- Do not change production enforcement mode or delete historical data as part of the review.

Review the existing open bot-identification PR #557 and current local changes before implementing overlapping behavior. Preserve its evidence and state; do not assume its open PR is merged or fully accepted.

### Acceptance

- Report exact time range, sample counts, classification counts, source coverage, missing fields, and ambiguity.
- For each changed rule, show a prior failing example, expected evidence, fixed verdict, and a human/benign counterexample to guard against false positives.
- Keep shadow/enforce behavior and production changes within the existing authorization and delivery gates.

## 6. Module 3B: Affiliate Template and Sub ID Flow

### User outcome

Affiliate network and campaign configuration flows correctly through template import, input validation, source mapping, click-time parsing, offer URL construction, postback attribution, logs, and reports.

### End-to-end contract

Audit and verify this sequence as one operational chain:

`Network/template setup -> import and validation -> Source/Sub ID mapping -> Campaign inbound parsing -> Offer outbound macro substitution -> affiliate postback -> click/conversion logs and reports`

For each supported template, check required fields, parameter names, macro semantics, reserved-key collisions, empty/missing value behavior, and schema compatibility. Use a traceable test click to verify the actual outbound URL and a corresponding postback to verify attribution and report visibility.

### Acceptance

- Maintain a template-to-input/output mapping matrix with field name, producer, consumer, required/optional status, and missing-value behavior.
- Test valid and invalid imports, aliases, duplicate/reserved keys, URL encoding, empty values, and legacy template data.
- Verify an actual configured outbound URL and a corresponding postback/conversion result using authorized simulation data. Do not use a mock-only test as proof of the end-to-end chain.
- Add each discovered gap to the Markdown To Do or a focused design plan with reproduction input, actual/expected behavior, ownership, dependencies, and acceptance criteria.
- Do not automatically delete remote test records.

## 7. Module 4: Branch Hygiene

At every module handoff and delivery close, inventory local and remote branches against the latest `origin/main`.

A branch may be deleted only after confirming all of the following:

1. Its commits are contained in the latest `origin/main` or the hosting platform confirms its pull request is merged.
2. No open pull request or dependent work still references it.
3. No worktree currently uses the branch.
4. It is not the current branch or a protected/default branch.

Prune stale remote-tracking references after confirming the remote branch is gone. Preserve unmerged branches. If a merged branch remains checked out in a worktree, record its path and state; do not delete or reset that worktree automatically to satisfy branch cleanup. Record branch, merge evidence, occupancy check, and action in a Markdown delivery record.

## 8. Delivery and Evidence Rules

- Work against the exact current repository state and re-read issue/PR status before taking ownership of work.
- Preserve all pre-existing staged, unstaged, and untracked changes. Do not fold unrelated user work into a module commit.
- Keep one module's implementation and acceptance together, with independent review before delivery.
- Use focused tests during development and run the repository's required preflight and module stage at the frozen exact HEAD according to `AGENTS.md`.
- Remote business verification may use the authorized simulated-production resources for adding/updating test records; deletion and purge remain separately authorized operations.
- Do not bypass PR, migration, release, or evidence gates. Deployment remains through the repository's guarded entry point after an independently reviewed merged PR.
- Documentation findings belong in the canonical `docs/parity-todo.md`, module delivery plan, or a focused design/evidence document; avoid creating duplicate status sources.

## 9. Out of Scope

- Replacing the frontend framework or rewriting all pages as a prerequisite.
- Automatically changing Cloudflare DNS/WAF configuration in the read-only domain-inventory release.
- Enabling or changing production bot enforcement based only on an uncalibrated seven-day review.
- Deleting historical/remote business data or worktrees as part of branch cleanup.
- Claiming full-system parity from a single module's acceptance evidence.
