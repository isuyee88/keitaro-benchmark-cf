# Cloudflare Domain Inventory Implementation Plan

> **For agentic workers:** Read the approved spec and this plan. Use `superpowers:subagent-driven-development` or `superpowers:executing-plans`; keep Cloudflare API review independent from implementation.

**Goal:** List zones available to the configured Cloudflare account and let an operator register a selected zone/hostname for a platform purpose.

**Architecture:** Extend the existing `createCloudflareClient` boundary with paginated, read-only zone inventory and a separately authenticated admin read endpoint. Use a dedicated Worker Secret scoped to Zone Read and reuse the domain editor/list patterns. Platform registration remains a D1 operation; existing Worker Custom Domain attach/detach controls retain their current explicit routes and are not silently invoked by inventory selection.

**Tech Stack:** Cloudflare Workers API, Hono, D1, React, Zod, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-27-operations-quality-and-efficiency-design.md` §4

## Global Constraints

- Use a dedicated `CF_ZONE_READ_TOKEN` Worker Secret for inventory. Keep the current domain write credential on its existing routes and fail closed when the inventory secret is missing.
- The first release only reads Cloudflare inventory and changes the platform's own domain-purpose association. It does not create or modify DNS records, WAF rules, or other Cloudflare configuration.
- Preserve all pre-existing staged, unstaged, and untracked changes. Do not fold unrelated user work into a module commit.
- Do not bypass PR, migration, release, or evidence gates. Deployment remains through the repository's guarded entry point after an independently reviewed merged PR.

## File Map

- `src/lib/domain-orchestration.ts`: existing Cloudflare API client, credential aliases, and domain orchestration boundary.
- `src/lib/domain-orchestration.test.ts`: client API contract and failure tests.
- `src/routes/admin.ts` and `src/routes/admin.test.ts`: protected domain inventory endpoint and auth/error behavior.
- `web/src/components/MantineEntityList.tsx`, `web/src/pages/EntityEditor.tsx`, `web/src/lib/entities.ts`: domain inventory selection and platform-purpose form.
- `e2e/object-line.spec.ts` or `e2e/mantine-entities.spec.ts`: operator workflow.
- `docs/cloudflare-integration-plan-2026-11-22.md`, `docs/parity-todo.md`: reconcile existing account integration and document scope.

### Task 1: Confirm Existing Cloudflare Contract and Permission

- [ ] Read current PR/issue state for #147, #303, #460 and inspect `createCloudflareClient`, the existing write credential configuration, and domain attach UI.
- [ ] Verify the official Cloudflare Zones API path, pagination fields, and least-privilege permission in current official documentation.
- [ ] Record the exact token permission/resource scope required for listing the user's intended zones; do not request or expose the token in source files.
- [ ] Decide whether the platform should list all account zones or only zones returned by the currently configured account/token; document this response contract.

### Task 2: Add Paginated Read-Only Zone Client

**Files:** Modify `src/lib/domain-orchestration.ts` and its tests.

**Interfaces:** Add a `listZones()` method returning `{ ok: true; zones: Array<{ id: string; name: string; status?: string }> }` or `{ ok: false; error: string }`. Keep credentials inside the server-side client.

- [ ] Add fake-fetch tests for first page, subsequent page, empty inventory, malformed response, non-2xx response, timeout/network exception, and missing credentials.
- [ ] Implement cursor/page iteration with a fixed maximum page count and deduplicate zones by ID.
- [ ] Ensure errors contain safe Cloudflare status/code details but never authorization headers or token fragments.
- [ ] Run `npm exec vitest run src/lib/domain-orchestration.test.ts` and `npm run typecheck`.

### Task 3: Add Protected Inventory API

**Files:** Modify `src/routes/admin.ts` and `src/routes/admin.test.ts`.

**Interfaces:** Add `GET /api/admin/domains/cloudflare/zones` (or an agreed non-conflicting route) returning a normalized paginated inventory/status response; require the existing admin permission contract.

- [ ] Add tests for authenticated success, no zones, insufficient role, unavailable secret, Cloudflare 403/429/5xx, and timeout.
- [ ] Implement the route using an injected inventory client for deterministic tests and the dedicated read credential in production.
- [ ] Confirm no token or raw upstream response body is returned to the browser.
- [ ] Run admin route tests and existing domain attach/detach regression tests.

### Task 4: Connect Zone Selection to Domain Purpose

**Files:** Modify domain configuration metadata, `EntityEditor.tsx`, `MantineEntityList.tsx`, and focused E2E coverage.

- [ ] Add a failing form test for selecting a zone/hostname and assigning tracking or landing-page purpose without triggering Cloudflare writes.
- [ ] Implement a query-backed zone selector with loading, empty, retry, permission-error, and stale-zone states.
- [ ] Keep manually entered external hostnames available if the current product contract requires them; represent them separately from discovered zones.
- [ ] Prevent duplicate platform hostname registration and explain when a zone is already assigned.
- [ ] Add Playwright coverage for discover → select → save platform registration → reopen, and assert no attach/detach/DNS/WAF mutation request occurred.

### Task 5: Security, Performance, and Handoff

- [ ] Cloudflare/security reviewer checks least privilege, Worker Secret handling, error redaction, admin authorization, and the no-write inventory boundary.
- [ ] QA checks pagination, refresh, duplicate/occupied domain behavior, and recoverable upstream failures.
- [ ] Record request count and latency for representative account zone counts; cap and surface unusually large inventories safely.
- [ ] Run `npm exec vitest run src/lib/domain-orchestration.test.ts src/routes/admin.test.ts`, focused E2E, `npm run typecheck`, `npm run build`, and exact-HEAD release preflight/stage.
- [ ] Update the primary issue and domain integration plan with tested permission scope, exact evidence, and existing attach behavior boundaries; prepare one module PR.
