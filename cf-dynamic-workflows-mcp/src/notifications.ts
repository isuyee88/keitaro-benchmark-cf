import type { Env, NotificationEvent } from "./types";

const SECRET_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._\-+/=]{8,}/gi,
  /\b(gh[pousr]_[A-Za-z0-9_]{12,})\b/g,
  /\b(sk-[A-Za-z0-9_\-]{12,})\b/g,
  /(api[_-]?key|token|secret|password)\s*[:=]\s*["']?[^\s"',;]{6,}/gi,
];

export function redactSecrets(input: string): string {
  let out = String(input || "");
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, "[REDACTED]");
  }
  return out.slice(0, 2000);
}

function buildFeishuCard(evt: NotificationEvent) {
  const palette =
    evt.status === "completed"
      ? { template: "green", badge: "✅ 工作流完成" }
      : evt.status === "approval_required"
        ? { template: "blue", badge: "⏸️ 等待飞书审批" }
        : { template: "red", badge: "🚨 工作流异常终止" };

  const durationSec = (evt.durationMs / 1000).toFixed(1);
  const lines: string[] = [
    `**任务名称**: ${evt.taskName}`,
    `**实例 ID**: \`${evt.instanceId}\``,
    `**范本/类型**: \`${evt.templateId}\``,
    `**总耗时**: ${durationSec}s`,
    `**摘要**: ${redactSecrets(evt.summary)}`,
  ];

  if (evt.lastCompletedStep) {
    lines.push(`**最后完成步骤**: \`${evt.lastCompletedStep}\``);
  }
  if (evt.failedStep) {
    lines.push(`**失败步骤**: \`${evt.failedStep}\``);
  }
  if (evt.errorMessage) {
    lines.push(`**错误详情**:\n\`\`\`\n${redactSecrets(evt.errorMessage)}\n\`\`\``);
  }
  if (evt.status === "approval_required") {
    lines.push(
      `**唤醒方式**: 调用 \`wf_instance_control\` (action=\`sendEvent\`, eventType=\`feishu-approval\`, payload=\`{"approved":true}\`)`,
    );
  } else if (evt.status === "errored") {
    lines.push(
      `**恢复方式**: 可在 Gemini 中调用 \`wf_instance_control\` (action=\`restart\`) 或检查 \`ci_inbox_list\``,
    );
  }

  return {
    msg_type: "interactive",
    card: {
      header: {
        template: palette.template,
        title: {
          tag: "plain_text",
          content: `${palette.badge} · ${evt.taskName}`,
        },
      },
      elements: [
        {
          tag: "markdown",
          content: lines.join("\n"),
        },
      ],
    },
  };
}

export async function dispatchDualNotifications(
  env: Env,
  evt: NotificationEvent,
  options?: { feishu?: boolean; ciOriginRouter?: boolean },
): Promise<{ feishu: string; ciOriginRouter: string }> {
  const enableFeishu = options?.feishu !== false;
  const enableRouter = options?.ciOriginRouter !== false;

  const [feishuRes, routerRes] = await Promise.allSettled([
    (async () => {
      if (!enableFeishu) return "skipped";
      const url = (env.FEISHU_WEBHOOK_URL || "").trim();
      if (!url) return "unconfigured";
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildFeishuCard(evt)),
        signal: AbortSignal.timeout(10_000),
      });
      if (!resp.ok) throw new Error(`Feishu HTTP ${resp.status}`);
      return "sent";
    })(),
    (async () => {
      if (!enableRouter) return "skipped";
      const base = (env.CI_ORIGIN_ROUTER_URL || "").replace(/\/+$/, "");
      if (!base) return "unconfigured";
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (env.CI_ROUTER_TOKEN) {
        headers["Authorization"] = `Bearer ${env.CI_ROUTER_TOKEN}`;
      }
      const resp = await fetch(`${base}/api/inbox/workflow`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          source: "cf-dynamic-workflows-mcp",
          timestamp: new Date().toISOString(),
          ...evt,
          summary: redactSecrets(evt.summary),
          errorMessage: evt.errorMessage ? redactSecrets(evt.errorMessage) : undefined,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!resp.ok) throw new Error(`CI-Router HTTP ${resp.status}`);
      return "sent";
    })(),
  ]);

  return {
    feishu:
      feishuRes.status === "fulfilled"
        ? feishuRes.value
        : `failed: ${redactSecrets(String(feishuRes.reason))}`,
    ciOriginRouter:
      routerRes.status === "fulfilled"
        ? routerRes.value
        : `failed: ${redactSecrets(String(routerRes.reason))}`,
  };
}
