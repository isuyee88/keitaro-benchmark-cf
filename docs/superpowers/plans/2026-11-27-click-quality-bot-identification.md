# Click Quality and Bot Identification Implementation Plan

> **For agentic workers:** Read the approved spec and this plan. Use `superpowers:subagent-driven-development` or `superpowers:executing-plans`; keep data review read-only and assign a privacy-aware independent reviewer.

**Goal:** Explain missed bot/internal-test clicks with evidence, improve only proven root causes, and preserve human traffic through counterexample tests.

**Architecture:** Start by reconciling open PR #557 and current local bot/click changes. Query a bounded real 168-hour sample read-only, compare raw click and conversion context where available, then version reproducible cases and adjust the existing evidence/verdict path without changing production enforcement by default.

**Tech Stack:** Cloudflare Workers, Analytics Engine, D1/ClickContextShard, TypeScript, Node.js, Vitest, controlled read-only remote queries.

**Spec:** `docs/superpowers/specs/2026-11-27-operations-quality-and-efficiency-design.md` §5

## Global Constraints

- Use a rolling 168-hour window ending at the execution time on 2026-11-27, record exact UTC bounds and Asia/Tokyo display bounds, and report the actual source and coverage.
- Treat parameter mismatches as a diagnostic clue, not a standalone bot verdict.
- Analyze real click logs and available request context read-only. If real data or context is unavailable, record that gap; synthetic samples must not be presented as production findings.
- Do not change production enforcement mode or delete historical data as part of the review.
- Preserve all pre-existing staged, unstaged, and untracked changes.

## File Map

- `src/lib/bot-evidence.ts`, `src/lib/bot-evidence.test.ts`: explainable evidence and verdict behavior.
- `src/lib/click-request-context.ts`, `src/lib/click-context-bot-evidence.test.ts`, `src/routes/click.ts`: capture and persist request-time evidence.
- `src/lib/clicks.ts`, `src/routes/clicks.ts`: bounded read-only click sample/query fields.
- `ops/scripts/dev/bot-replay.mjs`: existing read-only replay, currently focused on conversion-producing click contexts.
- `ops/scripts/dev/bot-replay.test.mjs` (create if no existing test): query bounds, redaction, classification aggregation.
- `docs/parity-sweep-coverage-2026-11-24.md`, `docs/parity-todo.md`, and a dated evidence report: source coverage, findings, and acceptance.

### Task 1: Reconcile PR, Local Work, and Data Sources

- [ ] Read #557 PR review/check status and determine whether to consume its branch, wait for merge, or isolate only a non-overlapping follow-up; do not duplicate or rewrite its unmerged work.
- [ ] Inspect current changed files and identify the exact source of all new bot and click changes already present in the worktree.
- [ ] Map the 168-hour click query to the real available fields in Analytics Engine and ClickContextShard; distinguish raw click coverage from converted-click-only coverage.
- [ ] Confirm read credentials, rate/volume bounds, and permitted output location before issuing remote SELECT requests.

### Task 2: Produce a Privacy-Safe Seven-Day Evidence Set

**Files:** Extend the read-only replay/query tooling only where existing read APIs cannot cover all clicks; add a dated Markdown evidence report.

- [ ] Compute exact `[start_utc, end_utc)` bounds from execution time and print the Asia/Tokyo display interval.
- [ ] Query bounded pages with stable pagination, explicit field selection, and no writes; record sample count and fields unavailable by source.
- [ ] Classify samples as likely automation/bot, known internal validation, likely human, or insufficient evidence using corroborating signals.
- [ ] Aggregate by verdict/reason/Campaign/source/parameter completeness without writing raw IP or full UA into committed evidence; retain only controlled local raw evidence when essential and authorized.
- [ ] Cross-check click identity, route outcome/destination, Sub IDs, Cloudflare request context, and conversion/postback association for representative misses.
- [ ] Document false-negative examples, benign counterexamples, ambiguity, coverage gaps, and the narrowest proven root cause.

### Task 3: Add Regression Cases Before Changing Rules

**Files:** `src/lib/bot-evidence.test.ts`, `src/lib/click-context-bot-evidence.test.ts`, and a versioned golden fixture with minimized/redacted fields.

- [ ] Add failing tests for each real false negative using only the signals captured by the production path.
- [ ] Add a benign browser/forwarded-client counterexample for each proposed heuristic.
- [ ] Assert that a parameter mismatch alone does not yield a bot verdict.
- [ ] Assert ordering/stability of reason codes and behavior for absent/unknown fields.

### Task 4: Implement Root-Cause Fix and Validate Adjacent Cases

**Files:** Modify only evidence production/evaluation files justified by Task 2; update source comments/contracts when semantics change.

- [ ] Implement the minimum rule or field-preservation fix that turns each reproducible missed case into the expected verdict.
- [ ] Keep uncertain evidence as suspected/unknown or shadow-only; do not silently turn weak signals into an enforcement rule.
- [ ] Replay the new golden set and representative human/forwarded cases; report false-positive proxy counts with sample caveats.
- [ ] Run `npm exec vitest run src/lib/bot-evidence.test.ts src/lib/click-context-bot-evidence.test.ts` plus affected click route tests.

### Task 5: Independent Review and Handoff

- [ ] Bot/security reviewer checks reason explainability, signal independence, forwarding exceptions, privacy minimization, and enforcement boundaries.
- [ ] QA repeats the read-only query or verifies archived query output is tied to exact bounds and script hash.
- [ ] Run typecheck, focused click E2E/replay, build, and exact-HEAD stage where the behavior reaches the real remote click path.
- [ ] Update #500/#557 or the correct primary issue with exact evidence; list remaining blind spots rather than claiming complete bot detection.
