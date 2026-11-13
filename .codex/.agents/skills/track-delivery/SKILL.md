---
name: track-delivery
description: Run this Cloudflare Workers tracking-platform repository through planning, implementation, validation, PR review, release, and cloud verification using its real scripts and safety gates.
---

# Track Delivery Workflow

Use this skill for changes or operations in this repository. Start with the current `AGENTS.md`, then load only the stage-specific guidance needed. Use `codex-lifecycle` to choose the tool, MCP, memory, review, or retrospective surface. Do not duplicate project facts that already live in the runbooks.

## Project Shape

This is a TypeScript/Hono Cloudflare Worker with a React 19/Vite SPA, hosted together through `@cloudflare/vite-plugin`. Runtime data services include D1, Analytics Engine, SQLite-backed Durable Objects, KV, rate-limit bindings, and one Cron trigger. GitHub Actions is disabled by the user's 2026-11-13 decision. Verify locally against the remote simulated production bindings, merge a normal PR, then use the guarded local Cloudflare release path in `ops/runbook/local-release.md`.

## Plan

- For planned work, read the linked GitHub Issue and milestone; Issues are the work-state source of truth. Follow `docs/github-workflow.md` for labels, PRs, and acceptance evidence.
- Retrieve only relevant mem0 categories before planning, then treat `AGENTS.md` and the runbooks as authoritative when memory and repository documents conflict.
- For a complex feature or cross-module change, delegate a plan to `planner` before editing. For a platform or data-model decision, ask `architect`; for unfamiliar Cloudflare/Wrangler behavior, retrieve the current official docs through the Cloudflare Docs MCP and inspect the installed Wrangler schema.
- Treat `AGENTS.md` and `ops/runbook/local-release.md` as current release contracts; the former Actions runbooks are historical. Do not copy mutable issue lists into planning docs.

## Implement

- For behavior changes, use `tdd-workflow`: add a focused failing test, implement the smallest change, then refactor with tests green. Prefer immutable updates and validate inputs at system boundaries.
- Use the official Cloudflare skills (`cloudflare`, `workers-best-practices`, `wrangler`, `durable-objects`) for platform code. Do not take generic Wrangler guidance that conflicts with this repository's single Worker, explicit `ENVIRONMENT` variable, or deployment wrapper.
- For D1 changes, use the `d1-migrations` skill in this directory. Read existing migrations and the expand-only guard before editing.

## Validate

- Freeze each stage before running `node ops/scripts/dev/preflight-push.mjs` once on its clean exact HEAD. It covers lint, typecheck, unit, ops and Codex checks; the push hook reuses the same HEAD/tree receipt. Use `--full` only when a forced rerun is justified.
- During implementation, run focused RED/GREEN and affected browser journeys. Reuse unchanged source/environment evidence; do not make each agent rerun the complete suite. Keep mock browser results distinct from actual remote API/data verification.
- Start `npm run dev:remote` in this checkout on a dedicated port and run `stage-verify.mjs --base <loopback-origin> --check <reviewed-business-script>`. This certifies build/bundle, exact source/artifact hashes and real remote business results. Environment failures and skipped checks are not passes.
- After code changes, delegate a read-only review to `reviewer`; include `cloudflare-reviewer` for Worker/data changes and `release-gate-auditor` for migrations, workflows, deployment, or release changes. Load `security-review` for auth, outbound requests, secrets, or other security-sensitive changes.

## PR And Release

- Use `github-ops` and the authenticated `gh` CLI for Issue/PR/check operations. Confirm `gh auth status` without printing credentials. Do not push directly to `main`; use the repository PR workflow.
- Publish the real `local/preflight` status after push. Inspect the PR with `readLocalPrEvidence`, confirm its head contains current main, and record independent review before normal merge. Never fabricate or wait for retired Actions checks.
- Production and shared staging commands use `node ops/run.mjs deploy prod|staging [--yes]`. Only a clean exact remote main with the actual merged PR, archived local receipts, identical PR/merge trees and verified artifact can upload. The local runner preserves drift, expand-only, DO lifecycle, capture, strict production checks and safe recovery. Never run bare `wrangler deploy`; `--yes` only skips confirmation.
- The user has authorized local development to read/write simulated production data and phased releases. Reviewed compatible schema expansion may run through `ops/run.mjs d1 migrate prod` before remote stage verification when new code requires it, with real drift/expand-only evidence. Deletion, purge, contraction and irreversible cleanup require separate explicit approval. A Cloudflare MCP tool does not bypass the guarded entrypoints.

## Verify And Record

- Follow `ops/runbook/local-release.md`: strict production verification must confirm eight passes, zero failures and zero skips against the actual version. Follow with the stage's targeted online business acceptance. Record commit, PR, release UUID, Cloudflare version/deployment and remaining limits; only then close accepted scope.
- Report the exact commands, environment, outcome, and exit code for completed checks. Record only durable project knowledge, decisions, workflows, root-cause/fix pairs, or measured results according to the mem0 policy in `AGENTS.md`.

## Related Skills

Load `codex-lifecycle`, `tdd-workflow`, `verification-loop`, `e2e-testing`, `playwright`, `github-ops`, and `security-review` only when their stage applies. Cloudflare platform skills and the official account API MCP are optional user capabilities. Verify actual plugin installation before relying on them; the project Docs MCP is independent.

For toolchain changes follow `ops/runbook/codex.md` and run its offline configuration/tests gates. `npm run deploy -- staging|prod` delegates to the repository wrapper and requires an explicit environment. Staging shares the production Worker/D1; local development may read and write this simulated data under the standing authorization in `AGENTS.md`. Deletion still requires separate approval.
