# cf-dynamic-workflows-mcp

Cloudflare Dynamic Workflows + Managed Template Workflows MCP Server for Gemini Web Code Mode.

## Architecture

- **ManagedWorkflowBase (`src/managed-base.ts`)**:
  - **L1 Adaptive Retry**: Dynamic `retries.delay` (`30s * attempt` on `429/rate-limit`, `10s` on transient errors).
  - **L2 Circuit Breaker**: Auto-converts `400/401/403/404/422` into `NonRetryableError`.
  - **L3 Saga Rollback**: Reverse-order compensation handlers on step failure.
  - **L4 Dual-Channel Notifications**: Feishu interactive card + `ci-origin-router` inbox handoff (with secret redaction).
- **4 Built-in Templates (`src/templates.ts`)**:
  1. `ci-deploy-watch`: Trigger/poll GitHub Actions runs until completion.
  2. `batch-offer-patrol`: Chunked affiliate URL health & redirect patrol.
  3. `approval-gated-publish`: Feishu approval gate via `step.waitForEvent("feishu-approval")`.
  4. `custom-js-pipeline`: Declarative multi-step HTTP/Webhook pipeline.
- **6 MCP Tools (`src/index.ts`)**:
  - Read-Only (`readOnlyHint: true`): `wf_list_templates`, `wf_list_workflows`, `wf_instance_status`
  - Write / Control (`readOnlyHint: false`): `wf_run_template`, `wf_deploy_and_run_dynamic`, `wf_instance_control`

## Secrets Setup

```bash
cd cf-dynamic-workflows-mcp
npx wrangler secret put MCP_AUTH_TOKEN
npx wrangler secret put CLOUDFLARE_API_TOKEN
npx wrangler secret put FEISHU_WEBHOOK_URL
npx wrangler secret put GITHUB_TOKEN
```

## 4-Portal Whitelist Mapping

- `dev-readonly` & `affiliate-readonly`: `wf_list_templates`, `wf_list_workflows`, `wf_instance_status`
- `dev-exec` & `affiliate-ops`: all 6 tools
