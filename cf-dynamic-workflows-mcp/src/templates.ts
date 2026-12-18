import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { ManagedWorkflowBase } from "./managed-base";
import { dispatchDualNotifications } from "./notifications";
import type { TemplateId, TemplateSpec, WorkflowRunPayload } from "./types";

export const BUILTIN_TEMPLATES: TemplateSpec[] = [
  {
    id: "ci-deploy-watch",
    title: "GitHub Actions CI / 部署长任务巡检",
    description:
      "触发或跟踪 GitHub Actions Workflow Run，每 30 秒休眠轮询直至结束，失败时自动拉取失败 Job 摘要并推送飞书 + ci-origin-router。",
    estimatedDuration: "1–15 分钟",
    paramsSchema: {
      repo: "string (e.g. isuyee88/keitaro-benchmark-cf)",
      workflowFile: "string (e.g. deploy-cf-dev-computer.yml)",
      ref: "string (branch name, default main)",
      dispatch: "boolean (true to trigger workflow_dispatch first)",
      inputs: "Record<string, string> (optional dispatch inputs)",
      maxPolls: "number (default 25, each 30s)",
    },
    exampleParams: {
      repo: "isuyee88/keitaro-benchmark-cf",
      workflowFile: "deploy-cf-dev-computer.yml",
      ref: "main",
      dispatch: true,
      maxPolls: 20,
    },
  },
  {
    id: "batch-offer-patrol",
    title: "联盟 Offer / 落地页批量分片体检",
    description:
      "按每批 10 条 URL 分片检测 HTTP 状态码、最终跳转域名与延迟，规避 Worker 单次子请求上限与 90s MCP 超时，聚合异常列表推送飞书。",
    estimatedDuration: "1–10 分钟",
    paramsSchema: {
      urls: "string[] (URLs to check)",
      chunkSize: "number (default 10, max 20)",
      expectedStatus: "number[] (default [200, 301, 302])",
      timeoutMs: "number (default 10000)",
    },
    exampleParams: {
      urls: ["https://p.isuyee.com/health"],
      chunkSize: 10,
      expectedStatus: [200, 301, 302],
    },
  },
  {
    id: "approval-gated-publish",
    title: "飞书人工审批门控发布流",
    description:
      "先推送变更摘要卡片到飞书并挂起等待 feishu-approval 事件（最长 24 小时），审批通过后执行目标发布 Webhook（支持失败自动回滚）。",
    estimatedDuration: "等待人工审批（最长 24h）",
    paramsSchema: {
      changeSummary: "string (Markdown summary of change)",
      publishUrl: "string (target webhook URL to POST on approval)",
      publishBody: "Record<string, unknown> (JSON payload)",
      rollbackUrl: "string (optional compensation webhook URL)",
      timeout: "string (default '24 hours')",
    },
    exampleParams: {
      changeSummary: "发布 PartnerBoost Top-5 榜单页 v2",
      publishUrl: "https://p.isuyee.com/api/internal/publish",
      publishBody: { slug: "top-5-vpn", dryRun: false },
      timeout: "24 hours",
    },
  },
  {
    id: "custom-js-pipeline",
    title: "声明式多步 HTTP/Webhook 编排管道",
    description:
      "无需编写完整 JS，按声明式 steps 数组依次执行 HTTP 请求、状态断言与步间休眠；需要复杂逻辑时改用 wf_deploy_and_run_dynamic。",
    estimatedDuration: "取决于 steps 数量与 sleep 配置",
    paramsSchema: {
      steps:
        "Array<{ name: string; url: string; method?: string; headers?: Record<string,string>; body?: unknown; sleepAfter?: string; expectStatus?: number }>",
    },
    exampleParams: {
      steps: [
        { name: "health-check", url: "https://p.isuyee.com/health", method: "GET", expectStatus: 200 },
      ],
    },
  },
];

export class ManagedTemplateWorkflow extends ManagedWorkflowBase<Record<string, unknown>> {
  protected async execute(
    event: WorkflowEvent<WorkflowRunPayload<Record<string, unknown>>>,
    step: WorkflowStep,
  ): Promise<{ summary: string; details?: Record<string, unknown> }> {
    const templateId = event.payload.templateId as TemplateId;
    const params = event.payload.params || {};

    switch (templateId) {
      case "ci-deploy-watch":
        return this.runCiDeployWatch(step, params);
      case "batch-offer-patrol":
        return this.runBatchOfferPatrol(step, params);
      case "approval-gated-publish":
        return this.runApprovalGatedPublish(event, step, params);
      case "custom-js-pipeline":
        return this.runCustomPipeline(step, params);
      default:
        throw new NonRetryableError(`Unknown templateId: ${String(templateId)}`);
    }
  }

  private async runCiDeployWatch(step: WorkflowStep, params: Record<string, unknown>) {
    const repo = String(params.repo || "");
    const workflowFile = String(params.workflowFile || "");
    const ref = String(params.ref || "main");
    const dispatch = Boolean(params.dispatch);
    const maxPolls = Math.min(Number(params.maxPolls || 25), 60);

    if (!repo || !workflowFile) {
      throw new NonRetryableError("ci-deploy-watch requires params.repo and params.workflowFile");
    }
    const ghToken = (this.env.GITHUB_TOKEN || "").trim();
    if (!ghToken) {
      throw new NonRetryableError("GITHUB_TOKEN secret is not configured on cf-dynamic-workflows-mcp");
    }

    const ghHeaders = {
      Authorization: `Bearer ${ghToken}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "cf-dynamic-workflows-mcp",
      "Content-Type": "application/json",
    };

    if (dispatch) {
      await this.runStep(step, "github-dispatch-workflow", async () => {
        const resp = await fetch(
          `https://api.github.com/repos/${repo}/actions/workflows/${workflowFile}/dispatches`,
          {
            method: "POST",
            headers: ghHeaders,
            body: JSON.stringify({ ref, inputs: params.inputs || {} }),
          },
        );
        if (!resp.ok) {
          throw new Error(`GitHub dispatch failed: HTTP ${resp.status} ${await resp.text()}`);
        }
        return { dispatched: true };
      });
      await step.sleep("wait-for-run-registration", "10 seconds");
    }

    let latestRun: { id: number; status: string; conclusion: string | null; html_url: string } | null = null;
    for (let i = 1; i <= maxPolls; i++) {
      latestRun = await this.runStep(step, `poll-run-${i}`, async () => {
        const resp = await fetch(
          `https://api.github.com/repos/${repo}/actions/workflows/${workflowFile}/runs?branch=${encodeURIComponent(ref)}&per_page=1`,
          { headers: ghHeaders },
        );
        if (!resp.ok) throw new Error(`GitHub runs poll HTTP ${resp.status}`);
        const json = (await resp.json()) as {
          workflow_runs?: Array<{ id: number; status: string; conclusion: string | null; html_url: string }>;
        };
        const run = json.workflow_runs?.[0];
        if (!run) throw new Error("No workflow runs found yet");
        return run;
      });

      if (latestRun.status === "completed") break;
      await step.sleep(`sleep-poll-${i}`, "30 seconds");
    }

    if (!latestRun || latestRun.status !== "completed") {
      throw new Error(`Workflow ${workflowFile} did not finish within ${maxPolls} polls`);
    }

    if (latestRun.conclusion !== "success") {
      const failedJobs = await this.runStep(step, "fetch-failed-jobs", async () => {
        const resp = await fetch(
          `https://api.github.com/repos/${repo}/actions/runs/${latestRun!.id}/jobs`,
          { headers: ghHeaders },
        );
        if (!resp.ok) return [];
        const json = (await resp.json()) as {
          jobs?: Array<{ name: string; conclusion: string; steps?: Array<{ name: string; conclusion: string }> }>;
        };
        return (json.jobs || [])
          .filter((j) => j.conclusion !== "success")
          .map((j) => ({
            job: j.name,
            conclusion: j.conclusion,
            failedSteps: (j.steps || []).filter((s) => s.conclusion !== "success").map((s) => s.name),
          }));
      });
      throw new NonRetryableError(
        `CI Run #${latestRun.id} concluded with "${latestRun.conclusion}". URL: ${latestRun.html_url}. Failed: ${JSON.stringify(failedJobs)}`,
      );
    }

    return {
      summary: `CI ${repo}/${workflowFile} (${ref}) 运行成功 (#${latestRun.id})`,
      details: { runId: latestRun.id, conclusion: latestRun.conclusion, url: latestRun.html_url },
    };
  }

  private async runBatchOfferPatrol(step: WorkflowStep, params: Record<string, unknown>) {
    const urls = Array.isArray(params.urls) ? params.urls.map(String) : [];
    if (urls.length === 0) {
      throw new NonRetryableError("batch-offer-patrol requires non-empty params.urls[]");
    }
    const chunkSize = Math.min(Math.max(Number(params.chunkSize || 10), 1), 20);
    const expectedStatus = Array.isArray(params.expectedStatus)
      ? params.expectedStatus.map(Number)
      : [200, 301, 302];
    const timeoutMs = Math.min(Number(params.timeoutMs || 10_000), 25_000);

    const anomalies: Array<{ url: string; status: number | string; finalUrl?: string; latencyMs: number }> = [];
    let okCount = 0;

    for (let idx = 0; idx < urls.length; idx += chunkSize) {
      const chunk = urls.slice(idx, idx + chunkSize);
      const batchIndex = Math.floor(idx / chunkSize) + 1;
      const results = await this.runStep(step, `patrol-batch-${batchIndex}`, async () => {
        return Promise.all(
          chunk.map(async (url) => {
            const t0 = Date.now();
            try {
              const resp = await fetch(url, {
                method: "GET",
                redirect: "follow",
                signal: AbortSignal.timeout(timeoutMs),
              });
              return {
                url,
                status: resp.status,
                finalUrl: resp.url,
                ok: expectedStatus.includes(resp.status),
                latencyMs: Date.now() - t0,
              };
            } catch (e) {
              return {
                url,
                status: String((e as Error)?.message || e),
                ok: false,
                latencyMs: Date.now() - t0,
              };
            }
          }),
        );
      });

      for (const r of results) {
        if (r.ok) okCount++;
        else anomalies.push({ url: r.url, status: r.status, finalUrl: r.finalUrl, latencyMs: r.latencyMs });
      }
    }

    return {
      summary: `批量巡检完成：共 ${urls.length} 条，正常 ${okCount} 条，异常 ${anomalies.length} 条`,
      details: { total: urls.length, okCount, anomalyCount: anomalies.length, anomalies: anomalies.slice(0, 30) },
    };
  }

  private async runApprovalGatedPublish(
    event: WorkflowEvent<WorkflowRunPayload<Record<string, unknown>>>,
    step: WorkflowStep,
    params: Record<string, unknown>,
  ) {
    const changeSummary = String(params.changeSummary || "");
    const publishUrl = String(params.publishUrl || "");
    const rollbackUrl = params.rollbackUrl ? String(params.rollbackUrl) : "";
    const timeout = (params.timeout ? String(params.timeout) : "24 hours") as "24 hours";

    if (!changeSummary || !publishUrl) {
      throw new NonRetryableError("approval-gated-publish requires params.changeSummary and params.publishUrl");
    }

    await this.runStep(step, "notify-approval-request", async () => {
      return dispatchDualNotifications(
        this.env,
        {
          status: "approval_required",
          taskName: event.payload.taskName,
          instanceId: event.instanceId,
          templateId: "approval-gated-publish",
          durationMs: 0,
          summary: changeSummary,
          sessionId: event.payload.notify?.sessionId,
          harness: event.payload.notify?.harness,
        },
        event.payload.notify,
      );
    });

    const approval = await step.waitForEvent<{ approved: boolean; approver?: string; note?: string }>(
      "wait-feishu-approval",
      { type: "feishu-approval", timeout },
    );

    if (!approval.payload?.approved) {
      throw new NonRetryableError(
        `发布审批未通过 (${approval.payload?.approver || "unknown"}): ${approval.payload?.note || "rejected"}`,
      );
    }

    const publishRes = await this.runStep(
      step,
      "execute-publish",
      async () => {
        const resp = await fetch(publishUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(params.publishBody || {}),
        });
        if (!resp.ok) throw new Error(`Publish webhook HTTP ${resp.status}: ${await resp.text()}`);
        return { status: resp.status, body: (await resp.text()).slice(0, 500) };
      },
      rollbackUrl
        ? {
            rollback: async () => {
              await fetch(rollbackUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ instanceId: event.instanceId, reason: "workflow_rollback" }),
              });
            },
          }
        : undefined,
    );

    return {
      summary: `审批通过（${approval.payload.approver || "operator"}），已完成发布`,
      details: { approver: approval.payload.approver, publishRes },
    };
  }

  private async runCustomPipeline(step: WorkflowStep, params: Record<string, unknown>) {
    const steps = Array.isArray(params.steps)
      ? (params.steps as Array<{
          name: string;
          url: string;
          method?: string;
          headers?: Record<string, string>;
          body?: unknown;
          sleepAfter?: string;
          expectStatus?: number;
        }>)
      : [];

    if (steps.length === 0) {
      throw new NonRetryableError("custom-js-pipeline requires non-empty params.steps[]");
    }

    const outputs: Array<{ name: string; status: number }> = [];
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      const res = await this.runStep(step, s.name || `step-${i + 1}`, async () => {
        const resp = await fetch(s.url, {
          method: s.method || "GET",
          headers: s.headers,
          body: s.body !== undefined ? JSON.stringify(s.body) : undefined,
        });
        if (s.expectStatus && resp.status !== s.expectStatus) {
          throw new Error(`Expected HTTP ${s.expectStatus}, got ${resp.status}`);
        }
        if (!s.expectStatus && !resp.ok) {
          throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
        }
        return { status: resp.status };
      });
      outputs.push({ name: s.name || `step-${i + 1}`, status: res.status });
      if (s.sleepAfter) {
        await step.sleep(`sleep-after-${s.name || i + 1}`, s.sleepAfter as "10 seconds");
      }
    }

    return {
      summary: `声明式管道执行完成，共通过 ${outputs.length} 个步骤`,
      details: { outputs },
    };
  }
}
