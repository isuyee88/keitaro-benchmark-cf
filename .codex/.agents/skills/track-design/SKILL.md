---
name: track-design
description: Choose and verify Figma, Pencil, React/Mantine and browser workflows for this tracking platform without duplicating design sources.
---

# Track Design Workflow

Read `AGENTS.md`, `track-delivery`, the affected page and its acceptance/reference material. Preserve this project's React/Mantine components, theme, translations and data contracts. Use `codex-lifecycle` for tool availability checks. Do not redesign a reference-parity task without a user requirement.

## Choose The Source And Tool

| Task | Primary surface | Evidence |
|---|---|---|
| Figma URL, design handoff, shared components or code-to-design | Official Figma plugin and its relevant skill | Authenticated account, accessible file, nodes read back and rendered screenshot |
| `.pen` file or local Pencil canvas | Standalone Pen desktop through Pencil MCP | Running desktop app, live tool schema, node read/write and screenshot |
| Existing tracking UI bug or requested behavior | Existing React/Mantine source, focused Vitest and Playwright Test | Correct state transitions, real browser rendering and affected business journey |
| New visual direction | User's source of truth; Figma for collaborative Figma work, Pencil for a requested local canvas | One authoritative design with explicit mapping to implementation |

Use the requested tool. Do not replicate every design into both tools. A design artifact is not proof that the application works, and a browser snapshot is not a reusable design system.

## Figma

1. Confirm the official plugin is installed/enabled and call `whoami` for authorization/seat context. Do not add a second generic Figma MCP beside a functioning plugin.
2. Load the installed Figma skill required by the operation: `figma-design-to-code` before `get_design_context`; `figma-create-new-file` before new files; `figma-use` before scripts; `figma-generate-design` for composed screens; Code Connect skill for mappings. If names differ, inspect the actual installed plugin rather than guessing paths.
3. Once the file key is known, call `create_session` before file operations and reuse its returned session ID. Read components, variables and styles before implementation. Reuse mapped components and the actual project font.
4. For writing, operate in the user-selected file or an explicitly named independent verification draft. Read back changed nodes and inspect a screenshot. Authentication alone does not prove write access; an account seat label alone does not prove a specific file is unwritable.
5. Treat rate limits, missing file access and authentication as distinct outcomes. Never change subscription, pay, or publish merely to make a probe pass.

## Pencil

1. Use the standalone Pen desktop app with its installed MCP executable and `--app desktop --agent codexCLI`; Codex does not need Trae. Inspect the live tool catalog first. Current standalone versions use `get_app_state`, `read_skill`, `execute` and `save`; legacy integrations use `get_editor_state` and `batch_design`. Do not send a legacy call to a different schema.
2. Back up the user Codex configuration before repairs. The app can register its Codex entry automatically. When migrating from an IDE extension, disable or uninstall that old extension so its startup cannot overwrite the shared `pencil` entry. Verify other MCP entries are unchanged. The standalone app must remain running; on Windows its server connects through a named pipe. First login belongs to the user.
3. Read and edit `.pen` contents only through Pencil MCP. Do not parse, decrypt, grep or rewrite the file with filesystem tools. Keep existing user canvases intact; isolate smoke writes in a new verification document.
4. In current standalone versions, start with `get_app_state`, load `read_skill` and the references it returns, then use `execute` according to that installed API. Save and reopen the independent verification document, read back changed nodes, and inspect a rendered screenshot before reporting success. With a legacy integration, use its `get_guidelines`, keep `batch_design` to at most 25 operations, and verify with `get_screenshot`.
5. Verify tool discovery, connected application, document write/read, persistence and rendering separately. A discovered MCP catalog alone does not prove that the app is connected or logged in. After replacing a server executable, start a fresh Codex session or reload its MCP connection before relying on cached tools.

## Implementation And Acceptance

- Preserve component conventions in `web/src/components`, page behavior in `web/src/pages`, and the existing theme/i18n sources. Retrieve current library docs through Context7 using the version declared by this repository.
- Verify loading, empty, error and populated states; relevant keyboard navigation and narrow viewport behavior; and user-visible state after save/reopen where applicable.
