# Operations Quality and Efficiency Implementation Plans

> **For agentic workers:** Read the approved spec and exactly one module plan before starting that module. Use `superpowers:subagent-driven-development` or `superpowers:executing-plans` for execution. Do not start a later module until the current module reaches its stated handoff gate.

**Goal:** Deliver the approved operations improvements as sequential, independently reviewable modules with complete user-flow evidence.

**Architecture:** Five separate plans cover workbench efficiency, Cloudflare domain inventory, bot diagnosis, affiliate template flow, and branch hygiene. Each plan reuses the repository's current API, schema, runtime, and release boundaries and begins by reconciling the exact current GitHub/worktree state.

**Tech Stack:** TypeScript, React, Hono, Zod, Cloudflare Workers, D1, Analytics Engine, Vitest, Playwright, Node.js operational scripts.

**Spec:** `docs/superpowers/specs/2026-11-27-operations-quality-and-efficiency-design.md`

## Global Constraints

- Campaign names use the user-proposed maximum of 32 characters.
- Determine the Offer maximum after checking existing validation, storage constraints, UI behavior, and existing records; do not truncate historical names.
- The first release only reads Cloudflare inventory and changes the platform's own domain-purpose association. It does not create or modify DNS records, WAF rules, or other Cloudflare configuration.
- Use a rolling 168-hour window ending at the execution time on 2026-11-27, record exact UTC bounds and Asia/Tokyo display bounds, and report the actual source and coverage.
- Preserve all pre-existing staged, unstaged, and untracked changes. Do not fold unrelated user work into a module commit.
- Do not automatically delete remote test records.
- Do not bypass PR, migration, release, or evidence gates. Deployment remains through the repository's guarded entry point after an independently reviewed merged PR.

## Plan Order

1. [Workbench efficiency](2026-11-27-workbench-efficiency.md)
2. [Cloudflare domain inventory](2026-11-27-cloudflare-domain-inventory.md)
3. [Click quality and bot identification](2026-11-27-click-quality-bot-identification.md)
4. [Affiliate templates and Sub ID flow](2026-11-27-affiliate-template-subid-flow.md)
5. [Branch hygiene](2026-11-27-branch-hygiene.md)

The first module is the only implementation target until its review, module stage, PR, and required deployment/verification handoff are complete. Branch hygiene runs as a read-only inventory at each handoff; actual candidate cleanup is executed only after the plan 5 evidence checks.
