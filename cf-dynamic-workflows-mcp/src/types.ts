export interface Env {
  LOADER: WorkerLoader;
  WORKFLOWS: Workflow;
  TEMPLATE_WORKFLOW: Workflow;
  WORKFLOW_SCRIPTS_KV: KVNamespace;

  CLOUDFLARE_ACCOUNT_ID: string;
  CI_ORIGIN_ROUTER_URL: string;

  // Secrets provisioned via `wrangler secret put`
  MCP_AUTH_TOKEN?: string;
  CLOUDFLARE_API_TOKEN?: string;
  FEISHU_WEBHOOK_URL?: string;
  GITHUB_TOKEN?: string;
  CI_ROUTER_TOKEN?: string;
}

export type TemplateId =
  | "ci-deploy-watch"
  | "batch-offer-patrol"
  | "approval-gated-publish"
  | "custom-js-pipeline";

export interface NotifyOptions {
  feishu?: boolean;
  ciOriginRouter?: boolean;
  sessionId?: string;
  harness?: string;
}

export interface WorkflowRunPayload<P = Record<string, unknown>> {
  taskName: string;
  templateId?: TemplateId | "dynamic";
  scriptId?: string;
  params: P;
  notify?: NotifyOptions;
  startedAt: string;
}

export interface NotificationEvent {
  status: "completed" | "errored" | "approval_required";
  taskName: string;
  instanceId: string;
  templateId: string;
  durationMs: number;
  summary: string;
  details?: Record<string, unknown>;
  errorMessage?: string;
  failedStep?: string;
  lastCompletedStep?: string;
  sessionId?: string;
  harness?: string;
}

export interface DynamicScriptRecord {
  scriptId: string;
  name: string;
  description: string;
  userCode: string;
  wrappedModule: string;
  allowOutbound: boolean;
  createdAt: string;
  version: number;
}

export interface TemplateSpec {
  id: TemplateId;
  title: string;
  description: string;
  estimatedDuration: string;
  paramsSchema: Record<string, unknown>;
  exampleParams: Record<string, unknown>;
}
