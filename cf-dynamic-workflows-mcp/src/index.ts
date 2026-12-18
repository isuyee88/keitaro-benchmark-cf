import {
  createDynamicWorkflowEntrypoint,
  DynamicWorkflowBinding,
  wrapWorkflowBinding,
  type WorkflowRunner,
} from "@cloudflare/dynamic-workflows";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { buildDynamicWorkerModule } from "./managed-base";
import { dispatchDualNotifications } from "./notifications";
import { BUILTIN_TEMPLATES, ManagedTemplateWorkflow } from "./templates";
import type { DynamicScriptRecord, Env, NotificationEvent } from "./types";

// Required by @cloudflare/dynamic-workflows
export { DynamicWorkflowBinding, ManagedTemplateWorkflow };

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
} as const;

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isAuthorized(request: Request, token: string | undefined): boolean {
  const expected = (token || "").trim();
  if (!expected) return false;
  const auth = request.headers.get("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return Boolean(match && timingSafeEqual(match[1].trim(), expected));
}

async function cfApi(env: Env, path: string, init: RequestInit = {}) {
  const token = (env.CLOUDFLARE_API_TOKEN || "").trim();
  if (!token) throw new Error("CLOUDFLARE_API_TOKEN secret is not configured");
  const resp = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const json = (await resp.json()) as { success: boolean; result?: unknown; errors?: unknown[] };
  if (!resp.ok || !json.success) {
    throw new Error(`Cloudflare API ${path} failed (${resp.status}): ${JSON.stringify(json.errors || json)}`);
  }
  return json.result;
}

function loadDynamicWorker(env: Env, scriptId: string, hostNotifyUrl?: string) {
  return env.LOADER.get(scriptId, async () => {
    const raw = await env.WORKFLOW_SCRIPTS_KV.get(`script:${scriptId}`);
    if (!raw) throw new Error(`Dynamic workflow script "${scriptId}" not found in KV`);
    const record = JSON.parse(raw) as DynamicScriptRecord;
    return {
      compatibilityDate: "2026-12-17",
      mainModule: "index.js",
      modules: { "index.js": record.wrappedModule },
      ...(record.allowOutbound ? {} : { globalOutbound: null }),
      env: {
        WORKFLOWS: wrapWorkflowBinding({ scriptId }),
        HOST_NOTIFY_URL: hostNotifyUrl || "",
        HOST_INTERNAL_TOKEN: env.MCP_AUTH_TOKEN || "",
      },
    };
  });
}

// Required export matching wrangler.jsonc workflows[].class_name
export const DynamicWorkflow = createDynamicWorkflowEntrypoint<Env>(async ({ env, metadata }) => {
  const scriptId = String(metadata.scriptId || "");
  const stub = loadDynamicWorker(env, scriptId);
  return stub.getEntrypoint("DynamicUserWorkflow") as unknown as WorkflowRunner;
});

function createMcpServer(env: Env, requestOrigin: string) {
  const server = new McpServer({ name: "cf-dynamic-workflows-mcp", version: "0.1.0" });

  // ==================== READ-ONLY TOOLS (Always Allow) ====================

  server.tool(
    "wf_list_templates",
    "List built-in durable workflow templates (ci-deploy-watch, batch-offer-patrol, approval-gated-publish, custom-js-pipeline) with parameter schemas and examples.",
    {},
    READ_ONLY_ANNOTATIONS,
    async () => ({
      content: [{ type: "text", text: JSON.stringify({ templates: BUILTIN_TEMPLATES }) }],
    }),
  );

  server.tool(
    "wf_list_workflows",
    "List all standard Cloudflare Workflows in the account and all registered dynamic workflow scripts in KV.",
    {},
    READ_ONLY_ANNOTATIONS,
    async () => {
      const [standardResult, kvList] = await Promise.allSettled([
        cfApi(env, `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workflows`),
        env.WORKFLOW_SCRIPTS_KV.list({ prefix: "script:" }),
      ]);

      const standard =
        standardResult.status === "fulfilled" ? standardResult.value : { error: String(standardResult.reason) };
      const dynamicScripts =
        kvList.status === "fulfilled"
          ? kvList.value.keys.map((k) => ({
              scriptId: k.name.replace(/^script:/, ""),
              metadata: k.metadata,
            }))
          : [];

      return {
        content: [{ type: "text", text: JSON.stringify({ standard, dynamicScripts }) }],
      };
    },
  );

  server.tool(
    "wf_instance_status",
    "Inspect status, steps, sleep state, output, and errors of a template, dynamic, or standard Cloudflare Workflow instance.",
    {
      instance_id: z.string().min(1),
      workflow_kind: z.enum(["template", "dynamic", "standard"]).default("template"),
      workflow_name: z.string().optional().describe("Required when workflow_kind is 'standard'"),
    },
    READ_ONLY_ANNOTATIONS,
    async ({ instance_id, workflow_kind, workflow_name }) => {
      if (workflow_kind === "template") {
        const inst = await env.TEMPLATE_WORKFLOW.get(instance_id);
        return {
          content: [{ type: "text", text: JSON.stringify({ instanceId: instance_id, ...(await inst.status()) }) }],
        };
      }
      if (workflow_kind === "dynamic") {
        const inst = await env.WORKFLOWS.get(instance_id);
        return {
          content: [{ type: "text", text: JSON.stringify({ instanceId: instance_id, ...(await inst.status()) }) }],
        };
      }
      if (!workflow_name) {
        throw new Error("workflow_name is required when workflow_kind='standard'");
      }
      const data = await cfApi(
        env,
        `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workflows/${encodeURIComponent(workflow_name)}/instances/${encodeURIComponent(instance_id)}`,
      );
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  // ==================== WRITE / CONTROL TOOLS ====================

  server.tool(
    "wf_run_template",
    "Start a durable workflow from one of the 4 built-in templates OR trigger an existing standard Cloudflare Workflow by name. Returns instanceId immediately.",
    {
      template_id: z
        .enum(["ci-deploy-watch", "batch-offer-patrol", "approval-gated-publish", "custom-js-pipeline"])
        .optional(),
      standard_workflow_name: z
        .string()
        .optional()
        .describe("Trigger an existing account Workflow by name instead of a built-in template"),
      task_name: z.string().min(1),
      params: z.record(z.unknown()).default({}),
      notify_feishu: z.boolean().default(true),
      notify_ci_router: z.boolean().default(true),
      session_id: z.string().optional(),
      harness: z.string().default("gemini-web"),
    },
    WRITE_ANNOTATIONS,
    async ({
      template_id,
      standard_workflow_name,
      task_name,
      params,
      notify_feishu,
      notify_ci_router,
      session_id,
      harness,
    }) => {
      if (standard_workflow_name) {
        const data = await cfApi(
          env,
          `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workflows/${encodeURIComponent(standard_workflow_name)}/instances`,
          { method: "POST", body: JSON.stringify({ params }) },
        );
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ kind: "standard", workflow: standard_workflow_name, result: data }),
            },
          ],
        };
      }

      if (!template_id) {
        throw new Error("Either template_id or standard_workflow_name must be provided");
      }

      const instance = await env.TEMPLATE_WORKFLOW.create({
        params: {
          taskName: task_name,
          templateId: template_id,
          params,
          notify: {
            feishu: notify_feishu,
            ciOriginRouter: notify_ci_router,
            sessionId: session_id,
            harness,
          },
          startedAt: new Date().toISOString(),
        },
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: true,
              kind: "template",
              templateId: template_id,
              instanceId: instance.id,
              status: await instance.status(),
            }),
          },
        ],
      };
    },
  );

  server.tool(
    "wf_deploy_and_run_dynamic",
    "Store Gemini-authored JS workflow code in KV (wrapped with adaptive retry, NonRetryableError, and Feishu/CI-Router dual notifications), load it into a Dynamic Worker, and start a durable Workflow instance immediately.",
    {
      script_id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,48}$/),
      task_name: z.string().min(1),
      description: z.string().default(""),
      code: z
        .string()
        .min(20)
        .describe("JS module defining `export async function execute(ctx, step) { ... return { summary, details }; }`"),
      params: z.record(z.unknown()).default({}),
      allow_outbound: z.boolean().default(true).describe("Allow fetch() calls from dynamic worker"),
      notify_feishu: z.boolean().default(true),
      notify_ci_router: z.boolean().default(true),
      session_id: z.string().optional(),
    },
    WRITE_ANNOTATIONS,
    async ({
      script_id,
      task_name,
      description,
      code,
      params,
      allow_outbound,
      notify_feishu,
      notify_ci_router,
      session_id,
    }) => {
      if (!/function\s+execute\b|const\s+execute\b/.test(code)) {
        throw new Error("code must export an async function named `execute(ctx, step)`");
      }

      const existingRaw = await env.WORKFLOW_SCRIPTS_KV.get(`script:${script_id}`);
      const prevVersion = existingRaw ? (JSON.parse(existingRaw) as DynamicScriptRecord).version : 0;

      const record: DynamicScriptRecord = {
        scriptId: script_id,
        name: task_name,
        description,
        userCode: code,
        wrappedModule: buildDynamicWorkerModule(code),
        allowOutbound: allow_outbound,
        createdAt: new Date().toISOString(),
        version: prevVersion + 1,
      };

      await env.WORKFLOW_SCRIPTS_KV.put(`script:${script_id}`, JSON.stringify(record), {
        metadata: { name: task_name, version: record.version, updatedAt: record.createdAt },
      });

      const hostNotifyUrl = `${requestOrigin}/internal/notify`;
      const stub = loadDynamicWorker(env, script_id, hostNotifyUrl);
      const instanceId = `${script_id}-${crypto.randomUUID().slice(0, 8)}`;

      const resp = await stub.getEntrypoint().fetch("https://dynamic.internal/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instanceId,
          params: {
            taskName: task_name,
            templateId: "dynamic",
            scriptId: script_id,
            params,
            notify: {
              feishu: notify_feishu,
              ciOriginRouter: notify_ci_router,
              sessionId: session_id,
              harness: "gemini-web",
            },
            startedAt: new Date().toISOString(),
          },
        }),
      });

      if (!resp.ok) {
        throw new Error(`Dynamic worker start failed (${resp.status}): ${await resp.text()}`);
      }
      const started = (await resp.json()) as { id: string };

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: true,
              kind: "dynamic",
              scriptId: script_id,
              version: record.version,
              instanceId: started.id,
            }),
          },
        ],
      };
    },
  );

  server.tool(
    "wf_instance_control",
    "Control a running workflow instance: pause, resume, restart, terminate, or sendEvent (e.g. feishu-approval).",
    {
      instance_id: z.string().min(1),
      workflow_kind: z.enum(["template", "dynamic"]).default("template"),
      action: z.enum(["pause", "resume", "restart", "terminate", "sendEvent"]),
      event_type: z.string().optional().describe("Required when action='sendEvent', e.g. 'feishu-approval'"),
      event_payload: z.record(z.unknown()).optional(),
    },
    WRITE_ANNOTATIONS,
    async ({ instance_id, workflow_kind, action, event_type, event_payload }) => {
      const binding = workflow_kind === "dynamic" ? env.WORKFLOWS : env.TEMPLATE_WORKFLOW;
      const inst = await binding.get(instance_id);

      if (action === "pause") await inst.pause();
      else if (action === "resume") await inst.resume();
      else if (action === "restart") await inst.restart();
      else if (action === "terminate") await inst.terminate();
      else if (action === "sendEvent") {
        if (!event_type) throw new Error("event_type is required when action='sendEvent'");
        await inst.sendEvent({ type: event_type, payload: event_payload || {} });
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, instanceId: instance_id, action, status: await inst.status() }),
          },
        ],
      };
    },
  );

  return server;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "cf-dynamic-workflows-mcp",
        templates: BUILTIN_TEMPLATES.map((t) => t.id),
      });
    }

    if (url.pathname === "/internal/notify" && request.method === "POST") {
      if (!isAuthorized(request, env.MCP_AUTH_TOKEN)) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      const body = (await request.json()) as NotificationEvent & {
        notify?: { feishu?: boolean; ciOriginRouter?: boolean };
      };
      const result = await dispatchDualNotifications(env, body, body.notify);
      return Response.json({ ok: true, result });
    }

    if (url.pathname === "/mcp") {
      if (!isAuthorized(request, env.MCP_AUTH_TOKEN)) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      const server = createMcpServer(env, url.origin);
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await server.connect(transport);
      return transport.handleRequest(request);
    }

    return Response.json({ ok: false, error: "Not Found" }, { status: 404 });
  },
};
