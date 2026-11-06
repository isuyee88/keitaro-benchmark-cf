// domain-check.ts —— #50 Domains 健康探测：DNS 解析 + HTTP 可达，结果落 D1。
// 判据（runbook 挂账）：hostname 解析失败或首次 HTTP 探测异常 → fail + error_note 摘要；
// fetch 一律 https:// 优先，https 异常再试 http（参考站 OK 绿/FAIL 红 + 错误 tooltip 的数据源）。
// 超时 5s（AbortSignal.timeout）；探测写 check_status/last_checked_at/error_note 三列，
// 不碰 updated_at（健康探测不是对象编辑，避免误触发乐观刷新）。
import type { Env } from "../types";

const PROBE_TIMEOUT_MS = 5_000;

export interface DomainCheckResult {
  id: string;
  hostname: string;
  check_status: "ok" | "fail";
  error_note: string | null;
}

/** 单域名探测：DNS+HTTPS 可达 → ok；异常 → fail + 摘要。 */
export async function checkDomain(
  hostname: string,
): Promise<{ check_status: "ok" | "fail"; error_note: string | null }> {
  try {
    const res = await fetch(`https://${hostname}/favicon.ico`, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    // 任何 HTTP 响应（含 4xx/5xx）都证明域名解析且 HTTP 栈可达——判 ok（参考站只判可达性）。
    if (res.status > 0) return { check_status: "ok", error_note: null };
  } catch {
    // https 异常 → 试 http（部分老站无 TLS）。
  }
  try {
    const res = await fetch(`http://${hostname}/favicon.ico`, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (res.status > 0) return { check_status: "ok", error_note: null };
    return { check_status: "fail", error_note: `unexpected response` };
  } catch (e) {
    return { check_status: "fail", error_note: (e instanceof Error ? e.message : String(e)).slice(0, 500) };
  }
}

/** 批量探测全部未归档域名并落库（cron 入口）。 */
export async function runDomainChecks(
  env: Env,
): Promise<{ total: number; failed: number; results: DomainCheckResult[] }> {
  const rows = await env.DB.prepare("SELECT id, hostname FROM domains WHERE archived_at IS NULL").all<{
    id: string;
    hostname: string;
  }>();
  const results: DomainCheckResult[] = [];
  let failed = 0;
  for (const row of rows.results) {
    const r = await checkDomain(row.hostname);
    await env.DB.prepare(
      "UPDATE domains SET check_status = ?, last_checked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), error_note = ? WHERE id = ?",
    )
      .bind(r.check_status, r.error_note, row.id)
      .run();
    if (r.check_status === "fail") failed += 1;
    results.push({ id: row.id, hostname: row.hostname, ...r });
  }
  return { total: results.length, failed, results };
}
