// domain-check.ts —— #50+#436 Domains 健康探测：DNS(1A/AAAA) + HTTP(S) 可达，结果落 D1。
// 本探测只写“观察到的事实”，不填假值：解析/IP/SSL/CF 代理/错误处置均来自真实请求；
// 探不到或无法推导的字段保持 NULL（UI 显示“未探测”）。
// 判据：#50 语义不变——hostname 真实可达（https 优先，异常再试 http，任何 status>0 即 ok）。
// #436 新增推导：
//   is_ssl           https 探测成功 → 1；仅 http 成功 → 0；都不成功 → NULL
//   ssl_redirect     http 探测观察到 3xx 且 Location 指向 https → 1，否则 NULL
//   cloudflare_proxy 成功响应带 CF 特征（server=cloudflare 或 cf-ray 头）→ 1；否则 0
//   dns_provider     确认经 Cloudflare 代理时 → 'Cloudflare'，否则 NULL（未探测）
//   error_status/error_solution 失败时给类别与处置文案；成功置 NULL
//   next_check_at    探测完成后的下一次计划检查时刻（ISO）；成功/失败都填充
// 超时 5s；探测写健康列 + 元数据列，不碰 updated_at（#50 约定）。
import type { Env } from "../types";

const PROBE_TIMEOUT_MS = 5_000;
const NEXT_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1h：与 cron 每小时探测同频。
const DNS_ENDPOINT = "https://cloudflare-dns.com/dns-query";

/** 一次 http(s) 探测的可观察结果；网络/非预期错误由调用方以 throw 报告。 */
export interface HttpProbeOutcome {
  status: number;
  /** http → https 跳转：3xx 且 Location 以 https:// 开头。 */
  redirectedToHttps: boolean;
  /** Cloudflare 代理特征：server=cloudflare 或存在 cf-ray 响应头。 */
  cloudflareProxied: boolean;
}

export type ResolveDns = (hostname: string) => Promise<string[]>;
export type ProbeHttp = (url: string) => Promise<HttpProbeOutcome>;

export interface DomainProbeOutcome {
  check_status: "ok" | "fail";
  error_note: string | null;
  /** 1 = HTTPS 可达；0 = 仅 HTTP 可达；null = 不可推导（未探测）。 */
  is_ssl: 0 | 1 | null;
  /** 1 = 观察到 http→https 跳转；null = 未观察。 */
  ssl_redirect: 0 | 1 | null;
  /** 1 = 响应带 CF 代理特征；0 = 经非 CF 直连可达；null = 无法判断。 */
  cloudflare_proxy: 0 | 1 | null;
  /** 确认经 Cloudflare 代理时填 'Cloudflare'，否则 null（未探测）。 */
  dns_provider: string | null;
  error_status: "DNS" | "HTTP" | null;
  error_solution: string | null;
  next_check_at: string | null;
}

/** 通过 DNS-over-HTTPS 真解析 A + AAAA；返回命中的 IP（IPv4/IPv6），查询失败则 throw。 */
export async function resolveDnsOverHttps(hostname: string): Promise<string[]> {
  const answerType = async (type: "A" | "AAAA"): Promise<string[]> => {
    const url = `${DNS_ENDPOINT}?name=${encodeURIComponent(hostname)}&type=${type}`;
    const res = await fetch(url, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`dns query failed: HTTP ${res.status}`);
    const body = (await res.json()) as { Status?: number; Answer?: Array<{ type: number; data: string }> };
    if (body.Status !== undefined && body.Status !== 0) throw new Error(`dns query failed: rc ${body.Status}`);
    return (body.Answer ?? []).filter((a) => a.type === (type === "A" ? 1 : 28)).map((a) => a.data);
  };
  const [a, aaaa] = await Promise.all([answerType("A"), answerType("AAAA")]);
  return [...a, ...aaaa];
}

/** 真实 HTTP 探测（redirect=manual；非预期抛出由其外层/调用方处理）。 */
export async function probeHttpDefault(url: string): Promise<HttpProbeOutcome> {
  const res = await fetch(url, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  const location = res.headers.get("location") ?? "";
  const server = (res.headers.get("server") ?? "").toLowerCase();
  const redirectedToHttps = res.status >= 300 && res.status < 400 && location.toLowerCase().startsWith("https://");
  const cloudflareProxied = server === "cloudflare" || res.headers.get("cf-ray") !== null;
  return { status: res.status, redirectedToHttps, cloudflareProxied };
}

const DNS_SOLUTION = "Add A/AAAA records at the registrar or DNS provider, then reprobe.";
const HTTP_SOLUTION = "The domain resolves but the HTTP(S) origin is unreachable. Check the origin and proxy.";

/** 探测纯逻辑：真实请求经由 deps 注入，便于单测（断言以观察事实为准，不伪造）。 */
export async function probeDomain(
  hostname: string,
  deps: { resolveDns: ResolveDns; probeHttp: ProbeHttp },
  now: number = Date.now(),
): Promise<DomainProbeOutcome> {
  const outcome: DomainProbeOutcome = {
    check_status: "fail",
    error_note: null,
    is_ssl: null,
    ssl_redirect: null,
    cloudflare_proxy: null,
    dns_provider: null,
    error_status: null,
    error_solution: null,
    next_check_at: new Date(now + NEXT_CHECK_INTERVAL_MS).toISOString(),
  };

  // 1) DNS 解析 A + AAAA（真实解析；查询异常不算“无记录”，仍以 HTTP 可达为准）。
  let dnsError: string | null = null;
  let dnsRecords: string[] | null = null; // null=未解析成功
  try {
    dnsRecords = await deps.resolveDns(hostname);
  } catch (e) {
    dnsError = e instanceof Error ? e.message : String(e);
  }

  // 2) HTTPS 探测；3) 失败回退 HTTP（均为真实可达性观察）。
  let https: HttpProbeOutcome | null = null;
  let http: HttpProbeOutcome | null = null;
  let httpError: string | null = null;
  try {
    https = await deps.probeHttp(`https://${hostname}/favicon.ico`);
  } catch {
    try {
      http = await deps.probeHttp(`http://${hostname}/favicon.ico`);
    } catch (e) {
      httpError = e instanceof Error ? e.message : String(e);
    }
  }

  const reached = https !== null || http !== null;
  if (reached) {
    outcome.check_status = "ok";
  } else {
    // 任一观测失败：分类 + 处置文案；DNS 无记录/解析异常归 DNS，否则按 HTTP 可达失败。
    const noRecords = dnsRecords !== null && dnsRecords.length === 0;
    outcome.check_status = "fail";
    outcome.error_status = noRecords || dnsError !== null ? "DNS" : "HTTP";
    outcome.error_solution = outcome.error_status === "DNS" ? DNS_SOLUTION : HTTP_SOLUTION;
    outcome.error_note = (noRecords ? "no A/AAAA records" : (dnsError ?? httpError ?? "unreachable")).slice(0, 500);
  }

  outcome.is_ssl = https !== null ? 1 : http !== null ? 0 : null;
  outcome.ssl_redirect = http !== null && http.redirectedToHttps ? 1 : null;
  // CF 代理判定取成功响应的特征；无成功响应则不可判断。
  const proxySig = https?.cloudflareProxied ?? http?.cloudflareProxied ?? false;
  if (reached) {
    outcome.cloudflare_proxy = proxySig ? 1 : 0;
    if (proxySig) outcome.dns_provider = "Cloudflare";
  }
  return outcome;
}

/** 单域名探测（生产默认依赖：DNS-over-HTTPS + 真实 http(s)）。 */
export function checkDomain(hostname: string, now: number = Date.now()): Promise<DomainProbeOutcome> {
  return probeDomain(hostname, { resolveDns: resolveDnsOverHttps, probeHttp: probeHttpDefault }, now);
}

const UPDATE_SQL = `UPDATE domains SET
    check_status = ?, last_checked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), error_note = ?,
    is_ssl = ?, ssl_redirect = ?, cloudflare_proxy = ?, dns_provider = ?,
    error_status = ?, error_solution = ?, next_check_at = ?
  WHERE id = ?`;

/** 把一次探测结果写入 D1（健康列 + #436 元数据列；不碰 updated_at——#50 约定）。 */
export function writeDomainCheck(env: Env, id: string, o: DomainProbeOutcome) {
  return env.DB.prepare(UPDATE_SQL)
    .bind(
      o.check_status,
      o.error_note,
      o.is_ssl,
      o.ssl_redirect,
      o.cloudflare_proxy,
      o.dns_provider,
      o.error_status,
      o.error_solution,
      o.next_check_at,
      id,
    )
    .run();
}

export interface DomainCheckResult {
  id: string;
  hostname: string;
  check_status: "ok" | "fail";
  error_note: string | null;
  is_ssl: 0 | 1 | null;
  ssl_redirect: 0 | 1 | null;
  cloudflare_proxy: 0 | 1 | null;
  dns_provider: string | null;
  error_status: "DNS" | "HTTP" | null;
  error_solution: string | null;
  next_check_at: string | null;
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
    await writeDomainCheck(env, row.id, r);
    if (r.check_status === "fail") failed += 1;
    results.push({ id: row.id, hostname: row.hostname, ...r });
  }
  return { total: results.length, failed, results };
}
