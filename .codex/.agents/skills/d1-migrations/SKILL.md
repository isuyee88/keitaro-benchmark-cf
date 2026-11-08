---
name: d1-migrations
description: Use when changing this repository's D1 schema, migration scripts, or migration deployment process.
---

# D1 Migration Rules

- Read `ops/runbook/cicd.md` and the relevant existing migration chain before editing. Deployed migrations are immutable.
- Automatic deployment migrations must be expand-only. Do not add destructive DDL such as `DROP`, `RENAME`, or other statements rejected by `ops/scripts/dev/expand-only-guard.mjs`; route contraction through the documented manual path.
- Run the repository's migration guard and drift check for migration changes. `node ops/scripts/dev/preflight-push.mjs` selects these checks when `migrations/` changes; `--full` runs all local gates.
- Remote D1 is a shared production resource. Never apply or mutate production migrations unless the user explicitly requests that operation. Follow the backup, manual review, apply, and verification sequence in `ops/runbook/cicd.md`.
- Preview migrations use `node ops/run.mjs d1 migrate preview`, which selects `wrangler.preview-migrations.jsonc`. Staging uses `node ops/run.mjs d1 migrate staging`. Do not substitute a raw Wrangler command or the wrong config.
- If the remote D1 cannot be reached, preserve the script's environment-failure distinction (exit 2) and do not report the guard as passed.
- Add/adjust focused migration or data-access tests where the migration changes behavior. Validate the final schema and generated types against the project configuration.
