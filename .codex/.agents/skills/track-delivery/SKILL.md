---
name: track-delivery
description: Run this Cloudflare Workers tracking-platform repository through planning, implementation, validation, PR review, release, and cloud verification using its real scripts and safety gates.
---

# Track Delivery Workflow

Use this skill for changes or operations in this repository. Start with the current `AGENTS.md`, then load only the stage-specific guidance needed. Use `codex-lifecycle` to choose the tool, MCP, memory, review, or retrospective surface. Do not duplicate project facts that already live in the runbooks.

## Project Shape

This is a TypeScript/Hono Cloudflare Worker with a React 19/Vite SPA, hosted together through `@cloudflare/vite-plugin`. Runtime data services include D1, Analytics Engine, SQLite-backed Durable Objects, KV, rate-limit bindings, and one Cron trigger. CI builds PR Previews and runs Playwright against them; production deploy is automated from the protected-by-workflow main path.

## Plan

- For planned work, read the linked GitHub Issue and milestone; Issues are the work-state source of truth. Follow `docs/github-workflow.md` for labels, PRs, and acceptance evidence.
- Retrieve only relevant mem0 categories before planning, then treat `AGENTS.md` and the runbooks as authoritative when memory and repository documents conflict.
- For a complex feature or cross-module change, delegate a plan to `planner` before editing. For a platform or data-model decision, ask `architect`; for unfamiliar Cloudflare/Wrangler behavior, retrieve the current official docs through the Cloudflare Docs MCP and inspect the installed Wrangler schema.
- Treat stable constraints in `AGENTS.md`, `ops/runbook/cicd.md`, and `ops/runbook/deploy.md` as release contracts. Do not copy mutable issue lists into planning docs.

## Implement

- For behavior changes, use `tdd-workflow`: add a focused failing test, implement the smallest change, then refactor with tests green. Prefer immutable updates and validate inputs at system boundaries.
- Use the official Cloudflare skills (`cloudflare`, `workers-best-practices`, `wrangler`, `durable-objects`) for platform code. Do not take generic Wrangler guidance that conflicts with this repository's single Worker, explicit `ENVIRONMENT` variable, or deployment wrapper.
- For D1 changes, use the `d1-migrations` skill in this directory. Read existing migrations and the expand-only guard before editing.

## Validate

- Core verification: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run check:bundle`.
- Run `npm run test:e2e` for UI or browser-flow changes. Keep local checks distinct from remote Preview E2E and production-only review tests.
- Before pushing, run `node ops/scripts/dev/preflight-push.mjs` for the changed-file checks or `node ops/scripts/dev/preflight-push.mjs --full` for the full local gate. Exit 2 means the remote environment is unavailable; report it as an environment failure, not a code-check pass or failure.
- After code changes, delegate a read-only review to `reviewer`; include `cloudflare-reviewer` for Worker/data changes and `release-gate-auditor` for migrations, workflows, deployment, or release changes. Load `security-review` for auth, outbound requests, secrets, or other security-sensitive changes.

## PR And Release

- Use `github-ops` and the authenticated `gh` CLI for Issue/PR/check operations. Confirm `gh auth status` without printing credentials. Do not push directly to `main`; use the repository PR workflow.
- Check PR status with `gh pr checks <number>`. CI must pass verification before Preview/deploy steps. For UI changes, confirm Preview E2E results and review artifacts on failure.
- Production and shared staging commands use `node ops/run.mjs deploy prod|staging`; both dispatch and await the same guarded main GitHub deployment workflow after exact-commit evidence checks. Feature validation uses the isolated PR Preview. Do not upload the shared Worker locally or run bare `wrangler deploy`. Follow the documented health and explicitly configured click fixture checks; skipped checks are not passes.
- The user has authorized local development to read and write simulated production data directly, including D1 inserts and updates, without per-write approval or switching to Preview resources. Deletion, purge, and irreversible cleanup require separate explicit approval, including automated test teardown. Production deployment authorization and the applicable migration/release gates remain in force. A Cloudflare MCP tool does not bypass those gates. Normal production deployment proceeds through the repository's CI workflow after merge.

## Verify And Record

- Use the environment-specific health URL with `node ops/run.mjs health <url>` and follow `ops/runbook/deploy.md` for staging or production smoke tests. Keep local-only results separate from remote hard-gate results.
- Report the exact commands, environment, outcome, and exit code for completed checks. Record only durable project knowledge, decisions, workflows, root-cause/fix pairs, or measured results according to the mem0 policy in `AGENTS.md`.

## Related Skills

Load `codex-lifecycle`, `tdd-workflow`, `verification-loop`, `e2e-testing`, `playwright`, `github-ops`, and `security-review` only when their stage applies. Cloudflare platform skills and the official account API MCP are optional user capabilities. Verify actual plugin installation before relying on them; the project Docs MCP is independent.

For toolchain changes follow `ops/runbook/codex.md` and run its offline configuration/tests gates. `npm run deploy -- staging|prod` delegates to the repository wrapper and requires an explicit environment. Staging shares the production Worker/D1; local development may read and write this simulated data under the standing authorization in `AGENTS.md`. Deletion still requires separate approval.
