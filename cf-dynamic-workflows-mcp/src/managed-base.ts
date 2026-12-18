import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
  type WorkflowStepConfig,
} from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { dispatchDualNotifications, redactSecrets } from "./notifications";
import type { Env, WorkflowRunPayload } from "./types";

export interface ManagedStepOptions {
  maxRetries?: number;
  timeout?: WorkflowStepConfig["timeout"];
  rollback?: () => Promise<void>;
}

const TERMINAL_HTTP_RE = /\b(400|401|403|404|422)\b|invalid|unauthorized|forbidden|not found/i;
const RATE_LIMIT_RE = /\b429\b|rate.?limit|too many requests|quota/i;

export function isTerminalError(err: unknown): boolean {
  if (err instanceof NonRetryableError) return true;
  const msg = String((err as Error)?.message ?? err ?? "");
  return TERMINAL_HTTP_RE.test(msg);
}

/**
 * L1 Adaptive retry delay function:
 * - Rate-limit / 429: linear-backoff 30s * attempt
 * - Transient network / 5xx: 10s
 */
export function buildAdaptiveRetryConfig(
  maxRetries = 4,
  timeout: WorkflowStepConfig["timeout"] = "10 minutes",
): WorkflowStepConfig {
  return {
    retries: {
      limit: maxRetries,
      delay: ({ ctx, error }) => {
        const msg = String(error?.message ?? "");
        if (RATE_LIMIT_RE.test(msg)) {
          return `${Math.min(ctx.attempt, 6) * 30} seconds` as const;
        }
        return "10 seconds" as const;
      },
    },
    timeout,
  };
}

/**
 * Unified Durable Execution Base Class:
 * - L1: Adaptive retries via dynamic delay function
 * - L2: Automatic NonRetryableError circuit-breaker for terminal errors
 * - L3: Reverse-order Saga rollback compensation handlers
 * - L4: Guaranteed Feishu + ci-origin-router dual-channel completion & error notifications
 */
export abstract class ManagedWorkflowBase<
  P = Record<string, unknown>,
> extends WorkflowEntrypoint<Env, WorkflowRunPayload<P>> {
  private lastCompletedStep = "init";
  private currentStep = "init";
  private rollbacks: Array<{ name: string; fn: () => Promise<void> }> = [];

  protected abstract execute(
    event: WorkflowEvent<WorkflowRunPayload<P>>,
    step: WorkflowStep,
  ): Promise<{ summary: string; details?: Record<string, unknown> }>;

  protected async runStep<T>(
    step: WorkflowStep,
    name: string,
    fn: () => Promise<T>,
    opts: ManagedStepOptions = {},
  ): Promise<T> {
    this.currentStep = name;
    const config = buildAdaptiveRetryConfig(opts.maxRetries ?? 4, opts.timeout ?? "10 minutes");

    const value = (await step.do(name, config, async () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (await fn()) as any;
      } catch (err) {
        if (isTerminalError(err)) {
          throw new NonRetryableError(
            err instanceof Error ? err.message : String(err),
          );
        }
        throw err;
      }
    })) as unknown as T;

    this.lastCompletedStep = name;
    if (opts.rollback) {
      this.rollbacks.push({ name, fn: opts.rollback });
    }
    return value;
  }

  private async runCompensations(step: WorkflowStep): Promise<string[]> {
    const executed: string[] = [];
    for (let i = this.rollbacks.length - 1; i >= 0; i--) {
      const item = this.rollbacks[i];
      try {
        await step.do(`rollback:${item.name}`, { retries: { limit: 2, delay: "5 seconds" } }, async () => {
          await item.fn();
        });
        executed.push(item.name);
      } catch (rbErr) {
        console.error(`[rollback:${item.name}] failed:`, redactSecrets(String(rbErr)));
      }
    }
    return executed;
  }

  async run(event: WorkflowEvent<WorkflowRunPayload<P>>, step: WorkflowStep) {
    const payload = event.payload;
    const startedMs = payload.startedAt ? Date.parse(payload.startedAt) : Date.now();
    const taskName = payload.taskName || "unnamed-workflow";
    const templateId = payload.templateId || "dynamic";

    try {
      const outcome = await this.execute(event, step);
      const durationMs = Math.max(0, Date.now() - startedMs);

      const notifyResult = await step.do(
        "notify-complete",
        { retries: { limit: 3, delay: "5 seconds" } },
        async () =>
          dispatchDualNotifications(
            this.env,
            {
              status: "completed",
              taskName,
              instanceId: event.instanceId,
              templateId,
              durationMs,
              summary: outcome.summary,
              details: outcome.details,
              lastCompletedStep: this.lastCompletedStep,
              sessionId: payload.notify?.sessionId,
              harness: payload.notify?.harness,
            },
            payload.notify,
          ),
      );

      return {
        ok: true,
        instanceId: event.instanceId,
        durationMs,
        summary: outcome.summary,
        details: outcome.details,
        notifyResult,
      };
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startedMs);
      const errorMessage = err instanceof Error ? err.stack || err.message : String(err);
      const rolledBack = await this.runCompensations(step);

      await step.do(
        "notify-error",
        { retries: { limit: 3, delay: "5 seconds" } },
        async () =>
          dispatchDualNotifications(
            this.env,
            {
              status: "errored",
              taskName,
              instanceId: event.instanceId,
              templateId,
              durationMs,
              summary: `步骤 ${this.currentStep} 执行失败${rolledBack.length ? `（已回滚: ${rolledBack.join(", ")}）` : ""}`,
              failedStep: this.currentStep,
              lastCompletedStep: this.lastCompletedStep,
              errorMessage,
              sessionId: payload.notify?.sessionId,
              harness: payload.notify?.harness,
            },
            payload.notify,
          ),
      );

      throw err;
    }
  }
}

/**
 * Wraps Gemini-authored dynamic JS workflow code into a full Dynamic Worker module
 * with built-in L1 adaptive retry, L2 NonRetryableError, and L4 dual-channel notifications.
 *
 * Expected userCode contract:
 *   export async function execute(ctx, step) {
 *     // ctx = { params, instanceId, runStep, NonRetryableError }
 *     return { summary: "...", details: {} };
 *   }
 */
export function buildDynamicWorkerModule(userCode: string): string {
  return `
import { WorkflowEntrypoint } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";

// --- User-authored dynamic workflow module ---
${userCode}
// --- End user module ---

const TERMINAL_RE = /\\b(400|401|403|404|422)\\b|invalid|unauthorized|forbidden|not found/i;
const RATE_LIMIT_RE = /\\b429\\b|rate.?limit|too many requests|quota/i;

async function notifyHost(env, evt) {
  if (!env.HOST_NOTIFY_URL) return { skipped: true };
  try {
    const resp = await fetch(env.HOST_NOTIFY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(env.HOST_INTERNAL_TOKEN ? { Authorization: "Bearer " + env.HOST_INTERNAL_TOKEN } : {}),
      },
      body: JSON.stringify(evt),
    });
    return { status: resp.status };
  } catch (e) {
    return { error: String(e) };
  }
}

export class DynamicUserWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const payload = event.payload || {};
    const startedMs = payload.startedAt ? Date.parse(payload.startedAt) : Date.now();
    let currentStep = "init";
    let lastCompletedStep = "init";

    const runStep = async (name, fn, opts = {}) => {
      currentStep = name;
      const limit = opts.maxRetries ?? 4;
      const config = {
        retries: {
          limit,
          delay: ({ ctx, error }) => {
            if (RATE_LIMIT_RE.test(String(error?.message ?? ""))) {
              return Math.min(ctx.attempt, 6) * 30 + " seconds";
            }
            return "10 seconds";
          },
        },
        timeout: opts.timeout ?? "10 minutes",
      };
      const res = await step.do(name, config, async () => {
        try {
          return await fn();
        } catch (err) {
          if (err instanceof NonRetryableError || TERMINAL_RE.test(String(err?.message ?? err))) {
            throw new NonRetryableError(err instanceof Error ? err.message : String(err));
          }
          throw err;
        }
      });
      lastCompletedStep = name;
      return res;
    };

    try {
      if (typeof execute !== "function") {
        throw new NonRetryableError("Dynamic workflow script must define: export async function execute(ctx, step)");
      }
      const outcome = await execute(
        {
          params: payload.params || {},
          instanceId: event.instanceId,
          taskName: payload.taskName || "dynamic-task",
          runStep,
          NonRetryableError,
        },
        step,
      );
      const summary = typeof outcome?.summary === "string" ? outcome.summary : "Dynamic workflow completed";
      const durationMs = Math.max(0, Date.now() - startedMs);
      await step.do("notify-complete", async () =>
        notifyHost(this.env, {
          status: "completed",
          taskName: payload.taskName || "dynamic-task",
          instanceId: event.instanceId,
          templateId: "dynamic:" + (payload.scriptId || "unknown"),
          durationMs,
          summary,
          details: outcome?.details,
          lastCompletedStep,
          notify: payload.notify,
        }),
      );
      return { ok: true, summary, details: outcome?.details, durationMs };
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startedMs);
      await step.do("notify-error", async () =>
        notifyHost(this.env, {
          status: "errored",
          taskName: payload.taskName || "dynamic-task",
          instanceId: event.instanceId,
          templateId: "dynamic:" + (payload.scriptId || "unknown"),
          durationMs,
          summary: "动态工作流步骤 " + currentStep + " 失败",
          failedStep: currentStep,
          lastCompletedStep,
          errorMessage: err instanceof Error ? err.stack || err.message : String(err),
          notify: payload.notify,
        }),
      );
      throw err;
    }
  }
}

export default {
  async fetch(request, env) {
    const body = await request.json();
    const instance = await env.WORKFLOWS.create({
      id: body.instanceId,
      params: body.params,
    });
    return Response.json({ id: await instance.id });
  },
};
`.trim();
}
