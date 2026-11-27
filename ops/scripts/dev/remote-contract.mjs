import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const REMOTE_ORIGIN = "https://p.isuyee.com";
const PATHS = ["/api/health", "/api/admin/campaigns"];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const failure = (category, code) => Object.assign(new Error(code), { category, code });
export function parseContractProxy(value) {
  if (!value) return null;
  const u = new URL(value);
  if (
    u.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) ||
    !u.port ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== "/"
  )
    throw failure("environment", "invalid-explicit-proxy");
  return u.origin;
}
// curl is an existing local tool; --noproxy explicitly disables inherited proxy routes by default.
// Never changes TUN, system proxy, accounts, or credentials. No redirects and no retries.
export function contractFetcher(proxy = null, { invoke = spawnSync } = {}) {
  proxy = parseContractProxy(proxy);
  return async (url) => {
    if (!PATHS.some((p) => url === REMOTE_ORIGIN + p)) throw failure("contract", "endpoint-not-allowed");
    const args = [
      "--disable",
      "--silent",
      "--show-error",
      "--proto",
      "=https",
      "--max-time",
      "12",
      "--connect-timeout",
      "5",
      "--max-filesize",
      "65536",
      "--request",
      "GET",
      "--header",
      "Accept: application/json",
      "--user-agent",
      "track-local-contract/1",
      "--dump-header",
      "-",
      "--write-out",
      "\n%{http_code}",
      ...(proxy ? ["--proxy", proxy, "--noproxy", ""] : ["--noproxy", "*"]),
      url,
    ];
    const r = invoke(process.platform === "win32" ? "curl.exe" : "curl", args, {
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 128 * 1024,
    });
    if (r.error || r.signal || r.status !== 0)
      throw failure("environment", r.status === 28 ? "timeout" : "transport-unavailable");
    const raw = String(r.stdout),
      end = raw.lastIndexOf("\n"),
      status = Number(raw.slice(end + 1));
    // CONNECT may add a leading header section. Select the final HTTP response.
    const bodyStart = raw.lastIndexOf("\r\n\r\n", end);
    if (bodyStart < 0) throw failure("contract", "invalid-http-response");
    const headers = new Headers();
    const headerStart = raw.lastIndexOf("HTTP/", bodyStart);
    for (const line of raw.slice(headerStart, bodyStart).split("\r\n").slice(1)) {
      const n = line.indexOf(":");
      if (n > 0) headers.append(line.slice(0, n), line.slice(n + 1).trim());
    }
    return new Response(raw.slice(bodyStart + 4, end), { status, headers });
  };
}
export async function runRemoteContract({
  fetcher = contractFetcher(process.env.LOCAL_CONTRACT_PROXY),
  now = () => new Date(),
  expectedSchema,
} = {}) {
  const startedAt = now().toISOString();
  const result = {
    version: 1,
    transport: "http-api",
    origin: REMOTE_ORIGIN,
    readOnly: true,
    executesCandidate: false,
    coverage: [],
    notCovered: [
      "candidate-backend",
      "d1-batch-atomicity",
      "d1-session-consistency",
      "analytics-engine",
      "durable-objects",
      "edge-routing",
    ],
    checks: [],
    startedAt,
  };
  try {
    const r = await fetcher(REMOTE_ORIGIN + PATHS[0], {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
    });
    if (r.status !== 200) throw failure("environment", "health-http-status");
    if (
      !r.headers.get("content-type")?.includes("application/json") ||
      !r.headers.get("cache-control")?.includes("no-store")
    )
      throw failure("contract", "health-headers");
    let h;
    try {
      h = await r.json();
    } catch {
      throw failure("contract", "health-json");
    }
    if (h.status !== "ok" || h.db === "unreachable" || h.db === "missing-schema-version")
      throw failure("business", "database-degraded");
    if (
      !/^\d+\.\d+\.\d+$/.test(h.db ?? "") ||
      h.environment !== "prod" ||
      !UUID.test(h.cloudflareVersion?.id ?? "") ||
      !/^gh-[a-f0-9]{40}$/.test(h.cloudflareVersion?.tag ?? "")
    )
      throw failure("contract", "health-identity");
    if (!Number.isFinite(Date.parse(h.ts)) || Math.abs(now().getTime() - Date.parse(h.ts)) > 120_000)
      throw failure("contract", "stale-health-response");
    if (expectedSchema && h.db !== expectedSchema) throw failure("contract", "schema-mismatch");
    const deployed = { id: h.cloudflareVersion.id, tag: h.cloudflareVersion.tag, schemaVersion: h.db };
    const a = await fetcher(REMOTE_ORIGIN + PATHS[1], {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
    });
    if (a.status === 403 || a.status >= 500) throw failure("environment", "admin-http-unavailable");
    if (a.status !== 401 || !a.headers.get("content-type")?.includes("application/json"))
      throw failure("contract", "admin-auth-boundary");
    return {
      ...result,
      status: 0,
      deployed,
      coverage: ["d1-schema-read", "admin-auth-boundary"],
      checks: [
        { name: "d1-schema-read", status: 0 },
        { name: "admin-auth-boundary", status: 0 },
      ],
      finishedAt: now().toISOString(),
    };
  } catch (e) {
    // Never serialize raw request URLs, response bodies, exceptions, headers or child stderr.
    return {
      ...result,
      status: 1,
      failure: {
        category: ["environment", "contract", "business"].includes(e.category) ? e.category : "environment",
        code: /^[a-z-]{1,64}$/.test(e.code ?? "") ? e.code : "transport-unavailable",
      },
      finishedAt: now().toISOString(),
    };
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 2 && args[0] === "--proxy")) {
    console.error("Usage: remote-contract.mjs [--proxy http://127.0.0.1:port]");
    process.exitCode = 1;
  } else {
    let result;
    try {
      result = await runRemoteContract({
        fetcher: contractFetcher(args[1] ?? process.env.LOCAL_CONTRACT_PROXY),
        expectedSchema: process.env.LOCAL_STAGE_SCHEMA_VERSION,
      });
    } catch {
      result = { status: 1, failure: { category: "environment", code: "invalid-explicit-proxy" } };
    }
    if (process.env.LOCAL_STAGE_EVIDENCE_FILE)
      writeFileSync(process.env.LOCAL_STAGE_EVIDENCE_FILE, JSON.stringify(result, null, 2) + "\n");
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status;
  }
}
