---
name: codex-lifecycle
description: Route Codex CLI tasks through local, MCP, skill, agent, memory, validation, review, and retrospective surfaces by delivery stage.
---

# Codex Lifecycle Playbook

Use this skill when choosing tools, plugins, MCP servers, agents, or memory workflows for this repository. It routes capability selection; `track-delivery` remains the delivery and release source.

## Operating Rules

- Start with `AGENTS.md`, the linked Issue, local docs, and code. Do not call a remote MCP for a fact that `rg`, Git history, or a runbook answers.
- When a global skill's sample commands conflict with this repository's scripts or runbooks, keep its method and use this repository's commands and acceptance criteria.
- Classify the question: repository fact, GitHub state, current platform/library behavior, or broad public research. Use the narrowest useful surface.
- Project MCP servers are read-only discovery surfaces. GitHub writes go through `gh`; Cloudflare deployment and D1 operations go through repository wrappers and runbooks.
- Do not assume web search or an external research MCP is available. If required, state that limitation and use existing user authorization for installation; request additional permission only for actions outside that scope.
- Do not let a plugin, MCP tool, or subagent widen permissions beyond repository gates.

## Constitution And Control Planes

Treat the repository root `AGENTS.md` as its durable operating constitution: it defines authority boundaries, source-of-truth documents, and non-negotiable project constraints. System, developer, and user instructions still take precedence. Keep each control surface focused:

| Surface | Owns | Does not own |
|---|---|---|
| `AGENTS.md` | Repository invariants, source-of-truth map, commands, and review/release constraints | A catalog of every available tool or a substitute for enforced checks |
| `.codex/config.toml` | Project-scoped MCP endpoints and tool allowlists | User credentials, global plugin installation, or deployment authorization |
| `.agents/skills/` | Discoverable task entrypoints; canonical workflow bodies live under `.codex/.agents/skills/` | Live account state or permission to bypass a gate |
| `.codex/agents/` | Bounded specialist roles, scope, and read-only/review boundaries | Unreviewed production operations or broad delegation by default |
| MCP servers and plugins | External facts or actions within their configured tools and granted scopes | Project policy, change approval, or release evidence |
| Scripts and hooks | Deterministic local checks, archived stage evidence and guarded Cloudflare release | Product decisions or judgment that requires an independent review |

Use the narrowest surface that can do the work. Load a skill just in time, delegate only separable work with explicit file/decision ownership, and verify installed plugins and live MCP authentication instead of inferring them from `AGENTS.md`. An enabled MCP entry proves configuration was read, not that its tools are authenticated or usable.

## PDCA Closure

| Loop | Lifecycle work | Required evidence |
|---|---|---|
| Plan | Search local truth, group related Issues into complete business modules, read constraints and define shared acceptance | Linked work items, reused evidence, missing functionality, one module journey, rollout boundary and unresolved assumptions |
| Do | Select the applicable skill and bounded agent roles; make the smallest change, using TDD for behavior | Focused diff that preserves project invariants and does not widen tool permissions |
| Check | Run focused tests, one final preflight, reviewed local-remote stage checks and independent review | Command, exact HEAD/tree, environment, result and exit code; separate mock, real remote and production evidence |
| Act | Merge the module PR and use the guarded release with minimal read-only deployment verification; run full online acceptance once after all modules | Real local-remote module acceptance, PR and deployed version evidence; unresolved final-system scope remains open |

Do not treat a stage as complete because an agent, skill, MCP call, or local test returned successfully; use the stage's repository acceptance evidence.

The bounded Bot UA `remote-preview` profile in `docs/local-remote-development.md` certifies the candidate artifact with native remote D1/AE and the exact installed DO implementation. It requires owned Wrangler readiness, four actual click/AE observations and archived installed-deployment identity. Domain forwarding alone runs deployed code. The profile leaves reader-floor authority and the normal release gates intact.

For development-tooling changes, the v2 local-fixture+remote-contract profile in `docs/local-fixture-development.md` is also an accepted stage surface. Record real local Vite/workerd CRUD/browser coverage separately from deployed HTTP API contracts, retain their script/fixture/schema/source/artifact identities, and reuse unchanged local results after network failures. The restricted profile does not certify new production backend, cloud D1 session/batch, AE, DO or edge behavior; those require the corresponding module's real checks. Existing local-remote receipts remain valid under their original rules.

## Stage Matrix

| Stage | Preferred surface | Guardrail |
|---|---|---|
| Search | `rg`/Git/local docs; GitHub MCP for issues, PRs, commits, and code; OpenAI Developer Docs MCP for Codex/OpenAI behavior; Context7 for library APIs; Cloudflare Docs MCP for platform behavior | Label current external claims with source and date; never substitute model memory for current documentation. |
| Memory | Query relevant categories before planning with the memory adapter's exact type/category filter (`read_graph` `entityTypes` when using the graph MCP); use `AGENTS.md` and runbooks as stable contracts | Do not assume a generic graph-memory MCP is mem0 or performs session-end extraction. If category filtering is unavailable, say so and use repository sources instead of scanning the full graph. Save only durable categories defined in `AGENTS.md`. |
| Planning | Linked Issue plus `track-delivery`; `planner` for complex cross-module work; `architect` for platform/data-model decisions; `d1-migrations` for schema work | Define acceptance evidence, test layers, rollout/rollback, and open questions before editing. |
| Execution | `tdd-workflow` for behavior changes; official Cloudflare skills for platform code; `apply_patch` for file edits | Preserve immutable updates, boundary validation, and the smallest focused change. |
| Testing | Focused test first, affected suites, one final exact-HEAD preflight and shared local-remote module journey | Reuse unchanged evidence. Do not repeat business matrices after each deployment; final online system acceptance follows all modules. Keep mock, remote and deployment results separate. |
| Review | Independent `reviewer`; `cloudflare-reviewer` for Worker/data behavior; `release-gate-auditor` for CI/release gates; `security-review` for sensitive boundaries | Read-only project agents report severity and file/line evidence; review never mutates production state. |
| Retro | GitHub Issue/PR evidence, measured outcomes, then update a runbook or skill only for durable behavior | Capture root-cause/fix pairs and measured results through the mem0 policy; open an Issue for process debt. |

## Capability Preflight

After changing project MCP configuration, or before depending on an account plugin, check the active CLI surface:

```text
codex --version
codex mcp list
codex plugin list
```

Confirm the project server appears in `codex mcp list`, the plugin is installed (not merely listed by a marketplace), and then make a harmless read-only tool call. Do not print token values while diagnosing authentication. The generic `memory` server may expose entity-graph operations without mem0 categories or automatic extraction; use the actual tool schema and the `AGENTS.md` memory policy. Cloudflare API MCP has account actions through `search()`/`execute()`; grant only the account-scoped read permissions needed for discovery, and never use it as a deployment or migration path. See the [Cloudflare API MCP documentation](https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/) for its tool model and [OpenAI Docs MCP setup](https://developers.openai.com/learn/docs-mcp) for the Codex documentation endpoint. GitHub MCP stays read-only and includes `get_me` for identity/context before searches; use the authenticated `gh` CLI for writes.

## Memory Workflow

1. Before planning, retrieve only categories matching the stage: `project_knowledge`, `decisions_and_constraints`, `workflows`, `problems_and_fixes`, or `results`.
2. Prefer repository documents over retrieved memory when they conflict; memory is context, not the source of truth.
3. At closure, choose one durable home: runbook, project skill, GitHub, or mem0.
4. Record measured results with exact command, environment, outcome, and exit code. Record a fix only when its root cause is also captured.

## Handoff Format

Load `track-quality` and `docs/three-role-quality-contract.md` for three-role skills/MCP selection, metrics, bounded dependency sampling and final system acceptance. Current client redirect P95 is strictly below 200ms; historical 300ms evidence remains historical.

For the discovery → engineer → deployment reviewer loop use [the three-role workflow](../../../../docs/three-role-workflow.md). Codex discovery and review roles live in `.codex/agents/parity-discovery.toml` and `deployment-reviewer.toml`; T3 is the default bounded module implementer. `.codex/agents/module-engineer.toml` coordinates Issue classification, module ownership, T3 dispatch and handoffs; implementation is a fallback enabled only with a recorded reason or explicit user request. At most two modules may write concurrently in separate worktrees when their source, contracts and test-data write sets are disjoint. Shared validation resources and releases queue. The coordinator performs authorized external writes after independent review. Validate actual candidate identity before accepting a handoff; role configuration and a completed message alone are not release evidence.

When handing off between sessions or agents, include:

- objective and linked Issue/PR;
- relevant constraints and decisions already made;
- changed files and remaining write scope;
- verification evidence with commands and exit codes;
- open questions, production constraints, and the next concrete action.

## Deterministic Toolchain Checks

Follow `ops/runbook/codex.md`. Run `npm run check:codex` and `npm run test:codex` for configuration changes; `check:codex:effective` checks merged local configuration, while `smoke:codex` makes bounded read-only HTTP tool calls. Distinguish configuration, actual Codex tool discovery, standalone calls, and delivery acceptance. Auth labels and empty resource lists are not tool-call evidence.

On Windows, prefer the configured PowerShell 7 runtime and UTF-8 helper. NoProfile commands require explicit initialization; never infer correct encoding from the version alone. Preserve config/data backups and require explicit authorization before deletion or irreversible operations. Current production bindings hold simulated development/test data. The user has authorized local development to read and write those resources directly, including inserts and updates, without switching to Preview or requesting per-write approval. Staging shares Worker/D1 with production; that topology does not prohibit these authorized writes. Deletion, purge, and irreversible cleanup still require separate explicit approval; tests must not automatically clean up remote data. Follow the resource authorization in `AGENTS.md` and `docs/local-remote-development.md`.
