---
name: track-delivery
description: Run this Cloudflare Workers tracking-platform repository through planning, implementation, validation, PR review, release, and cloud verification using its real scripts and safety gates.
---

# Track Delivery Workflow

Use this skill for changes or operations in this repository. Start with the current `AGENTS.md`, then load only the stage-specific guidance needed. Use `codex-lifecycle` to choose the tool, MCP, memory, review, or retrospective surface. Do not duplicate project facts that already live in the runbooks.

## Project Shape

This is a TypeScript/Hono Cloudflare Worker with a React 19/Vite SPA, hosted together through `@cloudflare/vite-plugin`. Runtime data services include D1, Analytics Engine, SQLite-backed Durable Objects, KV, rate-limit bindings, and one Cron trigger. PRs targeting `main` are verified by GitHub Actions (`.github/workflows/ci.yml`); once blocking CI gates pass and the PR is merged into `main`, `.github/workflows/deploy.yml` automatically runs `node ops/run.mjs deploy prod --yes --bypass` and verifies `/api/health` plus `wrangler deployments status` (100% active tag). Manual local deployment via `ops/runbook/local-release.md` is retained only as an emergency or strict-evidence fallback.

## Plan

- For planned work, read the linked GitHub Issue and milestone; Issues are the work-state source of truth. Follow `docs/github-workflow.md` for labels, PRs, and acceptance evidence.
- Retrieve only relevant mem0 categories before planning, then treat `AGENTS.md` and the runbooks as authoritative when memory and repository documents conflict.
- For a complex feature or cross-module change, delegate a plan to `planner` before editing. For a platform or data-model decision, ask `architect`; for unfamiliar Cloudflare/Wrangler behavior, retrieve the current official docs through the Cloudflare Docs MCP and inspect the installed Wrangler schema.
- Treat `AGENTS.md`, `.github/workflows/ci.yml`, `.github/workflows/deploy.yml`, and `ops/runbook/local-release.md` as current release contracts. Do not copy mutable issue lists into planning docs.
- Apply the user's 2026-11-14 revision: group related gaps by business module across UI, API, persistence and runtime. One Issue is not one release. Reuse implemented behavior and accepted evidence; assign each gap one owner and one shared journey. Follow `docs/module-delivery-plan.md` for stable scope routing.

## Implement

- For behavior changes, use `tdd-workflow`: add a focused failing test, implement the smallest change, then refactor with tests green. Prefer immutable updates and validate inputs at system boundaries.
- Use the official Cloudflare skills (`cloudflare`, `workers-best-practices`, `wrangler`, `durable-objects`) for platform code. Do not take generic Wrangler guidance that conflicts with this repository's single Worker, explicit `ENVIRONMENT` variable, or deployment wrapper.
- For D1 changes, use the `d1-migrations` skill in this directory. Read existing migrations and the expand-only guard before editing.

## Validate

- Freeze the complete module batch before running `node ops/scripts/dev/preflight-push.mjs` once on its clean exact HEAD. It covers lint, typecheck, unit, ops and Codex checks; the push hook reuses the same HEAD/tree receipt. Use `--full` only when a forced rerun is justified.
- During implementation, run focused RED/GREEN and affected browser journeys. Reuse unchanged source/environment evidence; do not make each agent rerun the complete suite. Keep mock browser results distinct from actual remote API/data verification.
- Start `npm run dev:remote` in this checkout on a dedicated port and run `stage-verify.mjs --base <loopback-origin> --check <reviewed-business-script>`. Cover the complete module journey with one shared fixture set and reuse unaffected evidence. This certifies build/bundle, exact source/artifact hashes and real remote business results. Environment failures and skipped checks are not passes. D1/KV/AE use remote bindings; local DO/rate-limit execution is not proof of their deployed behavior.
- For the Bot UA module, the reviewed `remote-preview` profile runs the candidate artifact through `wrangler dev --remote --host p.isuyee.com`, retaining native remote bindings and explicitly using the installed DO classes. Follow `docs/local-remote-development.md` for the fixed scope, process readiness, four-click AE observations and exact installed-deployment archives. `dev:domain` on port 8816 only forwards to the deployed backend and cannot certify candidate code. This profile does not change installed reader-floor authority or permit a release bypass.
- For the development-tooling module, use `npm run dev:local` and the reviewed `local-fixture+remote-contract` stage profile in `docs/local-fixture-development.md`. It runs the real local application against the complete migration chain and isolated synthetic fixture, then fixed read-only deployed HTTP contracts. Preserve `remoteBindings=false`, deployed-code versus candidate-tree identity, fixture/schema/script/artifact hashes, and independent build/local cache reuse after environment failures. This profile rejects production Worker/schema/config changes and cannot certify cloud sessions, batch semantics, AE, DO or edge behavior. Other modules retain real remote business verification until an appropriate capability profile is implemented and reviewed.
- After code changes, delegate a read-only review to `reviewer`; include `cloudflare-reviewer` for Worker/data changes and `release-gate-auditor` for migrations, workflows, deployment, or release changes. Load `security-review` for auth, outbound requests, secrets, or other security-sensitive changes.

## PR And Release

- Use `github-ops` and the authenticated `gh` CLI for Issue/PR/check operations. Confirm `gh auth status` without printing credentials. Do not push directly to `main`; use the repository PR workflow.
- **Default Automated Release (GitHub Actions)**: After a PR passes all blocking CI gates (`quality`, `unit`, `ops-gate`, `qa`, `cloudflare`) and merges into `main` (either via `.github/workflows/pr-auto-merge.yml` or manual squash merge), `.github/workflows/deploy.yml` automatically triggers production deployment (`node ops/run.mjs deploy prod --yes --bypass`) and runs post-deploy `/api/health` + `wrangler deployments status` authoritative verification. No separate local deployment step is required.
- **Local Fallback (`ops/run.mjs`)**: Local `node ops/run.mjs deploy prod|staging [--yes]` is retained only for emergency recovery or when local strict-evidence receipts are explicitly required. Preserve drift, expand-only, DO lifecycle, capture, single upload and safe recovery. Never run bare `wrangler deploy`.
- The user has authorized local development to read/write simulated production data and phased releases. Reviewed compatible schema expansion may run through `ops/run.mjs d1 migrate prod` before remote stage verification when new code requires it, with real drift/expand-only evidence. Deletion, purge, contraction and irreversible cleanup require separate explicit approval. A Cloudflare MCP tool does not bypass the guarded entrypoints.

## Verify And Record

- Follow `ops/runbook/local-release.md` when recording release receipts: record the actual stage and deployment verification profiles, commit, PR, release UUID and version/deployment. Keep historical strict 8/0/0 records unchanged; a read-only deployment check does not claim clicks or conversions were tested. Accepted scope requires the module's enforced capability profile and verified deployment; scope needing final online or cloud-only behavior remains open.
- After the remaining modules are delivered, perform one consolidated online system review against the HTML reference and complete user journeys. During that review include edge routes/WAF/cache headers, real DO/rate limits and cross-module attribution that local remote-data testing cannot establish. Reuse unchanged results and rerun only failed or changed paths; do not restart the whole review for every fix.
- Report the exact commands, environment, outcome, and exit code for completed checks. Record only durable project knowledge, decisions, workflows, root-cause/fix pairs, or measured results according to the mem0 policy in `AGENTS.md`.

## Related Skills

Load `codex-lifecycle`, `tdd-workflow`, `verification-loop`, `e2e-testing`, `playwright`, `github-ops`, and `security-review` only when their stage applies. Cloudflare platform skills and the official account API MCP are optional user capabilities. Verify actual plugin installation before relying on them; the project Docs MCP is independent.

For toolchain changes follow `ops/runbook/codex.md` and run its offline configuration/tests gates. `npm run deploy -- staging|prod` delegates to the repository wrapper and requires an explicit environment. Staging shares the production Worker/D1; local development may read and write this simulated data under the standing authorization in `AGENTS.md`. Deletion still requires separate approval.
