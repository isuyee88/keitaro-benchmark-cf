// monitoring.ts —— #106-S1 Flow Monitoring 执行器：Target 解析 + Condition 求值 + 手动 Run 落库。
// S1 只求值并写 last_run_at/last_result；action 执行（Disable/Replace/Webhook）与 cron 到期消费在 S2
// （docs/106-monitoring-plan.md；同一 runMonitoringTask 双入口，沿 #50 domain-check 模式）。
// 求值判据（issue #106 验收口径）：
//   url_is_down  = fetch 异常（超时/DNS/断连）或 HTTP >= 500 → met
//   contains     = 响应体（截断上限内）包含关键词 → met（fetch 异常 → error，无法取体）
//   not_contains = 响应体不含关键词 → met（同上）
//   always       = 恒 met（纯触发型）
import type { Env } from "../types";

const FETCH_TIMEOUT_MS = 5_000;
/** 响应体检查上限：LP/offer 页面通常 < 64KB 文本；text() 全量读取后截断（监控目标可控）。 */
const BODY_TEXT_CAP = 64 * 1024;

export interface MonitoringTaskRow {
  id: number;
  flow_id: number;
  target_type: "url" | "offer";
  target_value: string;
  condition_type: "url_is_down" | "contains" | "not_contains" | "always";
  condition_value: string | null;
  action_type: "disable_flow" | "replace_direct_url" | "webhook";
  action_value: string | null;
  interval_minutes: number;
  state: "active" | "paused";
  last_run_at: string | null;
  last_result: string | null;
}

export interface RunOutcome {
  outcome: "met" | "not_met" | "error";
  cause: string;
  last_result: string;
  last_run_at: string;
}

/** offer 目标运行时按 id 解析 URL（不存快照：源对象改 URL 后监控不失效，#106 计划结论 4）。 */
async function resolveTargetUrl(env: Env, task: MonitoringTaskRow): Promise<string | null> {
  if (task.target_type === "url") return task.target_value;
  const row = await env.DB.prepare("SELECT url FROM offers WHERE id = ? AND archived_at IS NULL")
    .bind(task.target_value)
    .first<{ url: string }>();
  return row?.url ?? null;
}

/** 单任务执行：解析目标 → fetch → 求值 → 写 last_run_at/last_result。失败不抛（沿 domain-check「探测失败不抛断调用方」）。 */
export async function runMonitoringTask(env: Env, task: MonitoringTaskRow): Promise<RunOutcome> {
  const done = async (outcome: RunOutcome["outcome"], cause: string): Promise<RunOutcome> => {
    const last_result = `${outcome}:${cause}`;
    const last_run_at = new Date().toISOString();
    await env.DB.prepare(
      "UPDATE monitoring_tasks SET last_run_at = ?, last_result = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
    )
      .bind(last_run_at, last_result, task.id)
      .run();
    return { outcome, cause, last_result, last_run_at };
  };

  const url = await resolveTargetUrl(env, task);
  if (!url) return done("error", "target-unresolved");

  // always = 纯触发型（Keitaro：只配 Action 触发 webhook 等），不依赖目标状态——短路不 fetch。
  if (task.condition_type === "always") return done("met", "always");

  let status: number | null = null;
  let body = "";
  let fetchErr: string | null = null;
  try {
    const res = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    status = res.status;
    body = (await res.text()).slice(0, BODY_TEXT_CAP);
  } catch (e) {
    fetchErr = (e instanceof Error ? e.message : String(e)).slice(0, 120);
  }

  switch (task.condition_type) {
    case "url_is_down":
      if (fetchErr != null) return done("met", "fetch-error");
      if ((status ?? 0) >= 500) return done("met", `http-${status}`);
      return done("not_met", `http-${status}`);
    case "contains":
    case "not_contains": {
      if (fetchErr != null) return done("error", `fetch-error:${fetchErr}`);
      const hit = body.includes(task.condition_value ?? "");
      if (task.condition_type === "contains")
        return done(hit ? "met" : "not_met", `http-${status}:${hit ? "contains" : "no-contains"}`);
      return done(hit ? "not_met" : "met", `http-${status}:${hit ? "contains" : "no-contains"}`);
    }
  }
}
