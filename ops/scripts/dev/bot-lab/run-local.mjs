// run-local.mjs —— Task 12：本机 Playwright 代理矩阵 runner（M4 验证工具，只交付工具不改判定/策略）。
// 本机路线 = 真 Chrome / Playwright 完整 Navigation Timing；Node fetch / curl 走 HTTP(S)_PROXY 子进程。
// 每次 run 生成唯一 runId（spec §8.2 的「唯一 sub_id」角色），输出 JSONL 与 Task 13/14 共享 schema
// （见文件尾 validateRecord）。
//
// 用法：
//   node ops/scripts/dev/bot-lab/run-local.mjs --client playwright --network direct --runs 1
//   node ops/scripts/dev/bot-lab/run-local.mjs --all
//
// 代理端点从 matrix.json 的 proxies.*.fromEnv 环境变量读取；端点缺失的非 direct 格子记 status:"skipped"。
// direct 清空继承的 HTTP(S)_PROXY（真直连，避免本机 7897 污染）；绝不打印代理凭据。

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const MATRIX_PATH = path.join(SCRIPT_DIR, "matrix.json");
const NULL_DEV = process.platform === "win32" ? "nul" : "/dev/null";

export const CLIENTS = ["real-chrome", "playwright", "node-fetch", "curl"];
export const NETWORKS = ["direct", "dc-same-city", "dc-cross-region", "residential"];
const STATUSES = ["ok", "skipped", "error"];
const NAV_KEYS = ["dns", "connect", "tls", "ttfb", "response"];
const PING_KEYS = ["min", "median", "p95"];
const PING_SAMPLES = 3;

const round1 = (n) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------------------
// 纯函数（供 run-local.test.mjs 单测：参数校验 / matrix schema / 输出记录 shape）

export function loadMatrix(file = MATRIX_PATH) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function parseArgs(argv, opts = {}) {
  const clients = opts.clients ?? CLIENTS;
  const networks = opts.networks ?? NETWORKS;
  const out = { client: null, network: null, runs: null, all: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--all") out.all = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--client") out.client = argv[++i];
    else if (a === "--network") out.network = argv[++i];
    else if (a === "--runs") out.runs = argv[++i];
    else throw new Error(`unknown argument "${a}"`);
  }
  if (out.help) return out;
  if (out.all) {
    if (out.client || out.network) throw new Error("--all cannot be combined with --client/--network");
  } else {
    if (!out.client) throw new Error("missing --client (or use --all)");
    if (!clients.includes(out.client)) {
      throw new Error(`unknown client "${out.client}" (expected ${clients.join(", ")})`);
    }
    if (!out.network) throw new Error("missing --network (or use --all)");
    if (!networks.includes(out.network)) {
      throw new Error(`unknown network "${out.network}" (expected ${networks.join(", ")})`);
    }
  }
  if (out.runs != null) {
    const runs = Number(out.runs);
    if (!Number.isInteger(runs) || runs < 1) throw new Error(`invalid --runs "${out.runs}"`);
    out.runs = runs;
  }
  return out;
}

export function resolveTarget(env, matrix) {
  const raw = typeof env[matrix?.target?.fromEnv] === "string" ? env[matrix.target.fromEnv].trim() : "";
  return raw || matrix?.target?.default || "https://p.isuyee.com/";
}

export function resolveProxyServer(network, env, matrix) {
  if (network === "direct") return null;
  const cfg = matrix?.proxies?.[network];
  if (!cfg) return null;
  const raw = typeof env[cfg.fromEnv] === "string" ? env[cfg.fromEnv].trim() : "";
  return raw || cfg.endpoint || null;
}

export function percentiles(times) {
  const nums = (Array.isArray(times) ? times : []).map(Number).filter((n) => Number.isFinite(n));
  if (nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return {
    min: round1(s[0]),
    median: round1(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2),
    p95: round1(s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]),
  };
}

export function edgeFromPingBody(body) {
  const src = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const str = (v) => (typeof v === "string" && v ? v : null);
  return {
    clientTcpRtt: num(src.clientTcpRtt),
    clientQuicRtt: num(src.clientQuicRtt),
    httpProtocol: str(src.httpProtocol),
    colo: str(src.colo),
    asn: str(src.asn),
    asOrganization: str(src.asOrganization),
  };
}

export function edgeRttMs(edge) {
  if (!edge || typeof edge !== "object") return null;
  const useQuic = edge.httpProtocol === "HTTP/3" || edge.clientTcpRtt == null || edge.clientTcpRtt === 0;
  const value = useQuic ? edge.clientQuicRtt : edge.clientTcpRtt;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function computeRtt(edge, pingMin) {
  const rtt = edgeRttMs(edge);
  const pingOk = typeof pingMin === "number" && Number.isFinite(pingMin);
  if (typeof rtt !== "number" || !Number.isFinite(rtt) || !pingOk) return { rttDiffMs: null, rttRatio: null };
  return { rttDiffMs: round1(pingMin - rtt), rttRatio: rtt > 0 ? round1(pingMin / rtt) : null };
}

export function makeRecord(fields) {
  const { runId, client, network, target } = fields;
  const edge = fields.edge ?? {};
  const { rttDiffMs, rttRatio } = computeRtt(edge, fields.ping ? fields.ping.min : null);
  return {
    runId,
    client,
    network,
    target,
    colo: edge.colo ?? null,
    httpProtocol: edge.httpProtocol ?? null,
    clientTcpRtt: edge.clientTcpRtt ?? null,
    clientQuicRtt: edge.clientQuicRtt ?? null,
    asn: edge.asn ?? null,
    asOrganization: edge.asOrganization ?? null,
    nav: fields.nav ?? null,
    ping: fields.ping ?? null,
    rttDiffMs,
    rttRatio,
    status: fields.status,
  };
}

export function validateRecord(record, opts = {}) {
  const clients = opts.clients ?? CLIENTS;
  const networks = opts.networks ?? NETWORKS;
  const errors = [];
  if (!record || typeof record !== "object" || Array.isArray(record)) return ["record must be an object"];
  if (typeof record.runId !== "string" || !record.runId) errors.push("runId must be a non-empty string");
  if (!clients.includes(record.client)) errors.push(`unknown client "${record.client}"`);
  if (!networks.includes(record.network)) errors.push(`unknown network "${record.network}"`);
  if (typeof record.target !== "string" || !/^https?:\/\//.test(record.target)) {
    errors.push("target must be an http(s) URL");
  }
  if (!STATUSES.includes(record.status)) errors.push(`invalid status "${record.status}"`);
  for (const key of ["colo", "httpProtocol", "asn", "asOrganization"]) {
    const v = record[key];
    if (!(v === undefined || v === null || typeof v === "string")) errors.push(`${key} must be a string or null`);
  }
  for (const key of ["clientTcpRtt", "clientQuicRtt", "rttDiffMs", "rttRatio"]) {
    const v = record[key];
    if (!(v === undefined || v === null || typeof v === "number")) errors.push(`${key} must be a number or null`);
  }
  if (record.status === "ok") {
    if (!record.nav || typeof record.nav !== "object" || Array.isArray(record.nav)) {
      errors.push("nav object is required when status is ok");
    } else {
      for (const key of NAV_KEYS) {
        const v = record.nav[key];
        if (!(v === null || typeof v === "number")) errors.push(`nav.${key} must be a number or null`);
      }
    }
    if (record.ping !== null && record.ping !== undefined) {
      if (typeof record.ping !== "object" || Array.isArray(record.ping)) {
        errors.push("ping must be an object or null");
      } else {
        const ping = record.ping;
        for (const key of PING_KEYS) {
          const v = ping[key];
          if (!(v === null || typeof v === "number")) errors.push(`ping.${key} must be a number or null`);
        }
      }
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// 运行期辅助

function redact(value) {
  return String(value ?? "").replace(/\/\/[^/@\s]+@/g, "//***@");
}

function summarizePing(results) {
  const completed = (results ?? []).filter((r) => r && r.ms != null);
  const notFound = completed.some((r) => r.status === 404);
  if (completed.length !== PING_SAMPLES || notFound) return null;
  return percentiles(completed.map((r) => r.ms));
}

async function measurePingInPage(page, pingUrl) {
  const results = await page.evaluate(async (url) => {
    const out = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      try {
        const res = await fetch(url, { cache: "no-store", redirect: "follow" });
        let body = null;
        if (res.status === 200) {
          try {
            body = await res.json();
          } catch {
            /* non-JSON body: leave edge null */
          }
        }
        out.push({ ms: performance.now() - t0, status: res.status, body });
      } catch (err) {
        out.push({ ms: null, error: String((err && err.message) || err) });
      }
    }
    return out;
  }, pingUrl);
  const first200 = (results ?? []).find((r) => r && r.status === 200 && r.body && typeof r.body === "object");
  return { ping: summarizePing(results), edge: edgeFromPingBody(first200 ? first200.body : null) };
}

async function runBrowserRun({ client, target, pingUrl, proxyServer }) {
  const options = { headless: true };
  if (proxyServer) options.proxy = { server: proxyServer };
  if (client === "real-chrome") options.channel = "chrome";
  const browser = await chromium.launch(options);
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const page = await context.newPage();
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 30000 });
      const navRaw = await page.evaluate(() => {
        const entry = performance.getEntriesByType("navigation")[0];
        if (!entry) return null;
        const diff = (a, b) => (typeof a === "number" && typeof b === "number" && a >= 0 && b >= 0 ? b - a : null);
        return {
          dns: diff(entry.domainLookupStart, entry.domainLookupEnd),
          connect: diff(entry.connectStart, entry.connectEnd),
          tls: entry.secureConnectionStart > 0 ? diff(entry.secureConnectionStart, entry.connectEnd) : 0,
          ttfb: diff(entry.startTime, entry.responseStart),
          response: diff(entry.responseStart, entry.responseEnd),
        };
      });
      const nav = navRaw
        ? Object.fromEntries(
            Object.entries(navRaw).map(([key, value]) => [key, typeof value === "number" ? round1(value) : value]),
          )
        : null;
      const pingResult = await measurePingInPage(page, pingUrl);
      return { nav, ping: pingResult.ping, edge: pingResult.edge };
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

function clientEnv(parentEnv, proxyServer) {
  const env = { ...parentEnv };
  // direct 必须真直连：清空继承的 HTTP(S)_PROXY（本机 7897 会代理冲突污染结果）；
  // 实验室代理网络只走本格代理。凭据仅在本函数内流转，不做日志。
  for (const k of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "http_proxy",
    "https_proxy",
    "NO_PROXY",
    "no_proxy",
    "ALL_PROXY",
    "all_proxy",
  ])
    delete env[k];
  if (proxyServer) {
    env.HTTP_PROXY = proxyServer;
    env.HTTPS_PROXY = proxyServer;
    env.http_proxy = proxyServer;
    env.https_proxy = proxyServer;
  }
  return env;
}

const NODE_CLIENT_CODE = `
const target = process.env.BOT_LAB_TARGET_URL || "";
const pingUrl = process.env.BOT_LAB_PING_URL || new URL("/api/collect/ping", target).href;
const round1 = (n) => Math.round(n * 10) / 10;
const pct = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return {
    min: round1(s[0]),
    median: round1(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2),
    p95: round1(s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]),
  };
};
async function pings() {
  const out = [];
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    try {
      const res = await fetch(pingUrl, { cache: "no-store", redirect: "follow" });
      let body = null;
      if (res.status === 200) {
        try { body = await res.json(); } catch { /* ignore */ }
      }
      out.push({ ms: Date.now() - t0, status: res.status, body });
    } catch (err) {
      out.push({ ms: null, error: String((err && err.message) || err) });
    }
  }
  return out;
}
try {
  const t0 = Date.now();
  const res = await fetch(target, { redirect: "follow" });
  const ttfb = Date.now() - t0;
  const p = await pings();
  const completed = p.filter((x) => x.ms != null);
  const ok = completed.length === 3 && !completed.some((x) => x.status === 404);
  const ping = ok ? pct(completed.map((x) => x.ms)) : null;
  const first200 = p.find((x) => x.status === 200 && x.body && typeof x.body === "object");
  console.log(JSON.stringify({ ttfb: round1(ttfb), edge: first200 ? first200.body : null, ping }));
} catch (err) {
  console.error(String((err && err.message) || err));
  process.exit(1);
}
`;

function runNodeFetchRun({ target, pingUrl, env }) {
  const childEnv = { ...env, BOT_LAB_TARGET_URL: target, BOT_LAB_PING_URL: pingUrl };
  const res = spawnSync(process.execPath, ["--use-env-proxy", "--input-type=module", "-e", NODE_CLIENT_CODE], {
    env: childEnv,
    encoding: "utf8",
    timeout: 120000,
  });
  if (res.status !== 0) {
    throw new Error(`node-fetch child exited ${res.status}: ${redact(res.stderr)}`);
  }
  const line =
    String(res.stdout ?? "")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .pop() ?? "";
  const parsed = JSON.parse(line);
  return {
    edge: edgeFromPingBody(parsed.edge),
    nav: { dns: null, connect: null, tls: null, ttfb: round1(parsed.ttfb), response: null },
    ping: parsed.ping ?? null,
  };
}

function curlOnce(url, env, captureBody = false) {
  const args = ["-sS", "--max-time", "60", "-o", captureBody ? "-" : NULL_DEV];
  args.push("-w", "\n__WRITE__%{http_code}|%{time_starttransfer}|%{time_total}|%{http_version}");
  args.push(url);
  const res = spawnSync("curl", args, { env, encoding: "utf8", timeout: 90000 });
  if (res.error) throw res.error;
  const stdout = String(res.stdout ?? "");
  const marker = "__WRITE__";
  const i = stdout.lastIndexOf(marker);
  const bodyText = i >= 0 ? stdout.slice(0, i).trim() : "";
  const writeText = i >= 0 ? stdout.slice(i + marker.length).trim() : stdout.trim();
  const [httpCode, timeStarttransfer, timeTotal] = writeText.split("|");
  let body = null;
  if (captureBody && bodyText) {
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = null;
    }
  }
  return {
    httpCode: Number(httpCode) || 0,
    timeStarttransfer: Number(timeStarttransfer) || 0,
    timeTotal: Number(timeTotal) || 0,
    body,
  };
}

function runCurlRun({ target, pingUrl, env }) {
  const main = curlOnce(target, env, false);
  const samples = [];
  let edge = null;
  for (let i = 0; i < PING_SAMPLES; i++) {
    const p = curlOnce(pingUrl, env, true);
    samples.push({ ms: p.timeTotal * 1000, status: p.httpCode });
    if (!edge) edge = edgeFromPingBody(p.body);
  }
  const notFound = samples.some((s) => s.status === 404);
  return {
    edge: edge ?? edgeFromPingBody(null),
    nav: { dns: null, connect: null, tls: null, ttfb: round1(main.timeStarttransfer * 1000), response: null },
    ping: notFound ? null : percentiles(samples.map((s) => s.ms)),
  };
}

function runNonBrowserRun(cell) {
  const env = clientEnv(process.env, cell.proxyServer);
  if (cell.client === "node-fetch") return runNodeFetchRun({ ...cell, env });
  if (cell.client === "curl") return runCurlRun({ ...cell, env });
  throw new Error(`unsupported client "${cell.client}"`);
}

async function runCell(cell) {
  const { runId, client, network, target } = cell;
  try {
    const result =
      client === "playwright" || client === "real-chrome" ? await runBrowserRun(cell) : runNonBrowserRun(cell);
    return makeRecord({
      runId,
      client,
      network,
      target,
      edge: result.edge,
      nav: result.nav,
      ping: result.ping,
      status: "ok",
    });
  } catch (err) {
    console.error(`[run-local] error ${client}/${network} ${runId}: ${redact(err.message ?? err)}`);
    return makeRecord({ runId, client, network, target, status: "error" });
  }
}

function printUsage() {
  console.error(
    [
      "用法:",
      "  node ops/scripts/dev/bot-lab/run-local.mjs --client <real-chrome|playwright|node-fetch|curl> --network <direct|dc-same-city|dc-cross-region|residential> [--runs N]",
      "  node ops/scripts/dev/bot-lab/run-local.mjs --all [--runs N]",
      "环境变量:",
      "  BOT_LAB_TARGET                      目标 URL（默认 https://p.isuyee.com/）",
      "  BOT_LAB_PROXY_DC_SAME / _DC_CROSS / _RESIDENTIAL   对应网络代理端点（缺省=-skip）",
      "输出: tmp/bot-lab-results.jsonl（每 run 一行 JSON）",
    ].join("\n"),
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }
  const matrix = loadMatrix();
  const target = resolveTarget(process.env, matrix);
  const pingUrl = new URL("/api/collect/ping", target).href;
  const runs = args.runs ?? (typeof matrix.runs === "number" && matrix.runs > 0 ? matrix.runs : 1);
  const cells = args.all
    ? CLIENTS.flatMap((client) => NETWORKS.map((network) => [client, network]))
    : [[args.client, args.network]];

  const outRel = typeof matrix.output === "string" ? matrix.output : "tmp/bot-lab-results.jsonl";
  const outPath = path.join(REPO_ROOT, outRel);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const out = fs.openSync(outPath, "a");

  const startTs = Date.now();
  let seq = 0;
  const writeRecord = (record) => fs.writeSync(out, `${JSON.stringify(record)}\n`);

  try {
    for (const [client, network] of cells) {
      const proxyServer = resolveProxyServer(network, process.env, matrix);
      if (network !== "direct" && !proxyServer) {
        const record = makeRecord({
          runId: `botlab-${startTs}-${++seq}`,
          client,
          network,
          target,
          status: "skipped",
        });
        writeRecord(record);
        console.log(
          `[run-local] skip ${client}/${network}: proxy endpoint not configured (${matrix.proxies?.[network]?.fromEnv})`,
        );
        continue;
      }
      for (let n = 1; n <= runs; n++) {
        const record = await runCell({
          runId: `botlab-${startTs}-${++seq}`,
          client,
          network,
          target,
          pingUrl,
          proxyServer,
        });
        writeRecord(record);
        console.log(
          `[run-local] ${client}/${network} #${n} ${record.status}${record.ping ? ` ping.min=${record.ping.min}ms` : ""}`,
        );
      }
    }
  } finally {
    fs.closeSync(out);
  }
  console.log(`[run-local] done → ${outPath}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`[run-local] fatal: ${redact(err.message ?? err)}`);
    process.exit(1);
  });
}
