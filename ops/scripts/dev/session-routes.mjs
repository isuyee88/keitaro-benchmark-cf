// session-routes.mjs —— 把「谁发起的工作」写进本地交付事件，供 DSH 会话桥精确路由。
//
// 背景：多会话并发时，webhook / autopilot 回执若靠“最近活跃会话”猜测会投错会话。
// 交付脚本在发起 PR / 合并时把 DSH_SESSION_ID 落进 `.session-routes.jsonl`；
// 桥插件（@local/webhook-session-bridge）按 pr → mergeSha/sha → branch 索引，
// 把 CI / 部署结果送回发起会话。
//
// 用法（模块复用）：
//   appendSessionRoute(dir, { kind: "pr", branch, pr, sha, title })
//   currentSessionId() // DSH_SESSION_ID 或 TRACK_WEBHOOK_SESSION（仅接受 session-* 格式）
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";

export const SESSION_ROUTES_FILE = ".session-routes.jsonl";
const SESSION_ID_PATTERN = /^session-[A-Za-z0-9_-]{8,}$/;

export function currentSessionId(env = process.env) {
  const raw = String(env.DSH_SESSION_ID ?? env.TRACK_WEBHOOK_SESSION ?? "").trim();
  return SESSION_ID_PATTERN.test(raw) ? raw : "";
}

/** 追加一条会话路由记录（best-effort；无会话 ID 时不写）。返回是否写入成功。 */
export function appendSessionRoute(dir, record, env = process.env) {
  const sessionId = String(record?.sessionId ?? "") || currentSessionId(env);
  if (!sessionId) return false;
  try {
    appendFileSync(
      resolve(dir, SESSION_ROUTES_FILE),
      `${JSON.stringify({ at: new Date().toISOString(), ...record, sessionId })}\n`,
      "utf8",
    );
    return true;
  } catch {
    return false;
  }
}
