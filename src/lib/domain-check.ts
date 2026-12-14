// #50/#436: Store DNS observations only; arbitrary user-supplied destinations are not probed.
import type { Env } from "../types";
import { executeSql, queryAll } from "../infra/db";

const PROBE_TIMEOUT_MS = 5_000;
const DNS_ENDPOINT = "https://cloudflare-dns.com/dns-query";
// The Worker triggers every minute. src/cron.ts runs this batch at minute 7 UTC.
const DOMAIN_CHECK_UTC_MINUTE = 7;

export function nextDomainCheckAt(now: number): string {
  const next = new Date(now);
  next.setUTCMinutes(DOMAIN_CHECK_UTC_MINUTE, 0, 0);
  if (next.getTime() <= now) next.setUTCHours(next.getUTCHours() + 1);
  return next.toISOString();
}

export type ResolveDns = (hostname: string) => Promise<string[]>;
export type ResolveNameservers = (hostname: string) => Promise<string[]>;

export interface DomainProbeOutcome {
  check_status: "fail" | "unverified";
  error_note: string | null;
  is_ssl: 0 | 1 | null;
  ssl_redirect: 0 | 1 | null;
  cloudflare_proxy: 0 | 1 | null;
  // #436：注册商取自 RDAP（公开注册局/注册商目录）；查不到保持 null，绝不填假值。
  registrar: string | null;
  dns_provider: string | null;
  dns_nameservers: string | null;
  error_status: "DNS" | "HTTP" | null;
  error_solution: string | null;
  next_check_at: string;
}

interface DnsAnswer {
  name?: string;
  type: number;
  data: string;
}

async function queryDns(hostname: string, type: "A" | "AAAA" | "NS"): Promise<DnsAnswer[]> {
  const url = new URL(DNS_ENDPOINT);
  url.searchParams.set("name", hostname);
  url.searchParams.set("type", type);
  const res = await fetch(url.toString(), {
    headers: { accept: "application/dns-json" },
    // Workers fetch 不实现 redirect:"error"（运行时抛 Invalid redirect value，探测因此长期全失败）。
    // 用 manual 并显式把 3xx 当失败，保持「不跟随到任意目的地」的原意。
    redirect: "manual",
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    throw new Error("dns query refused redirect: HTTP " + res.status);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error("dns query failed: HTTP " + res.status);
  }
  const body = (await res.json()) as { Status?: number; TC?: boolean; Answer?: DnsAnswer[] };
  if (body.Status !== undefined && body.Status !== 0) throw new Error("dns query failed: rc " + body.Status);
  if (body.TC) throw new Error("dns query failed: truncated answer");
  return body.Answer ?? [];
}

/** #436：RDAP 查注册商。rdap.org 是公共 bootstrap，会 302 到对应注册局/注册商。
 * 任何失败（网络/非 JSON/无 registrar 实体）都返回 null——宁缺勿假。 */
/** RDAP 只认可注册域（isuyee.com），子域（top.isuyee.com）会 404。
 * 取末两段作为可注册域；常见二级 TLD（co.uk 等）取末三段。 */
export function registrableDomain(hostname: string): string {
  const labels = hostname.replace(/\.$/, "").toLowerCase().split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const secondLevel = new Set(["co", "com", "net", "org", "gov", "edu", "ac"]);
  const tld = labels[labels.length - 1];
  const sld = labels[labels.length - 2];
  const take = tld.length === 2 && secondLevel.has(sld) ? 3 : 2;
  return labels.slice(-take).join(".");
}

export async function lookupRegistrar(hostname: string): Promise<string | null> {
  try {
    const domain = registrableDomain(hostname);
    const tld = domain.split(".").pop() ?? "";
    // .com/.net 直连 Verisign 权威 RDAP，省掉 rdap.org 的 302 一跳（Worker 5s 预算下更稳）。
    const endpoint =
      tld === "com" || tld === "net"
        ? `https://rdap.verisign.com/${tld}/v1/domain/${encodeURIComponent(domain)}`
        : `https://rdap.org/domain/${encodeURIComponent(domain)}`;
    const res = await fetch(endpoint, {
      headers: { accept: "application/rdap+json, application/json" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const body = (await res.json()) as {
      entities?: Array<{ roles?: string[]; vcardArray?: [string, Array<[string, unknown, string, string]>] }>;
    };
    const registrar = (body.entities ?? []).find((e) => (e.roles ?? []).includes("registrar"));
    const fn = registrar?.vcardArray?.[1]?.find((v) => v[0] === "fn");
    const name = typeof fn?.[3] === "string" ? fn[3].trim() : "";
    return name ? name.slice(0, 200) : null;
  } catch {
    return null;
  }
}

export async function resolveDnsOverHttps(hostname: string): Promise<string[]> {
  const [a, aaaa] = await Promise.all([queryDns(hostname, "A"), queryDns(hostname, "AAAA")]);
  return [...a.filter((answer) => answer.type === 1), ...aaaa.filter((answer) => answer.type === 28)].map(
    (answer) => answer.data,
  );
}

const normalizeDnsName = (name: string) => name.toLowerCase().replace(/\.$/, "");
const DNS_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

async function resolveNameservers(hostname: string): Promise<string[]> {
  // Use only NS answers owned by this exact name. A CNAME target's NS is not its delegation.
  const owner = normalizeDnsName(hostname);
  const records = await queryDns(hostname, "NS");
  const nameservers = records
    .filter((record) => record.type === 2 && typeof record.name === "string" && normalizeDnsName(record.name) === owner)
    .map((record) => normalizeDnsName(record.data))
    .filter((name) => DNS_NAME.test(name));
  return [...new Set(nameservers)].sort();
}

const DNS_SOLUTION =
  "Check the A and AAAA records and delegation at the registrar or DNS provider. Run the check again.";
const errorMessage = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
export const DOMAIN_HTTP_PROBE_NOTE = "HTTP/TLS probes are disabled for arbitrary domains.";

// RFC 6761 §6.4/§6.3: these names never resolve on the public DNS. Fail them without a query.
const RESERVED_UNRESOLVABLE = /(^|\.)(invalid|localhost)\.?$/i;
export const isReservedUnresolvableHostname = (hostname: string): boolean => RESERVED_UNRESOLVABLE.test(hostname);

/** RFC 6761 保留名不可能解析的确定性失败结果。 */
function reservedHostnameOutcome(nowMs: number): DomainProbeOutcome {
  return {
    check_status: "fail",
    error_note: "Reserved top-level domain (RFC 6761). It never resolves on the public DNS. " + DOMAIN_HTTP_PROBE_NOTE,
    is_ssl: null,
    ssl_redirect: null,
    cloudflare_proxy: null,
    registrar: null,
    dns_provider: null,
    dns_nameservers: null,
    error_status: "DNS",
    error_solution: "Use a registered domain name.",
    next_check_at: nextDomainCheckAt(nowMs),
  };
}

/** DNS 探测说明拼接：解析成功 / 失败原因 / 无记录。 */
function dnsStatusNote(hasDns: boolean, dns: PromiseSettledResult<string[]>): string {
  if (hasDns) return "DNS resolved successfully.";
  return dns.status === "rejected" ? errorMessage(dns.reason) : "no A/AAAA records";
}

/** Cloudflare 权威判定：全部 NS 为 *.ns.cloudflare.com → Cloudflare。 */
function dnsProviderOf(nameservers: readonly string[]): string | null {
  return nameservers.length > 0 && nameservers.every((name) => name.endsWith(".ns.cloudflare.com"))
    ? "Cloudflare"
    : null;
}

/** 组装探测结果（除保留名分支外的总装）。 */
function buildProbeOutcome(input: {
  hasDns: boolean;
  dnsStatusNote: string;
  nameservers: string[];
  dnsProvider: string | null;
  registrar: string | null;
  nowMs: number;
}): DomainProbeOutcome {
  return {
    check_status: input.hasDns ? "unverified" : "fail",
    error_note: `${input.dnsStatusNote} ${DOMAIN_HTTP_PROBE_NOTE}`,
    is_ssl: null,
    ssl_redirect: null,
    cloudflare_proxy: null,
    registrar: input.registrar,
    dns_provider: input.dnsProvider,
    dns_nameservers: input.nameservers.length > 0 ? input.nameservers.join(", ") : null,
    error_status: input.hasDns ? null : "DNS",
    error_solution: input.hasDns ? null : DNS_SOLUTION,
    next_check_at: nextDomainCheckAt(input.nowMs),
  };
}

export async function probeDomain(
  hostname: string,
  deps: { resolveDns: ResolveDns; resolveNameservers?: ResolveNameservers; lookupRegistrar?: typeof lookupRegistrar },
  now?: number,
): Promise<DomainProbeOutcome> {
  const nowMs = now ?? Date.now();
  if (isReservedUnresolvableHostname(hostname)) return reservedHostnameOutcome(nowMs);
  const [dns, ns, reg] = await Promise.allSettled([
    deps.resolveDns(hostname),
    deps.resolveNameservers?.(hostname) ?? Promise.resolve([]),
    deps.lookupRegistrar?.(hostname) ?? lookupRegistrar(hostname),
  ]);
  const nameservers = ns.status === "fulfilled" ? ns.value : [];
  const hasDns = dns.status === "fulfilled" && dns.value.length > 0;
  return buildProbeOutcome({
    hasDns,
    dnsStatusNote: dnsStatusNote(hasDns, dns),
    nameservers,
    dnsProvider: dnsProviderOf(nameservers),
    registrar: reg.status === "fulfilled" ? reg.value : null,
    nowMs,
  });
}

export async function checkDomain(
  hostname: string,
  now?: number,
  /** #436：仅对本账号 CF zone 读 SSL/代理状态；未提供或返回 null 时三项保持 null。 */
  readSecurity?: (hostname: string) => Promise<{
    is_ssl: 0 | 1 | null;
    ssl_redirect: 0 | 1 | null;
    cloudflare_proxy: 0 | 1 | null;
  } | null>,
): Promise<DomainProbeOutcome> {
  const outcome = await probeDomain(hostname, { resolveDns: resolveDnsOverHttps, resolveNameservers }, now);
  const security = readSecurity ? await readSecurity(hostname).catch(() => null) : null;
  return security ? { ...outcome, ...security } : outcome;
}

const UPDATE_SQL = `UPDATE domains SET
    check_status = ?, last_checked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), error_note = ?,
    is_ssl = ?, ssl_redirect = ?, cloudflare_proxy = ?, registrar = ?, dns_provider = ?, dns_nameservers = ?,
    error_status = ?, error_solution = ?, next_check_at = ?
  WHERE id = ? AND hostname = ? AND archived_at IS NULL`;

export function writeDomainCheck(env: Env, domain: { id: string; hostname: string }, o: DomainProbeOutcome) {
  return executeSql(env.DB, UPDATE_SQL, [
    o.check_status,
    o.error_note,
    o.is_ssl,
    o.ssl_redirect,
    o.cloudflare_proxy,
    o.registrar,
    o.dns_provider,
    o.dns_nameservers,
    o.error_status,
    o.error_solution,
    o.next_check_at,
    domain.id,
    domain.hostname,
  ]);
}

export interface DomainCheckResult extends DomainProbeOutcome {
  id: string;
  hostname: string;
}

/** Keep the batch sequential to limit concurrent connections. */
export async function runDomainChecks(
  env: Env,
): Promise<{ total: number; failed: number; results: DomainCheckResult[] }> {
  const rows = await queryAll<{ id: string; hostname: string }>(
    env.DB,
    "SELECT id, hostname FROM domains WHERE archived_at IS NULL",
  );
  const results: DomainCheckResult[] = [];
  let failed = 0;
  for (const row of rows) {
    const result = await checkDomain(row.hostname);
    const write = await writeDomainCheck(env, row, result);
    if (!write.changes) continue;
    if (result.check_status === "fail") failed += 1;
    results.push({ id: row.id, hostname: row.hostname, ...result });
  }
  return { total: results.length, failed, results };
}
