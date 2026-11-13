---
name: d1-migrations
description: Use when changing this repository's D1 schema, migration scripts, or migration deployment process.
---

# D1 Migration Rules

- Read `ops/runbook/local-release.md` and the relevant existing migration chain before editing. Deployed migrations are immutable; `cicd.md` records historical incidents.
- Automatic deployment migrations must be expand-only. Do not add destructive DDL such as `DROP`, `RENAME`, or other statements rejected by `ops/scripts/dev/expand-only-guard.mjs`; route contraction through the documented manual path.
- For migration changes, run the read-only `node ops/scripts/dev/d1-drift-check.mjs` and `node ops/scripts/dev/expand-only-guard.mjs` explicitly and preserve their results. Local `preflight-push.mjs` certifies lint, typecheck, unit, script self-tests, and Codex policy only; `--full` reruns those local checks. Real remote drift and production migration guards remain separate from that receipt.
- Remote D1 is shared simulated production data. The user authorized the local-remote validation and phased Cloudflare release workflow. For an in-scope reviewed compatible expansion needed by local validation, record guards and use `node ops/run.mjs d1 migrate prod`; the normal release runner also runs the guarded migration step before upload. Never infer authorization for contraction, deletion or purge; those still require explicit separate approval and a reviewed backup/recovery plan.
- Preview migrations use `node ops/run.mjs d1 migrate preview`, which selects `wrangler.preview-migrations.jsonc`. Staging uses `node ops/run.mjs d1 migrate staging`. Do not substitute a raw Wrangler command or the wrong config.
- If the remote D1 cannot be reached, preserve the script's environment-failure distinction (exit 2) and do not report the guard as passed.
- Add/adjust focused migration or data-access tests where the migration changes behavior. Validate the final schema and generated types against the project configuration.
